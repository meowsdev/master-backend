import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  UserRole,
  OrderStatus,
  OrderCreator,
  Prisma,
  ServiceKind,
} from '@prisma/client';
import type { OrderStatusRequest } from '@prisma/client';
import { changeWalletBalance } from '../partner-wallet/wallet-ledger';
import {
  OrderExpenseClaimService,
  approvedClaimData,
} from '../order-expense-claim/order-expense-claim.service';
import { ExpenseItemDto } from '../order-expense-claim/dto/expense-claim.dto';
import { OrderReassignmentService } from '../order-dispatch/order-reassignment.service';
import {
  CompletionFigures,
  OrderCompletionService,
} from '../order-completion/order-completion.service';
import { AUTO_APPROVE_AFTER_MS, AUTO_APPROVER } from './auto-approver';
import { AdminRequestAlertsService } from '../admin-requests/admin-request-alerts.service';
import { OrderCounselorService } from '../order-counselor/order-counselor.service';
import { OrderCreatedSmsService } from '../re-engagement/order-created-sms.service';
import {
  ORDER_EVERYONE,
  OrderNotifierService,
} from '../notifications/order-notifier.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  OrderDispatchService,
  ServiceLocation,
} from '../order-dispatch/order-dispatch.service';
import {
  assertCanManageSpecialists,
  isHoldStaff as isHoldStaffRole,
  isOrderStaff,
  isStatusStaff as isStatusStaffRole,
} from '../auth/role-policy';
import { createWithUniqueReference } from './order-reference';
import { AreaNotCoveredException } from './area-not-covered.exception';
import { acceptanceStamp, completionStamp } from './order-view';
import { shiftOnResume } from '../order-timing/timing-rules';
import { CreateCustomOrderDto } from './dto/create-custom-order.dto';
import { SetOrderHoldDto } from './dto/set-order-hold.dto';
import {
  assertOrderMove,
  holdProblem,
  orderMoveContext,
} from './order-transitions';
import { ChangeOrderStatusDto } from './dto/change-order-status.dto';
import { ApproveStatusRequestDto } from './dto/approve-status-request.dto';
import {
  followUpDeadline,
  followUpStartOf,
  recordMissIfDue,
} from './hold-follow-up';

/** What each status is called in the bell (owner, 2026-12-10: every action reaches the people on the order). */
const STATUS_NOTICE: Partial<Record<OrderStatus, string>> = {
  [OrderStatus.PENDING]: 'Order is waiting again',
  [OrderStatus.ACCEPTED]: 'Order accepted',
  [OrderStatus.IN_PROGRESS]: 'Work started',
  [OrderStatus.COMPLETED]: 'Order completed',
  [OrderStatus.CANCELLED]: 'Order cancelled',
};
const statusNotice = (status: OrderStatus) =>
  STATUS_NOTICE[status] ?? 'Order status changed';

/** The order's own workers: a follow-up they set is theirs to keep. */
const WORKER_ROLES: UserRole[] = [UserRole.PARTNER, UserRole.SPECIALIST];
import { isCustomServiceId } from '../order-placement/custom-service';
import { ownOrderChargePercentFor } from '../platform-settings/platform-settings.service';
import {
  UpdateOrderDto,
  UpdateOrderStatusDto,
} from './dto/update-order-status.dto';
import {
  ORDER_RELATIONS_INCLUDE,
  calculateOrderPrices,
  commissionFor,
  handleCommissionBalance,
  normalizeOrderStatus,
  partnerCommissionPercent,
  assertPartner,
  assertClient,
  assertService,
  assertSpecialist,
} from './orders.helpers';
import { pageArgs, PageQueryDto, PrismaPage } from '../../common/pagination';

/** A cancel with cash paid: the amount, and the parts costs approved with it (who wrote them, who approved). */
type CancelSettlement = {
  paidAmount: number;
  costs?: {
    items: ExpenseItemDto[];
    submittedBy: { id: string; role: UserRole };
    approvedBy: { id: string; role: UserRole };
  };
};

/** The hold / cancel form's answers (see closeAnswerOf). */
type CloseAnswer = {
  clientPaid: boolean;
  paidAmount: number;
  expenses: ExpenseItemDto[];
};

/**
 * Who created an order, recorded on it as a tag. `ownPartnerId`: a partner creating an order for their own
 * client; it is given to that partner directly and charged by the admin's partner-order rule.
 */
export interface OrderOrigin {
  createdByRole: OrderCreator;
  createdById: string;
  ownPartnerId?: string;
  /** A specialist creating an order for their partner (ownPartnerId): they are its specialist from the start. */
  specialistId?: string;
}

/** Platform staff who may read any order. */

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: OrderDispatchService,
    @Optional() private readonly expenses?: OrderExpenseClaimService,
    @Optional() private readonly reassignment?: OrderReassignmentService,
    @Optional() private readonly completion?: OrderCompletionService,
    @Optional() private readonly alerts?: AdminRequestAlertsService,
    @Optional() private readonly counselors?: OrderCounselorService,
    @Optional() private readonly notifier?: OrderNotifierService,
    @Optional() private readonly orderSms?: OrderCreatedSmsService,
  ) {}

  /**
   * `serviceLocation` is where the work will be done (the client's choice on the order, not their
   * profile address). It decides which partners hear about the order.
   */
  /**
   * `options.serviceIds`: every sub-service of a cart order (partners must offer all of them).
   * `options.isPricePending`: a client's custom order, priced later by the partner's accepted quote.
   */
  async create(
    data: CreateCustomOrderDto,
    user?: { id: string; role: UserRole },
    serviceLocation?: ServiceLocation,
    options: {
      serviceIds?: string[];
      isPricePending?: boolean;
      /** Digital orders: the free revisions the picked option includes. Left out, the platform default applies. */
      revisionAllowance?: number | null;
      origin?: OrderOrigin;
      /**
       * The partner the **client themselves** picked before placing the order (owner, 2027-01-01): it is
       * theirs from the start, so nobody is offered it and no wave goes out. Unlike `origin.ownPartnerId`
       * -- a partner booking for their own client -- this is an ordinary client order, so it is charged the
       * partner's ordinary commission. Whoever sets it has already checked the partner may take the work
       * (`partnerBlockedReason`); this method trusts that check, as it trusts `origin`.
       */
      givenToPartnerId?: string;
      unassigned?: {
        status: 'HOLD' | 'CANCELLED';
        reason: string;
        followUpAt?: Date;
      };
    } = {},
  ) {
    // A client (or anyone else) can't choose the specialist; only an admin assigns one.
    if (data.specialistId !== undefined) assertCanManageSpecialists(user?.role);

    // An admin's custom order hangs off the hidden (inactive) custom service on purpose.
    if (!(await isCustomServiceId(this.prisma, data.serviceId)))
      await assertService(this.prisma, data.serviceId);

    // 1. Resolve Client ID from input or authenticated session
    let clientId = data.clientId;
    if (!clientId && user) {
      const client = await this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!client) {
        const createdClient = await this.prisma.clientProfile.create({
          data: { userId: user.id },
          select: { id: true },
        });
        clientId = createdClient.id;
      } else {
        clientId = client.id;
      }
    }

    if (!clientId) {
      throw new BadRequestException(
        'Client profile is required to place an order',
      );
    }
    await assertClient(this.prisma, clientId);
    const clientAccount = await this.prisma.clientProfile.findUnique({
      where: { id: clientId },
      select: { user: { select: { isRestricted: true } } },
    });
    if (clientAccount?.user.isRestricted) {
      throw new ForbiddenException(
        'This account is restricted from placing new orders. Please contact support.',
      );
    }

    // The main service decides which chat the order is a tab of, and which of the two kinds the order is
    // (docs/digital-service.md): the kind is read once here, copied onto the order below, and never read from the
    // category again. It also decides who may be asked: a digital order goes to digital partners only.
    const serviceRow = await this.prisma.service.findUnique({
      where: { id: data.serviceId },
      select: { categoryId: true, category: { select: { kind: true } } },
    });
    // Missing category (a custom service): HOME, as every order was before the two kinds existed.
    const serviceKind = serviceRow?.category?.kind ?? ServiceKind.HOME;

    // 2. Matching. Without a named partner the order is offered to a group of eligible partners at once
    // (see OrderDispatchService); the first to accept gets it. A partner with no matching skill is never asked.
    // A partner's own order goes to them alone: it is never offered to other partners.
    const ownPartnerId = options.origin?.ownPartnerId;
    const chosenPartnerId = options.givenToPartnerId;
    let partnerId = ownPartnerId ?? chosenPartnerId ?? data.partnerId;
    /* Named by its partner from the start -- the partner's own order, or the one a client picked them for.
       Either way it is taken, not offered: a PENDING order nobody holds an offer on is invisible to them. */
    const takenAtOnce = Boolean(ownPartnerId ?? chosenPartnerId);
    let isOfferedToGroup = false;
    // Staff's Unassigned order (owner, 2026-12-08): kept on hold, or as cancelled, with nobody asked. The row still
    // needs a partner, so a stand-in fills it (an eligible one if any, else any partner, even where nobody serves the
    // area yet); partners see a pending order only while they hold a live offer (a cancelled one only if they had
    // taken it), so the stand-in never sees it. Staff send a held one on later.
    const unassigned =
      options.unassigned && !partnerId ? options.unassigned : null;
    const isHeldForStaff = Boolean(unassigned);
    // Placed where no partner serves the area (owner, 2026-12-08): kept as a Hold order with a stand-in partner,
    // offered to nobody, its chat closed, in staff's Unserved list until staff assign a partner.
    let isUnserved = false;
    if (!partnerId && isHeldForStaff) {
      const clientRow = await this.prisma.clientProfile.findUnique({
        where: { id: clientId },
        select: { userId: true },
      });
      const eligibleIds = await this.dispatch.findEligiblePartnerIds({
        serviceId: data.serviceId,
        serviceIds: options.serviceIds,
        clientUserId: clientRow?.userId,
        location: serviceLocation,
        serviceKind,
      });
      const standIn =
        eligibleIds[0] ??
        (
          await this.prisma.partnerProfile.findFirst({
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          })
        )?.id;
      if (!standIn)
        throw new BadRequestException(
          'There is no partner account yet, so the order cannot be kept',
        );
      partnerId = standIn;
    } else if (!partnerId) {
      const clientRow = await this.prisma.clientProfile.findUnique({
        where: { id: clientId },
        select: { userId: true },
      });
      const offerIds = await this.dispatch.findEligiblePartnerIds({
        serviceId: data.serviceId,
        serviceIds: options.serviceIds,
        clientUserId: clientRow?.userId,
        location: serviceLocation,
        serviceKind,
      });
      // A Permanent partner (company employee) covering the upazila counts too: offers never reach them, the first
      // dispatch below gives them the order straight away (owner, 2026-12-09).
      const employeeId =
        offerIds.length > 0
          ? null
          : await this.dispatch.pickCompanyEmployee({
              serviceId: data.serviceId,
              serviceIds: options.serviceIds,
              clientUserId: clientRow?.userId,
              location: serviceLocation,
            });
      const eligibleIds = employeeId ? [employeeId] : offerIds;
      if (eligibleIds.length === 0) {
        if (!serviceLocation)
          throw new BadRequestException(
            'No service partner offers this service right now. Please try again shortly.',
          );
        // In an area nobody serves yet: a Hold order for staff. Only when there is no partner account at all is it
        // refused (the placement service then keeps the request for staff, as before).
        const standIn = (
          await this.prisma.partnerProfile.findFirst({
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          })
        )?.id;
        if (!standIn) throw new AreaNotCoveredException();
        partnerId = standIn;
        isUnserved = true;
      } else {
        // The order row needs a partner; this one only stands in until someone accepts and replaces it.
        partnerId = eligibleIds[0];
        isOfferedToGroup = true;
      }
    }

    // A partner named directly must be able to take work now. An order offered to a group only has a stand-in
    // here (it may owe a due: a negative wallet still gets offers), and the wallet is checked when someone accepts.
    if (!isOfferedToGroup && !isHeldForStaff && !isUnserved)
      await assertPartner(this.prisma, partnerId);
    // A specialist's own order (for their partner) is theirs to work on; only that origin sets it, never the request.
    const specialistId = data.specialistId ?? options.origin?.specialistId;
    await assertSpecialist(this.prisma, specialistId);

    // A client may run several orders of the same service at once; each order has its own
    // chat tab, assignee and lifecycle, so nothing here limits how many are active.

    // The partner's own commission percent. For an order offered to a group this is the stand-in's; it is
    // worked out again for whoever accepts (OrderDispatchService.closeOffersAfterAcceptance).
    // A partner's own order (Partner created) has its own charge: the percent an admin set for this partner, or
    // the admin's one rule for every partner (0 while it is off).
    const commissionPercent = ownPartnerId
      ? await ownOrderChargePercentFor(this.prisma, ownPartnerId)
      : await partnerCommissionPercent(this.prisma, partnerId);
    const prices = {
      ...calculateOrderPrices({ ...data, commissionPercent }),
      commissionRate: commissionPercent,
    };
    const createdOrder = await createWithUniqueReference((referenceCode) =>
      this.prisma.order.create({
        data: {
          referenceCode,
          partnerId,
          clientId,
          specialistId,
          serviceId: data.serviceId,
          categoryId: serviceRow?.categoryId ?? null,
          serviceKind,
          // The order's own copy of its free revisions, for the same reason as serviceKind above: an option
          // edited later must not change an order already running under the number the client was shown.
          revisionAllowance:
            serviceKind === ServiceKind.DIGITAL
              ? (options.revisionAllowance ?? null)
              : null,
          isPricePending: options.isPricePending ?? false,
          ...(unassigned?.status === 'HOLD'
            ? {
                isOnHold: true,
                holdReason: unassigned.reason,
                heldAt: new Date(),
                followUpAt: unassigned.followUpAt ?? null,
              }
            : {}),
          ...(unassigned?.status === 'CANCELLED'
            ? { orderStatus: OrderStatus.CANCELLED }
            : {}),
          ...(isUnserved
            ? {
                isOnHold: true,
                holdReason:
                  'No partner in this area yet. Talk to support: work starts once a partner is arranged',
                heldAt: new Date(),
                unservedAt: new Date(),
              }
            : {}),
          createdByRole:
            options.origin?.createdByRole ??
            (user && isOrderStaff(user.role)
              ? OrderCreator.ADMIN
              : OrderCreator.CLIENT),
          createdById: options.origin?.createdById ?? user?.id ?? null,
          // The partner made it, or the client picked them: either way it is theirs and taken from the start,
          // with nothing to accept. IN_PROGRESS, as a partner's Accept sets it: extra charges, quotes and Work
          // Complete all need it, and nothing moves an order on from ACCEPTED.
          ...(takenAtOnce
            ? { orderStatus: OrderStatus.IN_PROGRESS, acceptedAt: new Date() }
            : {}),
          ...prices,
        },
        include: ORDER_RELATIONS_INCLUDE,
      }),
    );

    if (isOfferedToGroup)
      await this.dispatch.dispatchNextWave(
        createdOrder.id,
        serviceLocation,
        options.serviceIds,
      );
    // A counselor for it (the maker if a counselor, else the least busy). Never throws; the sweeper retries.
    await this.counselors?.assignNewOrder(
      createdOrder.id,
      options.origin?.createdById ?? user?.id,
    );
    void this.notifier?.notifyOrder(createdOrder.id, {
      to: ORDER_EVERYONE,
      text: 'New order created',
      body: isUnserved
        ? 'No partner in this area yet: support is on it.'
        : unassigned?.status === 'HOLD'
          ? 'Order is on hold: work starts once a partner is arranged.'
          : createdOrder.orderStatus === OrderStatus.PENDING
            ? 'Work starts once a partner accepts.'
            : null,
      exceptUserId: options.origin?.createdById ?? user?.id ?? null,
    });
    // A client the app cannot reach at all (a new number, one never verified by OTP, or one that logged out) hears
    // about the order by SMS instead; everyone else only by the bell above (owner, 2026-12-19).
    void this.orderSms?.tellClient(createdOrder.id);
    return createdOrder;
  }

  findAll() {
    return this.prisma.order.findMany({
      orderBy: { createdAt: 'desc' },
      include: ORDER_RELATIONS_INCLUDE,
    });
  }

  /**
   * The role comes from the signed-in account only. A number has exactly one role, so the old `x-active-role`
   * header added nothing but a hole: anyone could send PARTNER and have a partner profile made for them.
   */
  async findAllForUser(
    user: { id: string; role: UserRole },
    page?: PageQueryDto,
  ) {
    const orders = await this.listForUser(user, page);
    return this.withLastActivity(orders);
  }

  /**
   * Each order with `lastActivityAt`: when anyone last did something in it, so every role's list can put the latest
   * on top, like WhatsApp. The latest of: placed, accepted, arrived, held, completed, cancel settled, legal escalation,
   * a chat message (any side, cards included), a status change, a hold / cancel / complete request or its answer, an
   * extra charge or its answer, an advance payment. Not `updatedAt`: background jobs touch orders too, and the list
   * must not jump by itself. Best effort: if the query fails, the list comes without it (sorted by placed time).
   */
  private async withLastActivity<T extends { id: string; createdAt: Date }>(
    orders: T[],
  ): Promise<Array<T & { lastActivityAt: Date }>> {
    if (orders.length === 0) return [];
    const latest = new Map<string, Date>();
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ id: string; lastActivityAt: Date | null }>
      >`
        SELECT o."id", GREATEST(
          o."createdAt", o."acceptedAt", o."arrivedAt", o."heldAt", o."completedAt", o."cancelSettledAt", o."legalEscalatedAt",
          (SELECT MAX(m."createdAt") FROM "Message" m WHERE m."orderId" = o."id" AND m."isDeleted" = false),
          (SELECT MAX(l."createdAt") FROM "OrderStatusLog" l WHERE l."orderId" = o."id"),
          (SELECT MAX(GREATEST(r."createdAt", r."decidedAt")) FROM "OrderStatusRequest" r WHERE r."orderId" = o."id"),
          (SELECT MAX(GREATEST(e."createdAt", e."respondedAt")) FROM "ExtraChargeRequest" e WHERE e."orderId" = o."id"),
          (SELECT MAX(a."createdAt") FROM "OrderAdvancePayment" a WHERE a."orderId" = o."id")
        ) AS "lastActivityAt"
        FROM "Order" o
        WHERE o."id" = ANY(${orders.map((order) => order.id)}::text[])`;
      for (const row of rows)
        if (row.lastActivityAt) latest.set(row.id, row.lastActivityAt);
    } catch (error) {
      this.logger.warn(
        `Order activity times not loaded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return orders.map((order) => ({
      ...order,
      lastActivityAt: latest.get(order.id) ?? order.createdAt,
    }));
  }

  private async listForUser(
    user: { id: string; role: UserRole },
    page?: PageQueryDto,
  ) {
    // Nothing sent and ORDER_LIST_MAX unset => `{}`, so every query below is byte-identical to before.
    const paging = pageArgs(page, 'ORDER_LIST_MAX');
    const effectiveRole = user.role;

    if (effectiveRole === UserRole.PARTNER) {
      let partner = await this.prisma.partnerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!partner) {
        partner = await this.prisma.partnerProfile.create({
          data: {
            userId: user.id,
            isAvailable: true,
            isBlockedForNegative: false,
          },
          select: { id: true },
        });
      }

      // What a partner sees: their own orders once they have taken them (a cancelled one only if they had),
      // plus new orders currently offered to them. A partner with no matching skill is never offered any,
      // so they see no new orders. Other partners' offers are never exposed.
      const now = new Date();
      const orders = await this.prisma.order.findMany({
        where: {
          OR: [
            {
              partnerId: partner.id,
              orderStatus: {
                notIn: [OrderStatus.PENDING, OrderStatus.CANCELLED],
              },
            },
            {
              partnerId: partner.id,
              orderStatus: OrderStatus.CANCELLED,
              acceptedAt: { not: null },
            },
            {
              orderStatus: OrderStatus.PENDING,
              offers: {
                some: {
                  partnerId: partner.id,
                  status: 'OFFERED',
                  expiresAt: { gt: now },
                },
              },
            },
            // A running order an admin offered them in place of its late partner (nobody arrived yet).
            {
              orderStatus: {
                in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS],
              },
              partnerId: { not: partner.id },
              arrivedAt: null,
              offers: {
                some: {
                  partnerId: partner.id,
                  status: 'OFFERED',
                  expiresAt: { gt: now },
                },
              },
              reassignments: {
                some: { toPartnerId: partner.id, state: 'OFFERED' },
              },
            },
          ],
          ...(paging.where ?? {}),
        },
        orderBy: { createdAt: 'desc' },
        ...(paging.take ? { take: paging.take } : {}),
        include: {
          ...ORDER_RELATIONS_INCLUDE,
          offers: {
            where: { partnerId: partner.id, status: 'OFFERED' },
            select: { expiresAt: true },
          },
        },
      });
      // `myOfferExpiresAt`: when the offer on this order runs out, so the screen can count down.
      return orders.map(({ offers, ...order }) => {
        if (
          order.partnerId !== partner.id &&
          order.orderStatus !== OrderStatus.PENDING
        ) {
          // A reassignment offer reads like any new offer (Accept / Decline) until they take it: none of the old
          // partner's running state (their specialist, hold, requests, the clock) is shown to them.
          return {
            ...order,
            orderStatus: OrderStatus.PENDING,
            acceptedAt: null,
            specialistId: null,
            specialist: null,
            isOnHold: false,
            holdReason: null,
            heldAt: null,
            statusRequests: [],
            myOfferExpiresAt: offers[0]?.expiresAt ?? null,
            isReassignOffer: true,
          };
        }
        return {
          ...order,
          myOfferExpiresAt:
            order.orderStatus === OrderStatus.PENDING
              ? (offers[0]?.expiresAt ?? null)
              : null,
        };
      });
    }

    if (effectiveRole === UserRole.SPECIALIST) {
      const specialist = await this.prisma.specialistProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!specialist) return [];
      return this.prisma.order.findMany({
        where: { specialistId: specialist.id, ...(paging.where ?? {}) },
        orderBy: { createdAt: 'desc' },
        ...(paging.take ? { take: paging.take } : {}),
        include: ORDER_RELATIONS_INCLUDE,
      });
    }

    if (effectiveRole === UserRole.CLIENT) {
      const client = await this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!client) return [];
      return this.findByClient(client.id, paging);
    }

    // Platform Staff (ADMIN, MANAGER, SUPPORT, HR) can oversee all orders
    return this.findAllForStaff(paging);
  }

  /**
   * Every order for staff, and which pending ones need a person: nobody holds a live offer for them (everyone
   * asked said no or let it expire), so they would sit there for ever without an admin sending them on.
   */
  async findAllForStaff(paging: PrismaPage = {}) {
    const orders = await this.prisma.order.findMany({
      ...(paging.where ? { where: paging.where } : {}),
      orderBy: { createdAt: 'desc' },
      ...(paging.take ? { take: paging.take } : {}),
      include: {
        ...ORDER_RELATIONS_INCLUDE,
        offers: {
          where: { status: 'OFFERED', expiresAt: { gt: new Date() } },
          select: { id: true },
          take: 1,
        },
        _count: {
          select: {
            offers: true,
            expenseClaims: { where: { status: 'PENDING' } },
          },
        },
      },
    });
    return orders.map(({ offers, _count, ...order }) => ({
      ...order,
      needsAttention:
        order.orderStatus === OrderStatus.PENDING && offers.length === 0,
      offerCount: _count.offers,
      // The partner sent the job's costs and an admin has not reviewed them yet.
      hasPendingExpenseClaim: _count.expenseClaims > 0,
    }));
  }

  /** A partner reads only their own orders; staff read anyone's. Clients, specialists and other partners are turned away. */
  async findByPartnerForUser(
    partnerId: string,
    user: { id: string; role: UserRole },
  ) {
    if (!isOrderStaff(user.role)) {
      const own =
        user.role === UserRole.PARTNER
          ? await this.prisma.partnerProfile.findUnique({
              where: { userId: user.id },
              select: { id: true },
            })
          : null;
      if (own?.id !== partnerId)
        throw new ForbiddenException('You can only see your own orders');
    }
    return this.findByPartner(partnerId);
  }

  /** A client reads only their own orders; staff read anyone's. */
  async findByClientForUser(
    clientId: string,
    user: { id: string; role: UserRole },
  ) {
    if (!isOrderStaff(user.role)) {
      const own =
        user.role === UserRole.CLIENT
          ? await this.prisma.clientProfile.findUnique({
              where: { userId: user.id },
              select: { id: true },
            })
          : null;
      if (own?.id !== clientId)
        throw new ForbiddenException('You can only see your own orders');
    }
    return this.findByClient(clientId);
  }

  findByPartner(partnerId: string) {
    return this.prisma.order.findMany({
      where: { partnerId },
      orderBy: { createdAt: 'desc' },
      include: ORDER_RELATIONS_INCLUDE,
    });
  }

  findByClient(clientId: string, paging: PrismaPage = {}) {
    return this.prisma.order.findMany({
      where: { clientId, ...(paging.where ?? {}) },
      orderBy: { createdAt: 'desc' },
      ...(paging.take ? { take: paging.take } : {}),
      include: ORDER_RELATIONS_INCLUDE,
    });
  }

  async findOne(id: string) {
    // Robust ID resolution: Try full UUID first, then look for short ID match
    let order = await this.prisma.order.findUnique({
      where: { id },
      include: ORDER_RELATIONS_INCLUDE,
    });

    if (!order && id.length === 8) {
      // If it looks like a short ID, try to find by prefix
      order = await this.prisma.order.findFirst({
        where: {
          id: {
            startsWith: id.toLowerCase(),
          },
        },
        include: ORDER_RELATIONS_INCLUDE,
      });
    }

    if (!order) {
      throw new NotFoundException(`Order with ID "${id}" not found`);
    }

    return order;
  }

  async findOneForUser(id: string, user: { id: string; role: UserRole }) {
    const order = await this.findOne(id);

    if (isOrderStaff(user.role)) return order;

    const isOwner = order.client?.user?.id === user.id;
    const isAssignedPartner = order.partner?.user?.id === user.id;
    const isAssignedTech = order.specialist?.user?.id === user.id;

    if (!isOwner && !isAssignedPartner && !isAssignedTech) {
      throw new ForbiddenException(
        'Access denied: You are not authorized to view or manage this order',
      );
    }

    return order;
  }

  async update(
    id: string,
    data: UpdateOrderDto,
    user: { id: string; role: UserRole },
  ) {
    if (data.specialistId !== undefined) assertCanManageSpecialists(user.role);
    data = { ...data, orderStatus: normalizeOrderStatus(data.orderStatus) };

    const order = await this.findOne(id);
    if (data.orderStatus)
      assertOrderMove(
        order.orderStatus,
        data.orderStatus,
        orderMoveContext(order),
      );
    await assertSpecialist(this.prisma, data.specialistId);

    const isPriceEdited =
      data.originalPrice !== undefined ||
      data.adminCommission !== undefined ||
      data.additionalPrice !== undefined;

    if (isPriceEdited && order.priceEditCount >= 2) {
      throw new BadRequestException(
        'Price can only be modified a maximum of 2 times!',
      );
    }

    const originalPrice = data.originalPrice ?? Number(order.originalPrice);
    const additionalPrice =
      data.additionalPrice ?? Number(order.additionalPrice);
    // A new price brings a new commission at the order's own percent; keeping the old amount would charge
    // the wrong share (and make expense approval work from it). An explicit adminCommission still wins.
    const isAmountChanged =
      data.originalPrice !== undefined || data.additionalPrice !== undefined;
    const adminCommission =
      data.adminCommission ??
      (isAmountChanged
        ? commissionFor(originalPrice + additionalPrice, order.commissionRate)
        : Number(order.adminCommission));
    const advancePaid = data.advancePaid ?? Number(order.advancePaid);

    const prices = calculateOrderPrices({
      originalPrice,
      adminCommission,
      additionalPrice,
      advancePaid,
    });

    const updated = await this.prisma.$transaction(async (tx) => {
      const updatedOrder = await tx.order.update({
        where: { id },
        data: {
          specialistId: data.specialistId,
          orderStatus: data.orderStatus,
          // Completed once already (an order back from revision): the warranty keeps counting from then.
          ...(order.completedAt ? {} : completionStamp(data.orderStatus)),
          ...acceptanceStamp(order.orderStatus, data.orderStatus),
          paymentStatus: data.paymentStatus,
          ...prices,
          priceEditCount: isPriceEdited ? { increment: 1 } : undefined,
        },
        include: ORDER_RELATIONS_INCLUDE,
      });

      await handleCommissionBalance(tx, order, data.orderStatus);

      return updatedOrder;
    });
    if (data.orderStatus && data.orderStatus !== order.orderStatus) {
      void this.notifier?.notifyOrder(id, {
        to: ORDER_EVERYONE,
        text: statusNotice(data.orderStatus),
        exceptUserId: user.id,
      });
    }
    if (isPriceEdited) {
      void this.notifier?.notifyOrder(id, {
        to: ORDER_EVERYONE,
        text: `Order price changed to ৳${prices.totalPrice ?? originalPrice + additionalPrice}`,
        exceptUserId: user.id,
      });
    }
    return updated;
  }

  /**
   * `cancel`: cancelling after the client paid the partner cash. In the same transaction the platform's commission
   * (the order's own percent) on (paid - parts costs) is taken from the partner's wallet, once, and the costs are
   * recorded as an approved claim: one approval settles the payment and the costs together.
   */
  async updateStatus(
    id: string,
    data: UpdateOrderStatusDto,
    cancel?: CancelSettlement,
  ) {
    data = { ...data, orderStatus: normalizeOrderStatus(data.orderStatus) };
    const order = await this.findOne(id);
    // Orders only move forward (order-transitions.ts): never back to Pending, nothing after Cancel or Complete.
    if (data.orderStatus)
      assertOrderMove(
        order.orderStatus,
        data.orderStatus,
        orderMoveContext(order),
      );

    /*
     * Complete means the money is settled (owner, 2026-12-13).
     *
     * Every proper way of finishing an order goes through OrderCompletionService, which settles the bill and
     * leaves nothing due. This method is the admin's status box, which only moves the status and takes the
     * partner's commission — it says so on the button — so it was the one way an order could end up filed
     * under Complete with the client still owing money. Neither the office nor the client could tell such
     * an order from a finished one.
     *
     * Settle it first: the client's Pay Now, or the partner's Work Complete with cash, which an admin
     * approves (approveCompletionRequest). Both finish the order by themselves and never reach this line.
     */
    if (
      data.orderStatus === OrderStatus.COMPLETED &&
      Number(order.dueAmount) > 0
    ) {
      throw new ConflictException(
        `৳${Number(order.dueAmount)} is still due on this order, so it cannot be completed. Take the payment first (the client's Pay Now), or approve the partner's "Work Complete" request — that completes the order on its own.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      // PERMANENT FIX: If order is being completed, close all associated pending revisions
      if (data.orderStatus === 'COMPLETED') {
        await tx.serviceRevision.updateMany({
          where: {
            orderId: id,
            revisionStatus: { in: ['REQUESTED', 'ACCEPTED'] },
          },
          data: {
            revisionStatus: 'COMPLETED',
          },
        });
      }

      const updatedOrder = await tx.order.update({
        where: { id },
        data: {
          orderStatus: data.orderStatus,
          // Completed once already (an order back from revision): the warranty keeps counting from then.
          ...(order.completedAt ? {} : completionStamp(data.orderStatus)),
          ...acceptanceStamp(order.orderStatus, data.orderStatus),
        },
        include: ORDER_RELATIONS_INCLUDE,
      });

      await handleCommissionBalance(tx, order, data.orderStatus);

      if (
        data.orderStatus === OrderStatus.CANCELLED &&
        cancel &&
        cancel.paidAmount > 0 &&
        order.partnerId
      ) {
        return this.settleCancelledPayment(
          tx,
          {
            id,
            partnerId: order.partnerId,
            commissionRate: order.commissionRate,
          },
          cancel,
        );
      }
      return updatedOrder;
    });
  }

  /**
   * A cancelled order the client paid cash for: the commission on what was paid leaves the partner's wallet (the
   * rest is theirs, already in hand), like a cash job that was completed. Recorded on the order (cancelPaidAmount,
   * and adminCommission becomes this commission), so it is settled only once and parts costs can be approved
   * against it later.
   */
  private async settleCancelledPayment(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      partnerId: string;
      commissionRate: Prisma.Decimal | number;
    },
    cancel: CancelSettlement,
  ) {
    const { paidAmount, costs } = cancel;
    const costsTotal = (costs?.items ?? []).reduce(
      (total, item) => total + Math.max(0, item.amount),
      0,
    );
    // E.g. ৳5000 paid, ৳1300 parts, 50%: the platform gets 50% of ৳3700 = ৳1850; the partner keeps ৳1300 + ৳1850.
    const commissionBefore = commissionFor(paidAmount, order.commissionRate);
    const commission = commissionFor(
      Math.max(0, paidAmount - costsTotal),
      order.commissionRate,
    );
    const settled = await tx.order.updateMany({
      where: {
        id: order.id,
        orderStatus: OrderStatus.CANCELLED,
        cancelSettledAt: null,
      },
      data: {
        cancelPaidAmount: paidAmount,
        cancelSettledAt: new Date(),
        adminCommission: commission,
      },
    });
    if (settled.count > 0) {
      if (commission > 0)
        await changeWalletBalance(tx, order.partnerId, -commission);
      if (costs && costsTotal > 0) {
        await tx.orderExpenseClaim.create({
          data: approvedClaimData({
            orderId: order.id,
            items: costs.items,
            submittedBy: costs.submittedBy,
            isFromSpecialist: costs.submittedBy.role === UserRole.SPECIALIST,
            approvedBy: costs.approvedBy,
            commissionBefore,
            commissionAfter: commission,
          }),
        });
      }
    }
    return tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: ORDER_RELATIONS_INCLUDE,
    });
  }

  /**
   * The hold / cancel form's answers: did the client pay (cash, to the partner), how much, and (cancel only) the
   * parts / costs. Null when the app did not ask (older apps): then nothing is settled, as before.
   */
  private closeAnswerOf(
    data: ChangeOrderStatusDto,
    isCancel: boolean,
  ): CloseAnswer | null {
    const expenses = isCancel
      ? (data.expenses ?? []).filter((item) => item.amount > 0)
      : [];
    if (data.clientPaid === undefined) {
      if (expenses.length > 0)
        throw new BadRequestException(
          'Say whether the client paid before adding costs',
        );
      return null;
    }
    const paidAmount = data.clientPaid ? Number(data.clientPaidAmount ?? 0) : 0;
    if (data.clientPaid && !(paidAmount > 0))
      throw new BadRequestException('Write how much the client paid');
    // Costs only lower the commission on money paid; with nothing paid there is nothing to take them from.
    if (expenses.length > 0 && paidAmount <= 0)
      throw new BadRequestException(
        'Costs can be added only when the client paid',
      );
    return { clientPaid: data.clientPaid, paidAmount, expenses };
  }

  async updateStatusForUser(
    id: string,
    data: UpdateOrderStatusDto,
    user: { id: string; role: UserRole },
  ) {
    data = { ...data, orderStatus: normalizeOrderStatus(data.orderStatus) };
    const order = await this.findOne(id);

    // A partner taking a new order. Several partners were offered it, so the first to accept wins:
    // the claim only succeeds while the order is still PENDING, and everyone else's offer is withdrawn.
    if (
      user.role === UserRole.PARTNER &&
      order.orderStatus === OrderStatus.PENDING &&
      (data.orderStatus === OrderStatus.IN_PROGRESS ||
        data.orderStatus === OrderStatus.ACCEPTED)
    ) {
      const partner = await this.prisma.partnerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!partner) throw new ForbiddenException('Partner profile not found');
      await assertPartner(this.prisma, partner.id);
      await this.dispatch.assertLiveOffer(id, partner.id);

      const claimedOrder = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.order.updateMany({
          where: { id, orderStatus: OrderStatus.PENDING },
          // A pending order is held only as staff's Hold order; taking it (an admin's offer) starts it.
          data: {
            partnerId: partner.id,
            orderStatus: data.orderStatus,
            ...acceptanceStamp(order.orderStatus, data.orderStatus),
            isOnHold: false,
            holdReason: null,
            heldAt: null,
            followUpAt: null,
          },
        });
        if (claimed.count === 0)
          throw new ConflictException(
            'Another partner has already accepted this order',
          );

        await this.dispatch.closeOffersAfterAcceptance(tx, id, partner.id);
        return tx.order.findUniqueOrThrow({
          where: { id },
          include: ORDER_RELATIONS_INCLUDE,
        });
      });
      void this.notifier?.notifyOrder(id, {
        to: ORDER_EVERYONE,
        text: 'The partner took the order',
        body: 'Work starts at the scheduled time.',
        exceptUserId: user.id,
      });
      return claimedOrder;
    }

    // The new partner accepting an admin's reassignment offer on a running order: the order moves to them.
    if (
      user.role === UserRole.PARTNER &&
      this.reassignment &&
      (data.orderStatus === OrderStatus.IN_PROGRESS ||
        data.orderStatus === OrderStatus.ACCEPTED)
    ) {
      const isRunning =
        order.orderStatus === OrderStatus.ACCEPTED ||
        order.orderStatus === OrderStatus.IN_PROGRESS;
      if (isRunning && order.partner?.user?.id !== user.id) {
        const partner = await this.prisma.partnerProfile.findUnique({
          where: { userId: user.id },
          select: { id: true },
        });
        if (partner && (await this.reassignment.hasLiveOffer(id, partner.id))) {
          await this.reassignment.acceptOffer(id, user);
          return this.findOne(id);
        }
      }
    }

    // Assert authorization before executing other status changes
    await this.findOneForUser(id, user);
    // A running order's partner / specialist cancel only through an admin-approved request (status box).
    const isWorker =
      user.role === UserRole.PARTNER || user.role === UserRole.SPECIALIST;
    const isRunning =
      order.orderStatus === OrderStatus.ACCEPTED ||
      order.orderStatus === OrderStatus.IN_PROGRESS;
    if (isWorker && isRunning && data.orderStatus === OrderStatus.CANCELLED) {
      throw new ForbiddenException(
        'Cancelling needs approval from an admin: ask for it from the order status box',
      );
    }
    const changed = await this.updateStatus(id, data);
    if (data.orderStatus && data.orderStatus !== order.orderStatus) {
      void this.notifier?.notifyOrder(id, {
        to: ORDER_EVERYONE,
        text: statusNotice(data.orderStatus),
        exceptUserId: user.id,
      });
    }
    return changed;
  }

  /**
   * Put a running order on hold, or resume it. Allowed for the order's specialist, its partner, and admins /
   * managers. Only the hold fields change: the status, payments and completion stay exactly as they were.
   */
  async setHold(
    id: string,
    data: SetOrderHoldDto,
    user: { id: string; role: UserRole },
  ) {
    const order = await this.findOne(id);

    const isHoldStaff = isHoldStaffRole(user.role);
    const isAssignedPartner = order.partner?.user?.id === user.id;
    const isAssignedTech = order.specialist?.user?.id === user.id;
    if (!isHoldStaff && !isAssignedPartner && !isAssignedTech) {
      throw new ForbiddenException(
        'Only the specialist, the partner or an admin can hold or resume this order',
      );
    }
    // The order's partner / specialist may resume, but a hold waits for an admin (changeStatus makes the request).
    if (data.onHold && !isHoldStaff) {
      throw new ForbiddenException(
        'A hold needs approval from an admin: ask for it from the order status box',
      );
    }

    // Staff's Hold order waits for a partner: only sending it to one starts it (never offered by itself).
    if (
      order.orderStatus === OrderStatus.PENDING &&
      order.isOnHold &&
      !data.onHold
    ) {
      throw new BadRequestException(
        'This order has no partner yet: send it to a partner to start it',
      );
    }
    // PENDING is still only offered to partners; finished orders have nothing left to pause.
    const isRunning =
      order.orderStatus === OrderStatus.ACCEPTED ||
      order.orderStatus === OrderStatus.IN_PROGRESS;
    if (!isRunning)
      throw new BadRequestException(
        'Only an accepted or in-progress order can be held or resumed',
      );

    if (data.onHold) {
      // Digital work with an agreed price is never paused: it is finished or cancelled (order-transitions.ts).
      const problem = holdProblem(order);
      if (problem) throw new BadRequestException(problem);
      const reason = data.reason?.trim() ?? '';
      if (reason.length < 3)
        throw new BadRequestException('Write why the order is on hold');
      return this.prisma.order.update({
        where: { id: order.id },
        data: { isOnHold: true, holdReason: reason, heldAt: new Date() },
        include: ORDER_RELATIONS_INCLUDE,
      });
    }

    // Resumed after the partner's follow-up time was over: that follow-up was missed.
    await recordMissIfDue(this.prisma, order);
    return this.prisma.order.update({
      where: { id: order.id },
      // The time on hold moves the arrival / work deadline, so a hold never makes the partner late.
      data: {
        isOnHold: false,
        holdReason: null,
        heldAt: null,
        followUpAt: null,
        followUpByWorker: false,
        ...(order.isOnHold ? shiftOnResume(order) : {}),
      },
      include: ORDER_RELATIONS_INCLUDE,
    });
  }

  /**
   * Moves a held running order's follow-up with the client (owner, 2026-12-08): its partner / specialist (then it
   * is theirs to keep) or hold staff (then it is the office's). A partner's follow-up already over is recorded as
   * missed first, so moving it late does not wipe the miss.
   */
  async setHoldFollowUp(
    id: string,
    followUp: { date: string; slot: string },
    user: { id: string; role: UserRole },
  ) {
    const order = await this.findOne(id);
    const isWorker =
      order.partner?.user?.id === user.id ||
      order.specialist?.user?.id === user.id;
    if (!isWorker && !isHoldStaffRole(user.role))
      throw new ForbiddenException(
        'Only the partner, specialist or staff of this order can set its follow-up',
      );
    const isRunning =
      order.orderStatus === OrderStatus.ACCEPTED ||
      order.orderStatus === OrderStatus.IN_PROGRESS;
    if (!isRunning || !order.isOnHold)
      throw new BadRequestException(
        'Only a running order on hold has a follow-up time',
      );
    const followUpAt = followUpStartOf(followUp);
    await recordMissIfDue(this.prisma, order);
    const moved = await this.prisma.order.update({
      where: { id: order.id },
      data: { followUpAt, followUpByWorker: isWorker },
      include: ORDER_RELATIONS_INCLUDE,
    });
    void this.notifier?.notifyOrder(order.id, {
      to: ORDER_EVERYONE,
      text: 'Follow-up time set',
      body: `Next contact: ${followUp.date} (${followUp.slot})`,
      exceptUserId: user.id,
    });
    return moved;
  }

  /**
   * The order's status box. Every change carries a reason and is written to OrderStatusLog.
   * - Admin: any status at any time (the screen warns first where money cannot be undone), and hold / resume.
   * - The order's partner or specialist: hold or cancel a running order only as a REQUEST that waits for an admin
   *   (nothing changes until approved); resume straight away. Completing goes through Work Complete (it takes the
   *   payment), not here.
   * - Managers: hold / resume, as before.
   * A status change goes through updateStatus, so revisions and the commission are handled exactly as before.
   */
  async changeStatus(
    id: string,
    data: ChangeOrderStatusDto,
    user: { id: string; role: UserRole; name?: string | null },
  ) {
    const reason = data.reason?.trim() ?? '';
    if (reason.length < 3)
      throw new BadRequestException('Write why the status is changing');
    if ((data.status === undefined) === (data.onHold === undefined)) {
      throw new BadRequestException(
        'Send either a new status or hold / resume',
      );
    }

    const order = await this.findOne(id);
    const isCancel =
      data.status !== undefined &&
      normalizeOrderStatus(data.status) === OrderStatus.CANCELLED;
    // Asked on a hold or a cancel only, and only once someone has the order (a pending one was never worked on).
    const isAssigned =
      order.partner?.user?.id === user.id ||
      order.specialist?.user?.id === user.id;
    // The client of this order: they may ask for a cancel, which staff approve (owner, 2026-12-10).
    const isOrdersClient =
      user.role === UserRole.CLIENT && order.client?.user?.id === user.id;
    // Money (what the client paid, the parts used) is the worker's and staff's to answer, never the client's.
    const answer =
      !isOrdersClient &&
      (isCancel || data.onHold === true) &&
      order.partnerId &&
      order.orderStatus !== OrderStatus.PENDING
        ? this.closeAnswerOf(data, isCancel)
        : null;
    if (answer && answer.expenses.length > 0)
      await this.expenses?.checkAtClose(
        order.id,
        answer.expenses,
        answer.paidAmount,
      );
    const isStatusStaff = isStatusStaffRole(user.role);
    const isHoldStaff = isHoldStaffRole(user.role);
    const isRunning =
      order.orderStatus === OrderStatus.ACCEPTED ||
      order.orderStatus === OrderStatus.IN_PROGRESS;
    // Hold of a running order: when to follow up with the client (owner, 2026-12-08). Checked before anything changes.
    const followUpAt =
      data.onHold === true && isRunning && data.followUp
        ? followUpStartOf(data.followUp)
        : undefined;

    if (data.status !== undefined) {
      const status = normalizeOrderStatus(data.status);
      if (status === order.orderStatus)
        throw new BadRequestException('The order already has this status');
      const moveContext = orderMoveContext(order);
      assertOrderMove(order.orderStatus, status, moveContext);
      if (moveContext.isInRevision && status === OrderStatus.COMPLETED) {
        throw new BadRequestException(
          'A revision is finished with Revision Done by the partner or specialist',
        );
      }
      if (isStatusStaff)
        return this.applyStatusChange(
          order,
          { status },
          user,
          reason,
          undefined,
          answer,
        );
      if (isAssigned && status === OrderStatus.CANCELLED && isRunning) {
        return this.requestStatusChange(
          order,
          { status: OrderStatus.CANCELLED },
          user,
          reason,
          answer,
        );
      }
      /*
       * The client asks to cancel their own order and staff decide (owner, 2026-12-10): from the moment it is
       * placed until it is finished, so a mistaken order can be stopped before a partner even takes it. Nothing
       * about money is taken from the client: the staff who approve settle any cash, as on a partner's request.
       */
      if (isOrdersClient && status === OrderStatus.CANCELLED) {
        if (!isRunning && order.orderStatus !== OrderStatus.PENDING) {
          throw new BadRequestException(
            'This order can no longer be cancelled',
          );
        }
        return this.requestStatusChange(
          order,
          { status: OrderStatus.CANCELLED },
          user,
          reason,
        );
      }
      throw new ForbiddenException(
        isAssigned
          ? 'You can hold, resume or cancel a running order; complete it with Work Complete'
          : isOrdersClient
            ? 'You can ask to cancel this order; staff decide the rest'
            : 'Only an admin can change the status of this order',
      );
    }

    // Hold: staff straight away; the order's partner / specialist ask an admin. Resume: straight away for both.
    if (data.onHold && !isHoldStaff && isAssigned) {
      if (!isRunning)
        throw new BadRequestException(
          'Only an accepted or in-progress order can be held or resumed',
        );
      // Nothing to ask for on digital work that is already priced: it cannot be held at all.
      const holdRefused = holdProblem(order);
      if (holdRefused) throw new BadRequestException(holdRefused);
      return this.requestStatusChange(
        order,
        { onHold: true },
        user,
        reason,
        answer,
        followUpAt,
      );
    }
    return this.applyStatusChange(
      order,
      { onHold: data.onHold! },
      user,
      reason,
      undefined,
      answer,
      followUpAt ? { at: followUpAt, byWorker: false } : undefined,
    );
  }

  /** Make the change now and log it. setHold checks who may hold; updateStatus moves the status as before. */
  private async applyStatusChange(
    order: Awaited<ReturnType<OrdersService['findOne']>>,
    change: { status: OrderStatus } | { onHold: boolean },
    user: { id: string; role: UserRole; name?: string | null },
    reason: string,
    approval?: { actor: { id: string; role: UserRole; name?: string | null } },
    answer: CloseAnswer | null = null,
    /** A hold's follow-up; byWorker: it is the partner's / specialist's to keep (a miss counts against them). */
    followUp?: { at: Date; byWorker: boolean },
  ) {
    const before = {
      status: order.orderStatus,
      isOnHold: Boolean(order.isOnHold),
    };
    // An approved request is carried out with the admin's rights, and logged as the requester's change.
    const actor = approval?.actor ?? user;
    let after: { status: OrderStatus; isOnHold: boolean };
    let result: unknown;

    if ('onHold' in change) {
      result = await this.setHold(
        order.id,
        { onHold: change.onHold, reason },
        actor,
      );
      if (change.onHold && followUp) {
        result = await this.prisma.order.update({
          where: { id: order.id },
          data: {
            followUpAt: followUp.at,
            followUpByWorker: followUp.byWorker,
          },
          include: ORDER_RELATIONS_INCLUDE,
        });
      }
      after = { status: order.orderStatus, isOnHold: change.onHold };
    } else {
      // Cancelled after the client paid cash: the payment and the parts costs are settled with the cancel (same
      // transaction), approved by whoever approves the cancel (the admin, or the admin who cancels directly).
      const cancelPaid =
        change.status === OrderStatus.CANCELLED ? (answer?.paidAmount ?? 0) : 0;
      if (cancelPaid > 0) {
        const items = answer?.expenses ?? [];
        await this.updateStatus(
          order.id,
          { orderStatus: change.status },
          {
            paidAmount: cancelPaid,
            costs:
              items.length > 0
                ? { items, submittedBy: user, approvedBy: actor }
                : undefined,
          },
        );
      } else {
        await this.updateStatus(order.id, { orderStatus: change.status });
      }
      // A hold only means something while the order runs.
      const stillRunning =
        change.status === OrderStatus.ACCEPTED ||
        change.status === OrderStatus.IN_PROGRESS;
      const keepsHold = before.isOnHold && stillRunning;
      result = await this.prisma.order.update({
        where: { id: order.id },
        data: keepsHold
          ? {}
          : {
              isOnHold: false,
              holdReason: null,
              heldAt: null,
              followUpAt: null,
            },
        include: ORDER_RELATIONS_INCLUDE,
      });
      after = { status: change.status, isOnHold: keepsHold };
    }

    await this.prisma.orderStatusLog.create({
      data: {
        orderId: order.id,
        changedById: user.id,
        changedByRole: user.role,
        changedByName: user.name ?? null,
        fromStatus: before.status,
        toStatus: after.status,
        wasOnHold: before.isOnHold,
        isOnHold: after.isOnHold,
        reason,
        approvedByName: approval ? (approval.actor.name ?? 'Admin') : null,
        clientPaid: answer?.clientPaid ?? null,
        clientPaidAmount: answer ? answer.paidAmount : null,
      },
    });
    // Everyone on the order hears it once: the admin who did it, and (on an approved request) the person who asked,
    // are left out — they are told by the request's own answer.
    const notice =
      'onHold' in change
        ? change.onHold
          ? 'Order put on hold'
          : 'Order resumed'
        : statusNotice(change.status);
    void this.notifier?.notifyOrder(order.id, {
      to: ORDER_EVERYONE,
      text: notice,
      body: reason.split('\n')[0]?.slice(0, 200) || null,
      // The person who asked is told by their request's own answer (alerts.statusRequestDecided).
      exceptUserId: approval ? user.id : actor.id,
      skipUserIds: approval ? [actor.id] : [],
    });
    return result;
  }

  /** A partner's / specialist's hold or cancel: saved for an admin, one waiting request per order. */
  private async requestStatusChange(
    order: Awaited<ReturnType<OrdersService['findOne']>>,
    change: { status: OrderStatus } | { onHold: true },
    user: { id: string; role: UserRole; name?: string | null },
    reason: string,
    answer: CloseAnswer | null = null,
    followUpAt?: Date,
  ) {
    const waiting = await this.prisma.orderStatusRequest.findFirst({
      where: { orderId: order.id, state: 'PENDING' },
      select: { id: true },
    });
    if (waiting)
      throw new ConflictException(
        'An earlier request on this order is still waiting for an admin',
      );

    const created = await this.prisma.orderStatusRequest.create({
      data: {
        orderId: order.id,
        requestedById: user.id,
        requestedByRole: user.role,
        requestedByName: user.name ?? null,
        toStatus: 'status' in change ? change.status : null,
        onHold: 'onHold' in change,
        reason,
        followUpAt: followUpAt ?? null,
        clientPaid: answer?.clientPaid ?? null,
        clientPaidAmount: answer ? answer.paidAmount : null,
        expenseItems:
          answer && answer.expenses.length > 0
            ? (answer.expenses.map(({ label, amount }) => ({
                label,
                amount,
              })) as Prisma.InputJsonValue)
            : undefined,
      },
    });
    // Admins hear of it at once (popup + red count); best effort, never blocks the request.
    if (created?.id) void this.alerts?.statusRequestCreated(created.id);
    void this.notifier?.notifyOrder(order.id, {
      to:
        user.role === UserRole.CLIENT
          ? ['COUNSELOR', 'PARTNER', 'SPECIALIST']
          : ['COUNSELOR'],
      text:
        'onHold' in change
          ? 'Hold request sent'
          : user.role === UserRole.CLIENT
            ? 'The client asked to cancel the order'
            : 'Cancel request sent',
      body: `Reason: ${reason.slice(0, 200)}`,
      exceptUserId: user.id,
    });
    return this.findOne(order.id);
  }

  /** Admin (or the hour's auto-approval): approve a waiting request; then whoever asked is told, and admins' counts refresh. */
  async approveStatusRequest(
    requestId: string,
    admin: { id: string; role: UserRole; name?: string | null },
    edits: ApproveStatusRequestDto = {},
  ) {
    const result = await this.approveWaitingRequest(requestId, admin, edits);
    void this.alerts?.statusRequestDecided(requestId);
    return result;
  }

  /** Carry out a waiting hold / cancel / Work Complete request. The order must still be running. */
  private async approveWaitingRequest(
    requestId: string,
    admin: { id: string; role: UserRole; name?: string | null },
    edits: ApproveStatusRequestDto,
  ) {
    if (!isStatusStaffRole(admin.role))
      throw new ForbiddenException('Only an admin can approve this request');
    const request = await this.prisma.orderStatusRequest.findUnique({
      where: { id: requestId },
    });
    if (!request) throw new NotFoundException('Request not found');
    if (request.toStatus === OrderStatus.COMPLETED)
      return this.approveCompletionRequest(request, admin, edits);
    // What the requester wrote (null on requests from before it was asked: nothing is settled then).
    const sentExpenses = Array.isArray(request.expenseItems)
      ? (request.expenseItems as unknown as ExpenseItemDto[])
      : [];
    const sent: CloseAnswer | null =
      request.clientPaid === null
        ? null
        : {
            clientPaid: request.clientPaid,
            paidAmount: Number(request.clientPaidAmount ?? 0),
            expenses: sentExpenses,
          };
    // The admin may correct it before approving (checked before the request is claimed, so a bad edit changes nothing).
    const answer =
      edits.clientPaid === undefined
        ? sent
        : this.closeAnswerOf(
            { ...edits, reason: request.reason },
            !request.onHold,
          );
    const adminLine = [this.answerChanges(sent, answer), edits.note?.trim()]
      .filter(Boolean)
      .join(' · ');
    const reason = adminLine
      ? `${request.reason}\nAdmin: ${adminLine}`.slice(0, 500)
      : request.reason;

    // Claimed first: two admins (or two taps) approve it only once.
    const claimed = await this.prisma.orderStatusRequest.updateMany({
      where: { id: requestId, state: 'PENDING' },
      data: {
        state: 'APPROVED',
        decidedById: admin.id || null,
        decidedByName: admin.name ?? null,
        decidedAt: new Date(),
        decisionNote: adminLine ? adminLine.slice(0, 500) : null,
      },
    });
    if (claimed.count === 0)
      throw new ConflictException('This request was already answered');

    try {
      const order = await this.findOne(request.orderId);
      const isRunning =
        order.orderStatus === OrderStatus.ACCEPTED ||
        order.orderStatus === OrderStatus.IN_PROGRESS;
      // A client's cancel can come in before anyone has taken the order, so a waiting one is approved then too.
      const isPendingCancel =
        order.orderStatus === OrderStatus.PENDING &&
        request.toStatus === OrderStatus.CANCELLED;
      if (!isRunning && !isPendingCancel)
        throw new BadRequestException(
          'The order is no longer running; reject this request instead',
        );
      const requester = {
        id: request.requestedById,
        role: request.requestedByRole,
        name: request.requestedByName,
      };
      const change = request.toStatus
        ? { status: request.toStatus }
        : { onHold: true };
      if (answer && answer.expenses.length > 0)
        await this.expenses?.checkAtClose(
          order.id,
          answer.expenses,
          answer.paidAmount,
        );
      // A hold's follow-up goes on the order; the requester's to keep while its time is still ahead.
      const followUp =
        request.onHold && request.followUpAt
          ? {
              at: request.followUpAt,
              byWorker:
                followUpDeadline(request.followUpAt) > new Date() &&
                WORKER_ROLES.includes(request.requestedByRole),
            }
          : undefined;
      return await this.applyStatusChange(
        order,
        change,
        requester,
        reason,
        { actor: admin },
        answer,
        followUp,
      );
    } catch (error) {
      // Nothing was changed: the request waits again.
      await this.prisma.orderStatusRequest.update({
        where: { id: requestId },
        data: {
          state: 'PENDING',
          decidedById: null,
          decidedByName: null,
          decidedAt: null,
          decisionNote: null,
        },
      });
      throw error;
    }
  }

  /**
   * A cash Work Complete: the admin (or the hour's auto-approval) approves the bill, tip and costs, corrected or as
   * sent. The order is settled in one step (OrderCompletionService.settleApprovedCompletion): commission once, as
   * the partner's due. "Wrong info" sends the requester a warning in Support and counts it.
   */
  private async approveCompletionRequest(
    request: OrderStatusRequest,
    admin: { id: string; role: UserRole; name?: string | null },
    edits: ApproveStatusRequestDto,
  ) {
    if (!this.completion)
      throw new ConflictException('Work Complete cannot be approved right now');
    const sentExpenses = Array.isArray(request.expenseItems)
      ? (request.expenseItems as unknown as ExpenseItemDto[])
      : [];
    const sent: CompletionFigures = {
      bill: Number(request.billAmount ?? 0),
      tip: Number(request.tipAmount ?? 0),
      expenses: sentExpenses,
    };
    const final: CompletionFigures = {
      bill: edits.billAmount ?? sent.bill,
      tip: edits.tipAmount ?? sent.tip,
      expenses: (edits.expenses ?? sent.expenses)
        .filter((item) => Number(item.amount) > 0)
        .map(({ label, amount }) => ({ label, amount: Number(amount) })),
    };
    const isFlagged = edits.flagWrongInfo === true;
    const adminLine = [
      this.completionChanges(sent, final),
      isFlagged ? 'Wrong information: a warning was sent' : '',
      edits.note?.trim(),
    ]
      .filter(Boolean)
      .join(' · ');
    const reason = adminLine
      ? `${request.reason}\nAdmin: ${adminLine}`.slice(0, 500)
      : request.reason;

    // Claimed first: two admins (or two taps, or the auto-approval) approve it only once.
    const claimed = await this.prisma.orderStatusRequest.updateMany({
      where: { id: request.id, state: 'PENDING' },
      data: {
        state: 'APPROVED',
        decidedById: admin.id || null,
        decidedByName: admin.name ?? null,
        decidedAt: new Date(),
        decisionNote: adminLine ? adminLine.slice(0, 500) : null,
        flaggedWrongInfo: isFlagged,
      },
    });
    if (claimed.count === 0)
      throw new ConflictException('This request was already answered');

    const requester = {
      id: request.requestedById,
      role: request.requestedByRole,
    };
    let advancePaid = 0;
    try {
      const order = await this.findOne(request.orderId);
      advancePaid = Number(order.advancePaid ?? 0);
      await this.completion.settleApprovedCompletion(
        request.orderId,
        final,
        requester,
        admin,
      );
    } catch (error) {
      // Nothing was settled: the request waits again.
      await this.prisma.orderStatusRequest.update({
        where: { id: request.id },
        data: {
          state: 'PENDING',
          decidedById: null,
          decidedByName: null,
          decidedAt: null,
          decisionNote: null,
          flaggedWrongInfo: false,
        },
      });
      throw error;
    }

    await this.prisma.orderStatusLog.create({
      data: {
        orderId: request.orderId,
        changedById: request.requestedById,
        changedByRole: request.requestedByRole,
        changedByName: request.requestedByName,
        fromStatus: OrderStatus.IN_PROGRESS,
        toStatus: OrderStatus.COMPLETED,
        wasOnHold: false,
        isOnHold: false,
        reason,
        approvedByName: admin.name ?? 'Admin',
        clientPaid: true,
        clientPaidAmount: Math.max(0, final.bill - advancePaid),
      },
    });
    if (isFlagged)
      await this.warnWrongInfo(request.requestedById, request.orderId, admin);
    return this.findOne(request.orderId);
  }

  /** What the admin changed in a Work Complete, for the status history. Empty when nothing. */
  private completionChanges(sent: CompletionFigures, final: CompletionFigures) {
    const costsTotal = (figures: CompletionFigures) =>
      figures.expenses.reduce((sum, item) => sum + Number(item.amount), 0);
    const costsText = (figures: CompletionFigures) =>
      figures.expenses
        .map((item) => `${item.label} ৳${Number(item.amount)}`)
        .join(', ');
    const changes: string[] = [];
    if (sent.bill !== final.bill)
      changes.push(`Bill ৳${sent.bill} → ৳${final.bill}`);
    if (sent.tip !== final.tip)
      changes.push(`Tip ৳${sent.tip} → ৳${final.tip}`);
    if (costsText(sent) !== costsText(final))
      changes.push(`Costs ৳${costsTotal(sent)} → ৳${costsTotal(final)}`);
    return changes.length > 0 ? `Changed: ${changes.join(', ')}` : '';
  }

  /**
   * The admin flagged wrong figures: one more on the person's count, and a plain warning in their Support chat.
   * Best effort: the completion is already settled, so a failure here is only logged.
   */
  private async warnWrongInfo(
    userId: string,
    orderId: string,
    admin: { id: string },
  ) {
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: { referenceCode: true },
      });
      const text =
        `Warning: the information you gave (bill, tip or costs) on the Work Complete of order ${order?.referenceCode ?? ''} was not correct. ` +
        'An admin spoke to the client and fixed the amounts. Always give correct information; repeated wrong information will be acted on.';
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { wrongInfoWarnings: { increment: 1 } },
        });
        const senderId =
          admin.id ||
          (
            await tx.user.findFirst({
              where: { role: UserRole.ADMIN },
              orderBy: { createdAt: 'asc' },
              select: { id: true },
            })
          )?.id;
        if (!senderId) return;
        const thread = await tx.supportThread.upsert({
          where: { memberId: userId },
          update: { updatedAt: new Date() },
          create: { memberId: userId },
          select: { id: true },
        });
        await tx.supportMessage.create({
          data: { threadId: thread.id, senderId, text },
        });
      });
    } catch (error) {
      this.logger.error(
        'Wrong-info warning was not sent',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** What the admin corrected, for the status history: "Payment ৳2000 → ৳3000 · Costs ৳200 → ৳500". Empty when nothing. */
  private answerChanges(sent: CloseAnswer | null, final: CloseAnswer | null) {
    if (!final) return '';
    const paid = (answer: CloseAnswer | null) =>
      answer === null
        ? 'Not said'
        : answer.clientPaid
          ? `৳${answer.paidAmount}`
          : 'Did not pay';
    const costs = (answer: CloseAnswer | null) =>
      (answer?.expenses ?? []).reduce(
        (sum, item) => sum + Number(item.amount),
        0,
      );
    const costsText = (answer: CloseAnswer | null) =>
      (answer?.expenses ?? [])
        .map((item) => `${item.label} ৳${Number(item.amount)}`)
        .join(', ') || 'None';
    const changes: string[] = [];
    if (paid(sent) !== paid(final))
      changes.push(`Payment ${paid(sent)} → ${paid(final)}`);
    if (costsText(sent) !== costsText(final))
      changes.push(`Costs ৳${costs(sent)} → ৳${costs(final)}`);
    return changes.length > 0 ? `Changed: ${changes.join(', ')}` : '';
  }

  /**
   * Auto-approval: a partner's / specialist's hold or cancel request that waited an hour, on an order whose partner
   * has auto-approval turned on by an admin, is approved as an admin would (payment and costs settled the same way).
   * One failing request (e.g. the order stopped running) is left waiting for an admin and does not stop the others.
   * A client's own cancel request is never auto-approved (owner, 2026-12-10): staff always decide that one.
   */
  async autoApproveDueRequests(now = new Date()) {
    const due = await this.prisma.orderStatusRequest.findMany({
      where: {
        state: 'PENDING',
        requestedByRole: { not: UserRole.CLIENT },
        createdAt: { lte: new Date(now.getTime() - AUTO_APPROVE_AFTER_MS) },
        order: { partner: { autoApproveRequests: true } },
      },
      select: { id: true },
      take: 50,
    });
    let approved = 0;
    for (const request of due) {
      try {
        await this.approveStatusRequest(request.id, AUTO_APPROVER);
        approved += 1;
      } catch {
        // Left PENDING (approveStatusRequest puts it back): an admin answers it.
      }
    }
    return approved;
  }

  /** Admin: turn down a waiting request, saying why. The order stays as it is. */
  async rejectStatusRequest(
    requestId: string,
    note: string | undefined,
    admin: { id: string; role: UserRole; name?: string | null },
  ) {
    if (!isStatusStaffRole(admin.role))
      throw new ForbiddenException('Only an admin can reject this request');
    const decisionNote = note?.trim() ?? '';
    if (decisionNote.length < 3)
      throw new BadRequestException('Write why the request is rejected');

    const rejected = await this.prisma.orderStatusRequest.updateMany({
      where: { id: requestId, state: 'PENDING' },
      data: {
        state: 'REJECTED',
        decidedById: admin.id,
        decidedByName: admin.name ?? null,
        decidedAt: new Date(),
        decisionNote,
      },
    });
    if (rejected.count === 0)
      throw new ConflictException(
        'This request was already answered, or does not exist',
      );
    void this.alerts?.statusRequestDecided(requestId);
    const request = await this.prisma.orderStatusRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { orderId: true },
    });
    return this.findOne(request.orderId);
  }

  /** The status box history of one order, newest first; anyone who may open the order may read it. */
  async getStatusLog(id: string, user: { id: string; role: UserRole }) {
    const order = await this.findOneForUser(id, user);
    const entries = await this.prisma.orderStatusLog.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        changedById: true,
        changedByRole: true,
        changedByName: true,
        fromStatus: true,
        toStatus: true,
        wasOnHold: true,
        isOnHold: true,
        reason: true,
        approvedByName: true,
        clientPaid: true,
        clientPaidAmount: true,
        createdAt: true,
      },
    });
    // isMine: the viewer made this change, so the chat shows it on their side like a sent message (no ids go out).
    return entries.map(({ changedById, ...entry }) => ({
      ...entry,
      isMine: changedById === user.id,
    }));
  }

  /** Hold / cancel requests of one order, newest first: for its partner / specialist and staff, not the client. */
  async getStatusRequests(id: string, user: { id: string; role: UserRole }) {
    const order = await this.findOneForUser(id, user);
    if (user.role === UserRole.CLIENT)
      throw new ForbiddenException('Not available to clients');
    const requests = await this.prisma.orderStatusRequest.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        requestedById: true,
        requestedByRole: true,
        requestedByName: true,
        toStatus: true,
        onHold: true,
        reason: true,
        clientPaid: true,
        clientPaidAmount: true,
        expenseItems: true,
        billAmount: true,
        tipAmount: true,
        flaggedWrongInfo: true,
        state: true,
        followUpAt: true,
        decidedById: true,
        decidedByName: true,
        decisionNote: true,
        decidedAt: true,
        createdAt: true,
      },
    });
    // Staff see how often each requester was warned for wrong figures, to act on repeat offenders.
    const isStaff = isStatusStaffRole(user.role);
    const warnings = isStaff
      ? await this.prisma.user.findMany({
          where: {
            id: {
              in: [
                ...new Set(requests.map((request) => request.requestedById)),
              ],
            },
          },
          select: { id: true, wrongInfoWarnings: true },
        })
      : [];
    const warningsOf = new Map(
      warnings.map((person) => [person.id, person.wrongInfoWarnings]),
    );
    // isDecidedByMe: the viewer is the admin who decided it (a turned-down request shows on their side of the chat).
    return requests.map(({ requestedById, decidedById, ...request }) => ({
      ...request,
      isDecidedByMe: decidedById === user.id,
      ...(isStaff
        ? { requesterWarnings: warningsOf.get(requestedById) ?? 0 }
        : {}),
    }));
  }

  async remove(id: string) {
    await this.findOne(id);

    await this.prisma.order.delete({
      where: { id },
    });

    return { message: 'Order deleted successfully' };
  }

  async acceptPrice(id: string) {
    const order = await this.findOne(id);
    assertOrderMove(
      order.orderStatus,
      OrderStatus.IN_PROGRESS,
      orderMoveContext(order),
    );
    await assertPartner(this.prisma, order.partnerId);

    const accepted = await this.prisma.order.update({
      where: { id },
      data: {
        orderStatus: 'IN_PROGRESS',
      },
      include: ORDER_RELATIONS_INCLUDE,
    });
    void this.notifier?.notifyOrder(id, {
      to: ORDER_EVERYONE,
      text: 'The client accepted the price, work starts',
      body: `Total ৳${Number(accepted.totalPrice)}`,
    });
    return accepted;
  }

  async rejectPrice(id: string) {
    const order = await this.findOne(id);

    const originalPrice = Number(order.originalPrice);
    // The extra price is dropped, so is its commission: back to the order's percent of the original price.
    const adminCommission = commissionFor(originalPrice, order.commissionRate);
    const advancePaid = Number(order.advancePaid);

    const prices = calculateOrderPrices({
      originalPrice,
      adminCommission,
      additionalPrice: 0,
      advancePaid,
    });

    return this.prisma.order.update({
      where: { id },
      data: {
        ...prices,
      },
      include: ORDER_RELATIONS_INCLUDE,
    });
  }
}
