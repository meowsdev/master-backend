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
  hasOpenRevision,
  revisionDeadline,
} from './revision-window';

type Actor = { id: string; role: UserRole | string };

/** Who may send a completed order back for revision: its customer, or an admin. */
const canRequestRevision = (
  actor: Actor,
  order: { customer: { userId: string } },
) =>
  actor.role === UserRole.ADMIN ||
  counselorMay(actor.role, 'canSendToRevision') ||
  order.customer.userId === actor.id;

@Injectable()
export class ServiceRevisionService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /**
   * Sends a completed order back to its provider for a re-touch / re-work, inside the 7-day service
   * warranty. The order goes back to IN_PROGRESS so the provider works on it again; finishing it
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
        customer: { select: { userId: true } },
        revisions: { select: { revisionStatus: true } },
        paymentAndTip: {
          select: { paymentMode: true, confirmationStatus: true },
        },
        _count: { select: { deliveries: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (!canRequestRevision(actor, order)) {
      throw new ForbiddenException(
        'Only the customer of this order or an admin can request a revision',
      );
    }
    if (hasOpenRevision(order.revisions))
      throw new ConflictException('This order is already in revision');

    /*
     * Digital work is handed over as a link before it is paid for, so the customer may send it back **before**
     * accepting it as well (owner, 2026-12-12): the order is still running, the work has been delivered and the
     * bill has not been settled. Afterwards the usual 7-day warranty applies, exactly as it always has.
     */
    if (this.isDeliveredNotAccepted(order)) {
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
      // Re-checked under the write: two taps (or the customer and an admin at once) open only one revision.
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
      text: 'রিভিশনের অনুরোধ এসেছে',
      body: data.issueDescription.trim().slice(0, 200),
      exceptUserId: actor.id,
    });
    return created;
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
   * changes. The payment it was waiting for is taken back — the customer is not asked to pay for work that is
   * being redone — and the provider's next delivery asks for it again (order-delivery).
   */
  private async openBeforePayment(
    order: { id: string; paymentAndTip: { paymentMode: PaymentMode; confirmationStatus: ConfirmationStatus } | null },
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
      order.paymentAndTip?.paymentMode === PaymentMode.ONLINE &&
      order.paymentAndTip.confirmationStatus === ConfirmationStatus.PENDING
    ) {
      await this.prisma.orderPaymentAndTip.deleteMany({
        where: {
          orderId: order.id,
          confirmationStatus: ConfirmationStatus.PENDING,
        },
      });
    }
    void this.notifier?.notifyOrder(order.id, {
      to: ORDER_EVERYONE,
      text: 'কাজটি রিভিশনে পাঠানো হয়েছে',
      body: data.issueDescription.trim().slice(0, 200),
      exceptUserId: actor.id,
    });
    return created;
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

  /** One order's revisions, for its customer, provider, technician or staff. */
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

  /** The customer's answer after a revision: keep chatting with this provider, or not. */
  async postRevisionFeedback(
    id: string,
    continueWithProvider: boolean,
    actor: Actor,
  ) {
    const revision = await this.prisma.serviceRevision.findUnique({
      where: { id },
      include: {
        order: {
          select: {
            providerId: true,
            customerId: true,
            customer: { select: { userId: true } },
          },
        },
      },
    });
    if (!revision) throw new NotFoundException('Service revision not found');
    if (revision.order.customer.userId !== actor.id) {
      throw new ForbiddenException(
        'Only the customer of this order can answer',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updateRevision = await tx.serviceRevision.update({
        where: { id },
        data: { revisionStatus: 'COMPLETED' },
      });
      if (!continueWithProvider) {
        await tx.activeChatSlot.updateMany({
          where: {
            providerId: revision.order.providerId,
            customerId: revision.order.customerId,
            status: { in: ['ACTIVE', 'PAUSED'] },
          },
          data: { status: 'CLOSED' },
        });

        await tx.customerRetention.updateMany({
          where: {
            providerId: revision.order.providerId,
            customerId: revision.order.customerId,
          },
          data: {
            isChatActive: false,
            removedReason: 'Customer opted out after service revision',
          },
        });
      }
      return {
        message: continueWithProvider
          ? 'Feedback submitted. You can continue chatting with this provider.'
          : 'Feedback submitted. Provider has been removed from your active chat.',
        revision: updateRevision,
      };
    });
  }

  /** The order's customer, provider, technician, or staff. */
  private async assertCanRead(orderId: string, actor: Actor) {
    if (isOrderStaff(actor.role)) return;
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        customer: { select: { userId: true } },
        provider: { select: { userId: true } },
        technician: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const parties = [
      order.customer.userId,
      order.provider.userId,
      order.technician?.userId,
    ];
    if (!parties.includes(actor.id))
      throw new ForbiddenException('You are not part of this order');
  }
}
