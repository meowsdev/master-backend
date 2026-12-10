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
import { assertProvider } from '../orders/orders.helpers';
import { isCustomServiceId } from '../order-placement/custom-service';
import { orderTiming, TIMING_SELECT } from '../order-timing/timing-rules';
import { OrderDispatchService } from './order-dispatch.service';
import { USER_EVENT_PUBLISHER } from './user-events';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import type { UserEventPublisher } from './user-events';

type Tx = Prisma.TransactionClient;
export type ReassignMode = 'ASSIGN' | 'OFFER';

/** How long the new provider has to answer a reassignment offer (the same as an admin's own offer). */
const reassignOfferMinutes = () =>
  Number(process.env.ADMIN_OFFER_MINUTES) || 15;
const RUNNING: OrderStatus[] = [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS];
/** Written on the old provider's / technician's waiting requests when the order leaves them. */
const CLOSED_NOTE = 'পার্টনার বদল হয়েছে, এই অনুরোধ আর প্রযোজ্য নয়।';

const ORDER_SELECT = {
  id: true,
  referenceCode: true,
  providerId: true,
  technicianId: true,
  customerId: true,
  serviceId: true,
  ...TIMING_SELECT,
  service: { select: { name: true, categoryId: true } },
  customer: { select: { userId: true } },
  provider: {
    select: {
      userId: true,
      companyName: true,
      user: { select: { name: true, username: true } },
    },
  },
  technician: { select: { userId: true } },
} satisfies Prisma.OrderSelect;
type ReassignableOrder = Prisma.OrderGetPayload<{
  select: typeof ORDER_SELECT;
}>;

interface Eligibility {
  isAvailable: boolean;
  isBlockedForNegative: boolean;
  user: {
    id: string;
    status: UserStatus;
    isRestricted: boolean;
    serviceAssignments: Array<{ id: string }>;
  };
}

/** The same reasons an admin's "Send to a provider" refuses a provider for. Null = they may get it. */
export function providerBlockedReason(
  provider: Eligibility,
  customerUserId: string,
  isCustomService = false,
): string | null {
  if (provider.user.id === customerUserId)
    return 'This is the customer themselves';
  if (provider.user.status !== UserStatus.ACTIVE)
    return provider.user.status === UserStatus.BANNED
      ? 'Banned'
      : 'Blocked or inactive';
  if (provider.user.isRestricted) return 'Restricted from new orders';
  if (provider.isBlockedForNegative) return 'Wallet is negative';
  if (!provider.isAvailable) return 'Not available for orders';
  if (!isCustomService && provider.user.serviceAssignments.length === 0)
    return 'Does not offer this service';
  return null;
}

/** A running order can change provider only before anyone arrived: after that cash, parts and work are in play. */
export function reassignBlock(order: {
  orderStatus: OrderStatus;
  arrivedAt: Date | null;
  completedAt: Date | null;
}): string | null {
  if (!RUNNING.includes(order.orderStatus) || order.completedAt)
    return 'Only a running order can be given to another provider';
  if (order.arrivedAt)
    return 'The provider has already arrived; the order can no longer be given to someone else';
  return null;
}

const nameOf = (
  provider:
    | ReassignableOrder['provider']
    | {
        companyName: string | null;
        user: { name: string | null; username: string | null };
      },
) =>
  provider.companyName?.trim() ||
  provider.user.name ||
  (provider.user.username ? `@${provider.user.username}` : 'Provider');

/*
 * An admin gives a running order, before anyone arrived (usually because its provider is hours late), to another
 * provider. ASSIGN moves it at once; OFFER lets the new provider accept or decline and moves it only on accept (the
 * old provider keeps it until then). When it moves, the old provider and their technician are removed from the order
 * and its chat, their waiting requests close, the new provider's arrival clock starts afresh, and a DONE row keeps
 * the old provider's record (a late arrival in their punctuality when they were late; no fine).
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
    toProviderId: string,
    mode: ReassignMode,
    rawReason: string,
  ) {
    const reason = rawReason?.trim() ?? '';
    if (reason.length < 3)
      throw new BadRequestException(
        'Write why the order is given to another provider',
      );

    const result = await this.prisma.$transaction(async (tx) => {
      // The lock dispatch and assignment take, so two admins (or an accept) never move the order at once.
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const order = await this.load(tx, orderId);
      const block = reassignBlock(order);
      if (block) throw new ConflictException(block);
      if (order.providerId === toProviderId)
        throw new BadRequestException(
          'The order is already with this provider',
        );

      const provider = await tx.providerProfile.findUnique({
        where: { id: toProviderId },
        select: {
          id: true,
          isAvailable: true,
          isBlockedForNegative: true,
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
      if (!provider) throw new NotFoundException('Provider not found');
      const isCustom = await this.isCustomService(tx, order.serviceId);
      const blocked = providerBlockedReason(
        provider,
        order.customer.userId,
        isCustom,
      );
      if (blocked)
        throw new BadRequestException(
          `This provider cannot be given the order: ${blocked}`,
        );

      // One change at a time: an earlier offer that nobody answered yet is withdrawn.
      await this.closeOpenOffers(tx, orderId);
      const row = await tx.orderReassignment.create({
        data: {
          orderId,
          fromProviderId: order.providerId,
          fromTechnicianId: order.technicianId,
          toProviderId,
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
          where: { orderId_providerId: { orderId, providerId: toProviderId } },
          update: { status: OfferStatus.OFFERED, expiresAt, respondedAt: null },
          create: { orderId, providerId: toProviderId, wave: 0, expiresAt },
        });
        return {
          kind: 'OFFER' as const,
          order,
          toUserId: provider.user.id,
          expiresAt,
        };
      }
      await this.move(
        tx,
        order,
        row.id,
        toProviderId,
        { id: actor.id, name: actor.name ?? null },
        `${nameOf(order.provider)} → ${nameOf(provider)}`,
        reason,
      );
      return { kind: 'ASSIGN' as const, order, toUserId: provider.user.id };
    });

    if (result.kind === 'OFFER') {
      void this.notifier?.notifyUsers(orderId, [result.toUserId], {
        text: 'চলমান একটি অর্ডার নেওয়ার অফার',
        body: 'সময় শেষ হওয়ার আগে গ্রহণ করুন।',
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
    return { orderId, providerId: toProviderId, mode };
  }

  /**
   * Staff: an order's provider changes, newest first, with names: who it went from and to, why, how late the old
   * provider was, and an offer still waiting (or run out).
   */
  async history(orderId: string) {
    const rows = await this.prisma.orderReassignment.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    if (rows.length === 0) return [];
    const ids = [
      ...new Set(rows.flatMap((row) => [row.fromProviderId, row.toProviderId])),
    ];
    const [providers, offers] = await Promise.all([
      this.prisma.providerProfile.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          companyName: true,
          user: { select: { id: true, name: true, username: true } },
        },
      }),
      this.prisma.orderOffer.findMany({
        where: { orderId, providerId: { in: ids } },
        select: { providerId: true, status: true, expiresAt: true },
      }),
    ]);
    const byId = new Map(providers.map((provider) => [provider.id, provider]));
    const person = (id: string) => {
      const provider = byId.get(id);
      return {
        providerId: id,
        userId: provider?.user.id ?? null,
        name: provider ? nameOf(provider) : 'Provider',
      };
    };
    const now = new Date();
    return rows.map((row) => {
      const offer = offers.find((item) => item.providerId === row.toProviderId);
      const isWaiting =
        row.state === 'OFFERED' &&
        offer?.status === OfferStatus.OFFERED &&
        offer.expiresAt > now;
      return {
        id: row.id,
        mode: row.mode,
        // OFFERED only while the new provider can still accept; an offer that ran out or was declined reads CLOSED.
        state: row.state === 'OFFERED' && !isWaiting ? 'CLOSED' : row.state,
        offerExpiresAt: isWaiting ? offer.expiresAt : null,
        from: person(row.fromProviderId),
        to: person(row.toProviderId),
        reason: row.reason,
        arrivalLateMin: row.arrivalLateMin,
        createdAt: row.createdAt,
        doneAt: row.doneAt,
      };
    });
  }

  /** The order's provider-to-be has a live reassignment offer on it (the accept call comes here instead of the usual one). */
  async hasLiveOffer(orderId: string, providerId: string) {
    const offer = await this.prisma.orderReassignment.findFirst({
      where: { orderId, toProviderId: providerId, state: 'OFFERED' },
      select: { id: true },
    });
    if (!offer) return false;
    const live = await this.prisma.orderOffer.findFirst({
      where: {
        orderId,
        providerId,
        status: OfferStatus.OFFERED,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    return Boolean(live);
  }

  /** The new provider accepts the reassignment offer: the order moves to them now. */
  async acceptOffer(orderId: string, user: { id: string; role: UserRole }) {
    if (user.role !== UserRole.PROVIDER)
      throw new ForbiddenException('Only a provider can accept an offer');
    const provider = await this.prisma.providerProfile.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        companyName: true,
        user: { select: { name: true, username: true } },
      },
    });
    if (!provider) throw new ForbiddenException('Provider profile not found');
    // A negative wallet is cleared before taking any order, as with a new one.
    await assertProvider(this.prisma, provider.id);

    const order = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const row = await tx.orderReassignment.findFirst({
        where: { orderId, toProviderId: provider.id, state: 'OFFERED' },
        orderBy: { createdAt: 'desc' },
      });
      if (!row)
        throw new BadRequestException('This order is no longer offered to you');
      await this.dispatch.assertLiveOffer(orderId, provider.id, tx);

      const current = await this.load(tx, orderId);
      // The old provider arrived meanwhile, or the order changed hands / finished: the offer ends, nothing moves.
      const block =
        reassignBlock(current) ??
        (current.providerId !== row.fromProviderId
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
            providerId: provider.id,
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
        provider.id,
        { id: row.actorId, name: admin?.name ?? null },
        `${nameOf(current.provider)} → ${nameOf(provider)}`,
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
      select: { id: true, toProviderId: true },
    });
    if (open.length === 0) return;
    await tx.orderReassignment.updateMany({
      where: { id: { in: open.map((row) => row.id) } },
      data: { state: 'CLOSED' },
    });
    await tx.orderOffer.updateMany({
      where: {
        orderId,
        providerId: { in: open.map((row) => row.toProviderId) },
        status: OfferStatus.OFFERED,
      },
      data: { status: OfferStatus.WITHDRAWN, respondedAt: new Date() },
    });
  }

  /** Moves the order to the new provider, in the caller's transaction. */
  private async move(
    tx: Tx,
    order: ReassignableOrder,
    rowId: string,
    toProviderId: string,
    admin: { id: string; name: string | null },
    who: string,
    reason: string,
  ) {
    const now = new Date();
    // The old provider's record: how late they were at this moment (their side of punctuality).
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

    // The new provider starts afresh: their arrival deadline counts from now; the old one's hold, extensions and
    // "did not come" complaint stay with the old one's record, not on the order.
    await tx.order.update({
      where: { id: order.id },
      data: {
        providerId: toProviderId,
        technicianId: null,
        acceptedAt: now,
        arrivalShiftMin: 0,
        arrivalDisputedAt: null,
        arrivalDisputeConfirmed: null,
        isOnHold: false,
        holdReason: null,
        heldAt: null,
      },
    });
    // The new provider's commission percent, their offer accepted, any other open offer withdrawn (as on any take).
    await this.dispatch.closeOffersAfterAcceptance(tx, order.id, toProviderId);

    // The old provider's / technician's waiting asks are no longer theirs to make.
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
        reason: `পার্টনার বদল: ${who}\nকারণ: ${reason}`.slice(0, 500),
      },
    });
  }

  /** After the move: the old provider and technician leave the chat, and the apps hear about it. Never undoes the move. */
  private async afterMove(order: ReassignableOrder, newProviderUserId: string) {
    const leaving = [order.provider.userId, order.technician?.userId].filter(
      (id): id is string => Boolean(id),
    );
    void this.notifier?.notifyUsers(order.id, leaving, {
      text: 'অর্ডারটি আর আপনার নেই',
      body: 'অর্ডারটি অন্য প্রোভাইডারকে দেওয়া হয়েছে।',
    });
    void this.notifier?.notifyUsers(order.id, [newProviderUserId], {
      text: 'চলমান একটি অর্ডার আপনাকে দেওয়া হয়েছে',
      body: 'দ্রুত কাস্টমারের সাথে যোগাযোগ করুন।',
    });
    void this.notifier?.notifyOrder(order.id, {
      to: ['CUSTOMER', 'COUNSELOR'],
      text: 'অর্ডারটি নতুন প্রোভাইডারকে দেওয়া হয়েছে',
      body: 'নতুন প্রোভাইডার কাজটি শেষ করবেন।',
    });
    try {
      const session = await this.prisma.chatSession.findUnique({
        where: {
          customerProfileId_categoryId: {
            customerProfileId: order.customerId,
            categoryId: order.service.categoryId,
          },
        },
        select: { id: true, providerId: true },
      });
      if (session) {
        for (const userId of leaving) {
          // Still on another of this customer's running orders in the same chat: they stay.
          const stillWorking = await this.prisma.order.count({
            where: {
              id: { not: order.id },
              customerId: order.customerId,
              service: { categoryId: order.service.categoryId },
              orderStatus: { in: RUNNING },
              OR: [{ provider: { userId } }, { technician: { userId } }],
            },
          });
          if (stillWorking > 0) continue;
          await this.prisma.chatParticipant.updateMany({
            where: { sessionId: session.id, userId, isActive: true },
            data: { isActive: false, leftAt: new Date() },
          });
          if (session.providerId === userId)
            await this.prisma.chatSession.update({
              where: { id: session.id },
              data: { providerId: newProviderUserId },
            });
        }
      }
    } catch (error) {
      this.logger.warn(
        `Could not move the chat of order ${order.id} to the new provider: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const payload = {
      orderId: order.id,
      referenceCode: order.referenceCode,
      serviceName: order.service.name,
    };
    this.publish(newProviderUserId, 'orderAssigned', payload);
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

  /** An admin's custom order (a service not in the catalog) or a customer's custom request: nobody has it switched on. */
  private async isCustomService(tx: Tx, serviceId: string) {
    if (await isCustomServiceId(tx, serviceId)) return true;
    const service = await tx.service.findUnique({
      where: { id: serviceId },
      select: { isCustom: true },
    });
    return Boolean(service?.isCustom);
  }
}
