import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OfferStatus,
  OrderStatus,
  Prisma,
  TimeExtensionStatus,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { assertPartner } from '../orders/orders.helpers';
import { isCustomServiceId } from '../order-placement/custom-service';
import { orderTiming, TIMING_SELECT } from '../order-timing/timing-rules';
import { OrderDispatchService } from './order-dispatch.service';
import { USER_EVENT_PUBLISHER } from './user-events';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import type { UserEventPublisher } from './user-events';
import { partnerBlockedReason } from '../../common/partner-eligibility';
import { readPartnerDueLimit } from '../platform-settings/platform-settings.service';

type Tx = Prisma.TransactionClient;
export type ReassignMode = 'ASSIGN' | 'OFFER';

/** How long the new partner has to answer a reassignment offer (the same as an admin's own offer). */
const reassignOfferMinutes = () =>
  Number(process.env.ADMIN_OFFER_MINUTES) || 15;
const RUNNING: OrderStatus[] = [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS];
/** Written on the old partner's / specialist's waiting requests when the order leaves them. */
const CLOSED_NOTE = 'The partner was changed, so this request no longer applies.';

const ORDER_SELECT = {
  id: true,
  referenceCode: true,
  partnerId: true,
  specialistId: true,
  clientId: true,
  serviceId: true,
  ...TIMING_SELECT,
  service: { select: { name: true, categoryId: true } },
  client: { select: { userId: true } },
  partner: {
    select: {
      userId: true,
      companyName: true,
      user: { select: { name: true, username: true } },
    },
  },
  specialist: { select: { userId: true } },
} satisfies Prisma.OrderSelect;
type ReassignableOrder = Prisma.OrderGetPayload<{
  select: typeof ORDER_SELECT;
}>;

interface Eligibility {
  isAvailable: boolean;
  isBlockedForNegative: boolean;
  walletBalance: Prisma.Decimal | number;
  isCompanyEmployee: boolean;
  dueLimit: number | null;
  user: {
    id: string;
    status: UserStatus;
    isRestricted: boolean;
    serviceAssignments: Array<{ id: string }>;
  };
}

/** Re-exported under its original name: other modules and the specs import it from here. */
export { partnerBlockedReason };

/** A running order can change partner only before anyone arrived: after that cash, parts and work are in play. */
export function reassignBlock(order: {
  orderStatus: OrderStatus;
  arrivedAt: Date | null;
  completedAt: Date | null;
}): string | null {
  if (!RUNNING.includes(order.orderStatus) || order.completedAt)
    return 'Only a running order can be given to another partner';
  if (order.arrivedAt)
    return 'The partner has already arrived; the order can no longer be given to someone else';
  return null;
}

const nameOf = (
  partner:
    | ReassignableOrder['partner']
    | {
        companyName: string | null;
        user: { name: string | null; username: string | null };
      },
) =>
  partner.companyName?.trim() ||
  partner.user.name ||
  (partner.user.username ? `@${partner.user.username}` : 'Partner');

/*
 * An admin gives a running order, before anyone arrived (usually because its partner is hours late), to another
 * partner. ASSIGN moves it at once; OFFER lets the new partner accept or decline and moves it only on accept (the
 * old partner keeps it until then). When it moves, the old partner and their specialist are removed from the order
 * and its chat, their waiting requests close, the new partner's arrival clock starts afresh, and a DONE row keeps
 * the old partner's record (a late arrival in their punctuality when they were late; no fine).
 */
@Injectable()
export class OrderReassignmentService {
  private readonly logger = new Logger(OrderReassignmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: OrderDispatchService,
    @Inject(USER_EVENT_PUBLISHER) private readonly events: UserEventPublisher,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  async reassign(
    actor: { id: string; name?: string | null },
    orderId: string,
    toPartnerId: string,
    mode: ReassignMode,
    rawReason: string,
  ) {
    const reason = rawReason?.trim() ?? '';
    if (reason.length < 3)
      throw new BadRequestException(
        'Write why the order is given to another partner',
      );

    const result = await this.prisma.$transaction(async (tx) => {
      // The lock dispatch and assignment take, so two admins (or an accept) never move the order at once.
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const order = await this.load(tx, orderId);
      const block = reassignBlock(order);
      if (block) throw new ConflictException(block);
      if (order.partnerId === toPartnerId)
        throw new BadRequestException(
          'The order is already with this partner',
        );

      const partner = await tx.partnerProfile.findUnique({
        where: { id: toPartnerId },
        select: {
          id: true,
          isAvailable: true,
          isBlockedForNegative: true,
          // How much they owe, and the limit it is measured against (owner, 2026-12-13).
          walletBalance: true,
          isCompanyEmployee: true,
          dueLimit: true,
          companyName: true,
          user: {
            select: {
              id: true,
              name: true,
              username: true,
              status: true,
              isRestricted: true,
              serviceAssignments: {
                where: { serviceId: order.serviceId, isActive: true },
                select: { id: true },
              },
            },
          },
        },
      });
      if (!partner) throw new NotFoundException('Partner not found');
      const isCustom = await this.isCustomService(tx, order.serviceId);
      const blocked = partnerBlockedReason(
        partner,
        order.client.userId,
        isCustom,
        await readPartnerDueLimit(tx),
      );
      if (blocked)
        throw new BadRequestException(
          `This partner cannot be given the order: ${blocked}`,
        );

      // One change at a time: an earlier offer that nobody answered yet is withdrawn.
      await this.closeOpenOffers(tx, orderId);
      const row = await tx.orderReassignment.create({
        data: {
          orderId,
          fromPartnerId: order.partnerId,
          fromSpecialistId: order.specialistId,
          toPartnerId,
          actorId: actor.id,
          mode,
          reason,
        },
      });

      if (mode === 'OFFER') {
        const expiresAt = new Date(
          Date.now() + reassignOfferMinutes() * 60 * 1000,
        );
        await tx.orderOffer.upsert({
          where: { orderId_partnerId: { orderId, partnerId: toPartnerId } },
          update: { status: OfferStatus.OFFERED, expiresAt, respondedAt: null },
          create: { orderId, partnerId: toPartnerId, wave: 0, expiresAt },
        });
        return {
          kind: 'OFFER' as const,
          order,
          toUserId: partner.user.id,
          expiresAt,
        };
      }
      await this.move(
        tx,
        order,
        row.id,
        toPartnerId,
        { id: actor.id, name: actor.name ?? null },
        `${nameOf(order.partner)} → ${nameOf(partner)}`,
        reason,
      );
      return { kind: 'ASSIGN' as const, order, toUserId: partner.user.id };
    });

    if (result.kind === 'OFFER') {
      void this.notifier?.notifyUsers(orderId, [result.toUserId], {
        text: 'An offer to take over a running order',
        body: 'Accept it before the time runs out.',
      });
      this.publish(result.toUserId, 'orderOffer', {
        orderId,
        referenceCode: result.order.referenceCode,
        serviceName: result.order.service.name,
        expiresAt: result.expiresAt.toISOString(),
      });
    } else {
      await this.afterMove(result.order, result.toUserId);
    }
    return { orderId, partnerId: toPartnerId, mode };
  }

  /**
   * Staff: an order's partner changes, newest first, with names: who it went from and to, why, how late the old
   * partner was, and an offer still waiting (or run out).
   */
  async history(orderId: string) {
    const rows = await this.prisma.orderReassignment.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    if (rows.length === 0) return [];
    const ids = [
      ...new Set(rows.flatMap((row) => [row.fromPartnerId, row.toPartnerId])),
    ];
    const [partners, offers] = await Promise.all([
      this.prisma.partnerProfile.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          companyName: true,
          user: { select: { id: true, name: true, username: true } },
        },
      }),
      this.prisma.orderOffer.findMany({
        where: { orderId, partnerId: { in: ids } },
        select: { partnerId: true, status: true, expiresAt: true },
      }),
    ]);
    const byId = new Map(partners.map((partner) => [partner.id, partner]));
    const person = (id: string) => {
      const partner = byId.get(id);
      return {
        partnerId: id,
        userId: partner?.user.id ?? null,
        name: partner ? nameOf(partner) : 'Partner',
      };
    };
    const now = new Date();
    return rows.map((row) => {
      const offer = offers.find((item) => item.partnerId === row.toPartnerId);
      const isWaiting =
        row.state === 'OFFERED' &&
        offer?.status === OfferStatus.OFFERED &&
        offer.expiresAt > now;
      return {
        id: row.id,
        mode: row.mode,
        // OFFERED only while the new partner can still accept; an offer that ran out or was declined reads CLOSED.
        state: row.state === 'OFFERED' && !isWaiting ? 'CLOSED' : row.state,
        offerExpiresAt: isWaiting ? offer.expiresAt : null,
        from: person(row.fromPartnerId),
        to: person(row.toPartnerId),
        reason: row.reason,
        arrivalLateMin: row.arrivalLateMin,
        createdAt: row.createdAt,
        doneAt: row.doneAt,
      };
    });
  }

  /** The order's partner-to-be has a live reassignment offer on it (the accept call comes here instead of the usual one). */
  async hasLiveOffer(orderId: string, partnerId: string) {
    const offer = await this.prisma.orderReassignment.findFirst({
      where: { orderId, toPartnerId: partnerId, state: 'OFFERED' },
      select: { id: true },
    });
    if (!offer) return false;
    const live = await this.prisma.orderOffer.findFirst({
      where: {
        orderId,
        partnerId,
        status: OfferStatus.OFFERED,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    return Boolean(live);
  }

  /** The new partner accepts the reassignment offer: the order moves to them now. */
  async acceptOffer(orderId: string, user: { id: string; role: UserRole }) {
    if (user.role !== UserRole.PARTNER)
      throw new ForbiddenException('Only a partner can accept an offer');
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        companyName: true,
        user: { select: { name: true, username: true } },
      },
    });
    if (!partner) throw new ForbiddenException('Partner profile not found');
    // A negative wallet is cleared before taking any order, as with a new one.
    await assertPartner(this.prisma, partner.id);

    const order = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const row = await tx.orderReassignment.findFirst({
        where: { orderId, toPartnerId: partner.id, state: 'OFFERED' },
        orderBy: { createdAt: 'desc' },
      });
      if (!row)
        throw new BadRequestException('This order is no longer offered to you');
      await this.dispatch.assertLiveOffer(orderId, partner.id, tx);

      const current = await this.load(tx, orderId);
      // The old partner arrived meanwhile, or the order changed hands / finished: the offer ends, nothing moves.
      const block =
        reassignBlock(current) ??
        (current.partnerId !== row.fromPartnerId
          ? 'The order has changed hands since the offer'
          : null);
      if (block) {
        await tx.orderReassignment.update({
          where: { id: row.id },
          data: { state: 'CLOSED' },
        });
        await tx.orderOffer.updateMany({
          where: {
            orderId,
            partnerId: partner.id,
            status: OfferStatus.OFFERED,
          },
          data: { status: OfferStatus.WITHDRAWN, respondedAt: new Date() },
        });
        throw new ConflictException(
          `This order is no longer offered to you: ${block}`,
        );
      }
      const admin = await tx.user.findUnique({
        where: { id: row.actorId },
        select: { id: true, name: true },
      });
      await this.move(
        tx,
        current,
        row.id,
        partner.id,
        { id: row.actorId, name: admin?.name ?? null },
        `${nameOf(current.partner)} → ${nameOf(partner)}`,
        row.reason,
      );
      return current;
    });

    await this.afterMove(order, user.id);
    return { orderId, accepted: true };
  }

  /** Withdraws the order's reassignment offer nobody answered (an admin sending a new one, or the order closing). */
  private async closeOpenOffers(tx: Tx, orderId: string) {
    const open = await tx.orderReassignment.findMany({
      where: { orderId, state: 'OFFERED' },
      select: { id: true, toPartnerId: true },
    });
    if (open.length === 0) return;
    await tx.orderReassignment.updateMany({
      where: { id: { in: open.map((row) => row.id) } },
      data: { state: 'CLOSED' },
    });
    await tx.orderOffer.updateMany({
      where: {
        orderId,
        partnerId: { in: open.map((row) => row.toPartnerId) },
        status: OfferStatus.OFFERED,
      },
      data: { status: OfferStatus.WITHDRAWN, respondedAt: new Date() },
    });
  }

  /** Moves the order to the new partner, in the caller's transaction. */
  private async move(
    tx: Tx,
    order: ReassignableOrder,
    rowId: string,
    toPartnerId: string,
    admin: { id: string; name: string | null },
    who: string,
    reason: string,
  ) {
    const now = new Date();
    // The old partner's record: how late they were at this moment (their side of punctuality).
    const timing = orderTiming(order, now);
    await tx.orderReassignment.update({
      where: { id: rowId },
      data: {
        state: 'DONE',
        doneAt: now,
        arrivalLateMin: timing?.arrivalLateMin ?? 0,
        noShowConfirmed: order.arrivalDisputeConfirmed === true,
      },
    });

    // The new partner starts afresh: their arrival deadline counts from now; the old one's hold, extensions and
    // "did not come" complaint stay with the old one's record, not on the order.
    await tx.order.update({
      where: { id: order.id },
      data: {
        partnerId: toPartnerId,
        specialistId: null,
        acceptedAt: now,
        arrivalShiftMin: 0,
        arrivalDisputedAt: null,
        arrivalDisputeConfirmed: null,
        isOnHold: false,
        holdReason: null,
        heldAt: null,
      },
    });
    // The new partner's commission percent, their offer accepted, any other open offer withdrawn (as on any take).
    await this.dispatch.closeOffersAfterAcceptance(tx, order.id, toPartnerId);

    // The old partner's / specialist's waiting asks are no longer theirs to make.
    await tx.orderStatusRequest.updateMany({
      where: { orderId: order.id, state: 'PENDING' },
      data: {
        state: 'REJECTED',
        decidedById: admin.id,
        decidedByName: admin.name,
        decidedAt: now,
        decisionNote: CLOSED_NOTE,
      },
    });
    await tx.orderTimeExtension.updateMany({
      where: { orderId: order.id, status: TimeExtensionStatus.PENDING },
      data: { status: TimeExtensionStatus.DECLINED, respondedAt: now },
    });

    // In the order's status history, for everyone who reads it.
    await tx.orderStatusLog.create({
      data: {
        orderId: order.id,
        changedById: admin.id,
        changedByRole: UserRole.ADMIN,
        changedByName: admin.name,
        fromStatus: order.orderStatus,
        toStatus: order.orderStatus,
        wasOnHold: false,
        isOnHold: false,
        reason: `Partner changed: ${who}\nReason: ${reason}`.slice(0, 500),
      },
    });
  }

  /** After the move: the old partner and specialist leave the chat, and the apps hear about it. Never undoes the move. */
  private async afterMove(order: ReassignableOrder, newPartnerUserId: string) {
    const leaving = [order.partner.userId, order.specialist?.userId].filter(
      (id): id is string => Boolean(id),
    );
    void this.notifier?.notifyUsers(order.id, leaving, {
      text: 'This order is no longer yours',
      body: 'The order has been given to another partner.',
    });
    void this.notifier?.notifyUsers(order.id, [newPartnerUserId], {
      text: 'A running order has been given to you',
      body: 'Contact the client as soon as you can.',
    });
    void this.notifier?.notifyOrder(order.id, {
      to: ['CLIENT', 'COUNSELOR'],
      text: 'The order has been given to a new partner',
      body: 'The new partner will finish the work.',
    });
    try {
      const session = await this.prisma.chatSession.findUnique({
        where: {
          clientProfileId_categoryId: {
            clientProfileId: order.clientId,
            categoryId: order.service.categoryId,
          },
        },
        select: { id: true, partnerId: true },
      });
      if (session) {
        for (const userId of leaving) {
          // Still on another of this client's running orders in the same chat: they stay.
          const stillWorking = await this.prisma.order.count({
            where: {
              id: { not: order.id },
              clientId: order.clientId,
              service: { categoryId: order.service.categoryId },
              orderStatus: { in: RUNNING },
              OR: [{ partner: { userId } }, { specialist: { userId } }],
            },
          });
          if (stillWorking > 0) continue;
          await this.prisma.chatParticipant.updateMany({
            where: { sessionId: session.id, userId, isActive: true },
            data: { isActive: false, leftAt: new Date() },
          });
          if (session.partnerId === userId)
            await this.prisma.chatSession.update({
              where: { id: session.id },
              data: { partnerId: newPartnerUserId },
            });
        }
      }
    } catch (error) {
      this.logger.warn(
        `Could not move the chat of order ${order.id} to the new partner: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const payload = {
      orderId: order.id,
      referenceCode: order.referenceCode,
      serviceName: order.service.name,
    };
    this.publish(newPartnerUserId, 'orderAssigned', payload);
    for (const userId of leaving) this.publish(userId, 'orderRemoved', payload);
  }

  private publish(
    userId: string,
    event: string,
    payload: Record<string, unknown>,
  ) {
    try {
      this.events.publishToUser(userId, event, payload);
    } catch (error) {
      this.logger.warn(
        `Could not send ${event} to ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async load(tx: Tx, orderId: string) {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: ORDER_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  /** An admin's custom order (a service not in the catalog) or a client's custom request: nobody has it switched on. */
  private async isCustomService(tx: Tx, serviceId: string) {
    if (await isCustomServiceId(tx, serviceId)) return true;
    const service = await tx.service.findUnique({
      where: { id: serviceId },
      select: { isCustom: true },
    });
    return Boolean(service?.isCustom);
  }
}
