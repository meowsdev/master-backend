import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { counselorMay } from '../auth/counselor-permissions';
import {
  ConfirmationStatus,
  OrderStatus,
  PaymentMode,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ORDER_EVERYONE,
  OrderNotifierService,
} from '../notifications/order-notifier.service';
import { isOrderStaff } from '../auth/role-policy';
import {
  CreateServiceRevisionDto,
  UpdateServiceRevisionDto,
} from './dto/service-revision.dto';
import {
  REVISION_WINDOW_DAYS,
  countsAgainstAllowance,
  hasOpenRevision,
  revisionDeadline,
  revisionsAllowedFor,
} from './revision-window';
import type { Actor } from '../../common/actor';
import { ORDER_PARTY_SELECT } from '../../common/order-party';
import { settlementClear } from '../orders/order-payment-and-tip';

/** Who may send a completed order back for revision: its client, or an admin. */
const canRequestRevision = (
  actor: Actor,
  order: { client: { userId: string } },
) =>
  actor.role === UserRole.ADMIN ||
  counselorMay(actor.role, 'canSendToRevision') ||
  order.client.userId === actor.id;

@Injectable()
export class ServiceRevisionService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /**
   * Sends a completed order back to its partner for a re-touch / re-work, inside the 7-day service
   * warranty. The order goes back to IN_PROGRESS so the partner works on it again; finishing it
   * (order-completion `finishRevision`) closes it without charging anything a second time.
   */
  async create(data: CreateServiceRevisionDto, actor: Actor) {
    const order = await this.prisma.order.findUnique({
      where: { id: data.orderId },
      select: {
        id: true,
        serviceKind: true,
        orderStatus: true,
        completedAt: true,
        revisionAllowance: true,
        client: { select: { userId: true } },
        revisions: {
          select: { revisionStatus: true, warrantyExpiresAt: true },
        },
        paymentMode: true,
        confirmationStatus: true,
        _count: { select: { deliveries: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (!canRequestRevision(actor, order)) {
      throw new ForbiddenException(
        'Only the client of this order or an admin can request a revision',
      );
    }
    if (hasOpenRevision(order.revisions))
      throw new ConflictException('This order is already in revision');

    /*
     * Digital work is handed over as a link before it is paid for, so the client may send it back **before**
     * accepting it as well (owner, 2026-12-12): the order is still running, the work has been delivered and the
     * bill has not been settled. Afterwards the usual 7-day warranty applies, exactly as it always has.
     */
    if (this.isDeliveredNotAccepted(order)) {
      this.assertRevisionsLeft(order);
      return this.openBeforePayment(order, data, actor);
    }

    if (order.orderStatus !== OrderStatus.COMPLETED) {
      throw new BadRequestException(
        'Revisions can only be requested for completed orders',
      );
    }

    const deadline = revisionDeadline(order);
    if (!deadline || Date.now() > deadline.getTime()) {
      throw new BadRequestException(
        `The ${REVISION_WINDOW_DAYS}-day service warranty for this order has ended`,
      );
    }

    const created = await this.prisma.$transaction(async (tx) => {
      // Re-checked under the write: two taps (or the client and an admin at once) open only one revision.
      const reopened = await tx.order.updateMany({
        where: { id: order.id, orderStatus: OrderStatus.COMPLETED },
        // A hold left from before completion does not carry into the revision.
        data: {
          orderStatus: OrderStatus.IN_PROGRESS,
          isOnHold: false,
          holdReason: null,
          heldAt: null,
        },
      });
      if (reopened.count === 0)
        throw new ConflictException('This order is already in revision');

      return tx.serviceRevision.create({
        data: {
          orderId: order.id,
          issueDescription: data.issueDescription.trim(),
          attachedImages: data.attachedImages ?? [],
          revisionStatus: 'REQUESTED',
          warrantyExpiresAt: deadline,
        },
      });
    });
    void this.notifier?.notifyOrder(order.id, {
      to: ORDER_EVERYONE,
      text: 'A revision has been requested',
      body: data.issueDescription.trim().slice(0, 200),
      exceptUserId: actor.id,
    });
    return created;
  }

  /**
   * The free revisions a digital order comes with (owner, 2026-12-29): the package option says how many (Basic /
   * Standard 3, Premium 6), a custom offer may name its own, and a counselor may raise this one order's to settle
   * a disagreement. Only the deliver → send back loop is counted; the 7-day warranty is the guarantee and is never
   * capped. A Home & Field order never reaches this check.
   */
  private assertRevisionsLeft(order: {
    revisionAllowance: number | null;
    revisions: { warrantyExpiresAt: Date | null }[];
  }) {
    const allowed = revisionsAllowedFor(order);
    const used = order.revisions.filter(countsAgainstAllowance).length;
    if (used >= allowed) {
      throw new BadRequestException(
        `All ${allowed} free revisions of this order have been used. Talk to support to agree on more.`,
      );
    }
  }

  /** A digital order whose work was delivered and is waiting to be accepted (and paid for). */
  private isDeliveredNotAccepted(order: {
    serviceKind: ServiceKind;
    orderStatus: OrderStatus;
    completedAt: Date | null;
    _count: { deliveries: number };
  }) {
    return (
      order.serviceKind === ServiceKind.DIGITAL &&
      order.orderStatus === OrderStatus.IN_PROGRESS &&
      !order.completedAt &&
      order._count.deliveries > 0
    );
  }

  /**
   * A revision asked for before the work is accepted: the order is already running, so nothing about its status
   * changes. The payment it was waiting for is taken back — the client is not asked to pay for work that is
   * being redone — and the partner's next delivery asks for it again (order-delivery).
   */
  private async openBeforePayment(
    order: {
      id: string;
      paymentMode: PaymentMode | null;
      confirmationStatus: ConfirmationStatus;
    },
    data: CreateServiceRevisionDto,
    actor: Actor,
  ) {
    const created = await this.prisma.serviceRevision.create({
      data: {
        orderId: order.id,
        issueDescription: data.issueDescription.trim(),
        attachedImages: data.attachedImages ?? [],
        revisionStatus: 'REQUESTED',
      },
    });
    if (
      order.paymentMode === PaymentMode.ONLINE &&
      order.confirmationStatus === ConfirmationStatus.PENDING
    ) {
      // Take the waiting payment back, the way deleting the settlement row used to. Still guarded by
      // PENDING, so a payment that arrived in the meantime is never undone.
      await this.prisma.order.updateMany({
        where: {
          id: order.id,
          confirmationStatus: ConfirmationStatus.PENDING,
        },
        data: settlementClear(),
      });
    }
    void this.notifier?.notifyOrder(order.id, {
      to: ORDER_EVERYONE,
      text: 'The job has been sent back for revision',
      body: data.issueDescription.trim().slice(0, 200),
      exceptUserId: actor.id,
    });
    return created;
  }

  /**
   * More free revisions on one digital order (owner, 2026-12-29): a counselor or admin raises the number the
   * client was sold, to settle a disagreement. It never goes down -- taking back a round the client has already
   * been promised is not a thing staff should be able to do by hand -- and the package option is untouched, so
   * every other order keeps the number it was placed with. Everyone on the order is told.
   */
  async setAllowance(orderId: string, allowance: number, reason: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, serviceKind: true, revisionAllowance: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.serviceKind !== ServiceKind.DIGITAL) {
      throw new BadRequestException(
        'Free revisions are counted on digital orders only',
      );
    }
    const current = revisionsAllowedFor(order);
    if (allowance <= current) {
      throw new BadRequestException(
        `This order already includes ${current} free revisions. Only a bigger number can be set.`,
      );
    }
    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { revisionAllowance: allowance },
      select: { id: true, revisionAllowance: true },
    });
    void this.notifier?.notifyOrder(order.id, {
      to: ORDER_EVERYONE,
      text: `This order now includes ${allowance} free revisions`,
      body: reason.trim().slice(0, 200),
    });
    return updated;
  }

  /** Every revision on the platform, newest first. Admin only (guarded in the controller). */
  findAll() {
    return this.prisma.serviceRevision.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        order: { select: { id: true, referenceCode: true, orderStatus: true } },
      },
    });
  }

  /** One order's revisions, for its client, partner, specialist or staff. */
  async findByOrder(orderId: string, actor: Actor) {
    await this.assertCanRead(orderId, actor);
    return this.prisma.serviceRevision.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string, actor?: Actor) {
    const revision = await this.prisma.serviceRevision.findUnique({
      where: { id },
    });
    if (!revision) throw new NotFoundException('Service revision not found');
    if (actor) await this.assertCanRead(revision.orderId, actor);
    return revision;
  }

  /** Admin only (guarded in the controller): correct the description or the status. */
  async update(id: string, data: UpdateServiceRevisionDto) {
    await this.findOne(id);
    return this.prisma.serviceRevision.update({ where: { id }, data });
  }

  /** Admin only (guarded in the controller). */
  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.serviceRevision.delete({ where: { id } });
    return { message: 'Service revision deleted successfully' };
  }

  /** The client's answer after a revision: keep chatting with this partner, or not. */
  async postRevisionFeedback(
    id: string,
    continueWithPartner: boolean,
    actor: Actor,
  ) {
    const revision = await this.prisma.serviceRevision.findUnique({
      where: { id },
      include: {
        order: {
          select: {
            partnerId: true,
            clientId: true,
            client: { select: { userId: true } },
          },
        },
      },
    });
    if (!revision) throw new NotFoundException('Service revision not found');
    if (revision.order.client.userId !== actor.id) {
      throw new ForbiddenException('Only the client of this order can answer');
    }

    return this.prisma.$transaction(async (tx) => {
      const updateRevision = await tx.serviceRevision.update({
        where: { id },
        data: { revisionStatus: 'COMPLETED' },
      });
      if (!continueWithPartner) {
        await tx.activeChatSlot.updateMany({
          where: {
            partnerId: revision.order.partnerId,
            clientId: revision.order.clientId,
            status: { in: ['ACTIVE', 'PAUSED'] },
          },
          data: { status: 'CLOSED' },
        });
      }
      return {
        message: continueWithPartner
          ? 'Feedback submitted. You can continue chatting with this partner.'
          : 'Feedback submitted. Partner has been removed from your active chat.',
        revision: updateRevision,
      };
    });
  }

  /** The order's client, partner, specialist, or staff. */
  private async assertCanRead(orderId: string, actor: Actor) {
    if (isOrderStaff(actor.role)) return;
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        ...ORDER_PARTY_SELECT,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const parties = [
      order.client.userId,
      order.partner.userId,
      order.specialist?.userId,
    ];
    if (!parties.includes(actor.id))
      throw new ForbiddenException('You are not part of this order');
  }
}
