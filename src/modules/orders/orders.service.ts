import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { UserRole, OrderStatus, OrderCreator, Prisma, ServiceKind } from '@prisma/client';
import type { OrderStatusRequest } from '@prisma/client';
import { changeWalletBalance } from '../provider-wallet/wallet-ledger';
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
  assertCanManageTechnicians,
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
  [OrderStatus.PENDING]: 'অর্ডারটি আবার অপেক্ষায় আছে',
  [OrderStatus.ACCEPTED]: 'অর্ডারটি গ্রহণ করা হয়েছে',
  [OrderStatus.IN_PROGRESS]: 'কাজ শুরু হয়েছে',
  [OrderStatus.COMPLETED]: 'অর্ডার সম্পন্ন হয়েছে',
  [OrderStatus.CANCELLED]: 'অর্ডার বাতিল হয়েছে',
};
const statusNotice = (status: OrderStatus) =>
  STATUS_NOTICE[status] ?? 'অর্ডারের স্ট্যাটাস বদলেছে';

/** The order's own workers: a follow-up they set is theirs to keep. */
const WORKER_ROLES: UserRole[] = [UserRole.PROVIDER, UserRole.TECHNICIAN];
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
  providerCommissionPercent,
  assertProvider,
  assertCustomer,
  assertService,
  assertTechnician,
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
  customerPaid: boolean;
  paidAmount: number;
  expenses: ExpenseItemDto[];
};

/**
 * Who created an order, recorded on it as a tag. `ownProviderId`: a provider creating an order for their own
 * customer; it is given to that provider directly and charged by the admin's provider-order rule.
 */
export interface OrderOrigin {
  createdByRole: OrderCreator;
  createdById: string;
  ownProviderId?: string;
  /** A technician creating an order for their provider (ownProviderId): they are its technician from the start. */
  technicianId?: string;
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
  ) {}

  /**
   * `serviceLocation` is where the work will be done (the customer's choice on the order, not their
   * profile address). It decides which providers hear about the order.
   */
  /**
   * `options.serviceIds`: every sub-service of a cart order (providers must offer all of them).
   * `options.isPricePending`: a customer's custom order, priced later by the provider's accepted quote.
   */
  async create(
    data: CreateCustomOrderDto,
    user?: { id: string; role: UserRole },
    serviceLocation?: ServiceLocation,
    options: {
      serviceIds?: string[];
      isPricePending?: boolean;
      origin?: OrderOrigin;
      unassigned?: {
        status: 'HOLD' | 'CANCELLED';
        reason: string;
        followUpAt?: Date;
      };
    } = {},
  ) {
    // A customer (or anyone else) can't choose the technician; only an admin assigns one.
    if (data.technicianId !== undefined) assertCanManageTechnicians(user?.role);

    // An admin's custom order hangs off the hidden (inactive) custom service on purpose.
    if (!(await isCustomServiceId(this.prisma, data.serviceId)))
      await assertService(this.prisma, data.serviceId);

    // 1. Resolve Customer ID from input or authenticated session
    let customerId = data.customerId;
    if (!customerId && user) {
      const customer = await this.prisma.customerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!customer) {
        const createdCustomer = await this.prisma.customerProfile.create({
          data: { userId: user.id },
          select: { id: true },
        });
        customerId = createdCustomer.id;
      } else {
        customerId = customer.id;
      }
    }

    if (!customerId) {
      throw new BadRequestException(
        'Customer profile is required to place an order',
      );
    }
    await assertCustomer(this.prisma, customerId);
    const customerAccount = await this.prisma.customerProfile.findUnique({
      where: { id: customerId },
      select: { user: { select: { isRestricted: true } } },
    });
    if (customerAccount?.user.isRestricted) {
      throw new ForbiddenException(
        'This account is restricted from placing new orders. Please contact support.',
      );
    }

    // The main service decides which chat the order is a tab of, and which of the two kinds the order is
    // (docs/digital-service.md): the kind is read once here, copied onto the order below, and never read from the
    // category again. It also decides who may be asked: a digital order goes to digital providers only.
    const serviceRow = await this.prisma.service.findUnique({
      where: { id: data.serviceId },
      select: { categoryId: true, category: { select: { kind: true } } },
    });
    // Missing category (a custom service): HOME, as every order was before the two kinds existed.
    const serviceKind = serviceRow?.category?.kind ?? ServiceKind.HOME;

    // 2. Matching. Without a named provider the order is offered to a group of eligible providers at once
    // (see OrderDispatchService); the first to accept gets it. A provider with no matching skill is never asked.
    // A provider's own order goes to them alone: it is never offered to other providers.
    const ownProviderId = options.origin?.ownProviderId;
    let providerId = ownProviderId ?? data.providerId;
    let isOfferedToGroup = false;
    // Staff's Unassigned order (owner, 2026-12-08): kept on hold, or as cancelled, with nobody asked. The row still
    // needs a provider, so a stand-in fills it (an eligible one if any, else any provider, even where nobody serves the
    // area yet); providers see a pending order only while they hold a live offer (a cancelled one only if they had
    // taken it), so the stand-in never sees it. Staff send a held one on later.
    const unassigned =
      options.unassigned && !ownProviderId && !data.providerId
        ? options.unassigned
        : null;
    const isHeldForStaff = Boolean(unassigned);
    // Placed where no provider serves the area (owner, 2026-12-08): kept as a Hold order with a stand-in provider,
    // offered to nobody, its chat closed, in staff's Unserved list until staff assign a provider.
    let isUnserved = false;
    if (!providerId && isHeldForStaff) {
      const customerRow = await this.prisma.customerProfile.findUnique({
        where: { id: customerId },
        select: { userId: true },
      });
      const eligibleIds = await this.dispatch.findEligibleProviderIds({
        serviceId: data.serviceId,
        serviceIds: options.serviceIds,
        customerUserId: customerRow?.userId,
        location: serviceLocation,
        serviceKind,
      });
      const standIn =
        eligibleIds[0] ??
        (
          await this.prisma.providerProfile.findFirst({
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          })
        )?.id;
      if (!standIn)
        throw new BadRequestException(
          'There is no provider account yet, so the order cannot be kept',
        );
      providerId = standIn;
    } else if (!providerId) {
      const customerRow = await this.prisma.customerProfile.findUnique({
        where: { id: customerId },
        select: { userId: true },
      });
      const offerIds = await this.dispatch.findEligibleProviderIds({
        serviceId: data.serviceId,
        serviceIds: options.serviceIds,
        customerUserId: customerRow?.userId,
        location: serviceLocation,
        serviceKind,
      });
      // A Permanent provider (company employee) covering the upazila counts too: offers never reach them, the first
      // dispatch below gives them the order straight away (owner, 2026-12-09).
      const employeeId =
        offerIds.length > 0
          ? null
          : await this.dispatch.pickCompanyEmployee({
              serviceId: data.serviceId,
              serviceIds: options.serviceIds,
              customerUserId: customerRow?.userId,
              location: serviceLocation,
            });
      const eligibleIds = employeeId ? [employeeId] : offerIds;
      if (eligibleIds.length === 0) {
        if (!serviceLocation)
          throw new BadRequestException(
            'No service provider offers this service right now. Please try again shortly.',
          );
        // In an area nobody serves yet: a Hold order for staff. Only when there is no provider account at all is it
        // refused (the placement service then keeps the request for staff, as before).
        const standIn = (
          await this.prisma.providerProfile.findFirst({
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          })
        )?.id;
        if (!standIn) throw new AreaNotCoveredException();
        providerId = standIn;
        isUnserved = true;
      } else {
        // The order row needs a provider; this one only stands in until someone accepts and replaces it.
        providerId = eligibleIds[0];
        isOfferedToGroup = true;
      }
    }

    // A provider named directly must be able to take work now. An order offered to a group only has a stand-in
    // here (it may owe a due: a negative wallet still gets offers), and the wallet is checked when someone accepts.
    if (!isOfferedToGroup && !isHeldForStaff && !isUnserved)
      await assertProvider(this.prisma, providerId);
    // A technician's own order (for their provider) is theirs to work on; only that origin sets it, never the request.
    const technicianId = data.technicianId ?? options.origin?.technicianId;
    await assertTechnician(this.prisma, technicianId);

    // A customer may run several orders of the same service at once; each order has its own
    // chat tab, assignee and lifecycle, so nothing here limits how many are active.

    // The provider's own commission percent. For an order offered to a group this is the stand-in's; it is
    // worked out again for whoever accepts (OrderDispatchService.closeOffersAfterAcceptance).
    // A provider's own order (Provider created) has its own charge: the percent an admin set for this provider, or
    // the admin's one rule for every provider (0 while it is off).
    const commissionPercent = ownProviderId
      ? await ownOrderChargePercentFor(this.prisma, ownProviderId)
      : await providerCommissionPercent(this.prisma, providerId);
    const prices = {
      ...calculateOrderPrices({ ...data, commissionPercent }),
      commissionRate: commissionPercent,
    };
    const createdOrder = await createWithUniqueReference((referenceCode) =>
      this.prisma.order.create({
        data: {
          referenceCode,
          providerId,
          customerId,
          technicianId,
          serviceId: data.serviceId,
          categoryId: serviceRow?.categoryId ?? null,
          serviceKind,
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
                  'এই এলাকায় এখনো প্রোভাইডার নেই। সাপোর্টে কথা বলুন: প্রোভাইডার ঠিক হলে কাজ শুরু হবে',
                heldAt: new Date(),
                unservedAt: new Date(),
              }
            : {}),
          createdByRole:
            options.origin?.createdByRole ??
            (user && isOrderStaff(user.role)
              ? OrderCreator.ADMIN
              : OrderCreator.CUSTOMER),
          createdById: options.origin?.createdById ?? user?.id ?? null,
          // The provider made it, so it is theirs and taken from the start: nothing to accept. IN_PROGRESS, as a
          // provider's Accept sets it: extra charges, quotes and Work Complete all need it, and nothing moves an
          // order on from ACCEPTED.
          ...(ownProviderId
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
      text: 'নতুন অর্ডার তৈরি হয়েছে',
      body: isUnserved
        ? 'এই এলাকায় এখনো প্রোভাইডার নেই: সাপোর্ট দেখছে।'
        : unassigned?.status === 'HOLD'
          ? 'অর্ডারটি হোল্ডে আছে: প্রোভাইডার ঠিক হলে কাজ শুরু হবে।'
          : createdOrder.orderStatus === OrderStatus.PENDING
            ? 'প্রোভাইডার গ্রহণ করলে কাজ শুরু হবে।'
            : null,
      exceptUserId: options.origin?.createdById ?? user?.id ?? null,
    });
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
   * header added nothing but a hole: anyone could send PROVIDER and have a provider profile made for them.
   */
  async findAllForUser(user: { id: string; role: UserRole }, page?: PageQueryDto) {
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

  private async listForUser(user: { id: string; role: UserRole }, page?: PageQueryDto) {
    // Nothing sent and ORDER_LIST_MAX unset => `{}`, so every query below is byte-identical to before.
    const paging = pageArgs(page, 'ORDER_LIST_MAX');
    const effectiveRole = user.role;

    if (effectiveRole === UserRole.PROVIDER) {
      let provider = await this.prisma.providerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!provider) {
        provider = await this.prisma.providerProfile.create({
          data: {
            userId: user.id,
            isAvailable: true,
            isBlockedForNegative: false,
          },
          select: { id: true },
        });
      }

      // What a provider sees: their own orders once they have taken them (a cancelled one only if they had),
      // plus new orders currently offered to them. A provider with no matching skill is never offered any,
      // so they see no new orders. Other providers' offers are never exposed.
      const now = new Date();
      const orders = await this.prisma.order.findMany({
        where: {
          OR: [
            {
              providerId: provider.id,
              orderStatus: {
                notIn: [OrderStatus.PENDING, OrderStatus.CANCELLED],
              },
            },
            {
              providerId: provider.id,
              orderStatus: OrderStatus.CANCELLED,
              acceptedAt: { not: null },
            },
            {
              orderStatus: OrderStatus.PENDING,
              offers: {
                some: {
                  providerId: provider.id,
                  status: 'OFFERED',
                  expiresAt: { gt: now },
                },
              },
            },
            // A running order an admin offered them in place of its late provider (nobody arrived yet).
            {
              orderStatus: {
                in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS],
              },
              providerId: { not: provider.id },
              arrivedAt: null,
              offers: {
                some: {
                  providerId: provider.id,
                  status: 'OFFERED',
                  expiresAt: { gt: now },
                },
              },
              reassignments: {
                some: { toProviderId: provider.id, state: 'OFFERED' },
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
            where: { providerId: provider.id, status: 'OFFERED' },
            select: { expiresAt: true },
          },
        },
      });
      // `myOfferExpiresAt`: when the offer on this order runs out, so the screen can count down.
      return orders.map(({ offers, ...order }) => {
        if (
          order.providerId !== provider.id &&
          order.orderStatus !== OrderStatus.PENDING
        ) {
          // A reassignment offer reads like any new offer (Accept / Decline) until they take it: none of the old
          // provider's running state (their technician, hold, requests, the clock) is shown to them.
          return {
            ...order,
            orderStatus: OrderStatus.PENDING,
            acceptedAt: null,
            technicianId: null,
            technician: null,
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

    if (effectiveRole === UserRole.TECHNICIAN) {
      const technician = await this.prisma.technicianProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!technician) return [];
      return this.prisma.order.findMany({
        where: { technicianId: technician.id, ...(paging.where ?? {}) },
        orderBy: { createdAt: 'desc' },
        ...(paging.take ? { take: paging.take } : {}),
        include: ORDER_RELATIONS_INCLUDE,
      });
    }

    if (effectiveRole === UserRole.CUSTOMER) {
      const customer = await this.prisma.customerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!customer) return [];
      return this.findByCustomer(customer.id, paging);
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
      // The provider sent the job's costs and an admin has not reviewed them yet.
      hasPendingExpenseClaim: _count.expenseClaims > 0,
    }));
  }

  /** A provider reads only their own orders; staff read anyone's. Customers, technicians and other providers are turned away. */
  async findByProviderForUser(
    providerId: string,
    user: { id: string; role: UserRole },
  ) {
    if (!isOrderStaff(user.role)) {
      const own =
        user.role === UserRole.PROVIDER
          ? await this.prisma.providerProfile.findUnique({
              where: { userId: user.id },
              select: { id: true },
            })
          : null;
      if (own?.id !== providerId)
        throw new ForbiddenException('You can only see your own orders');
    }
    return this.findByProvider(providerId);
  }

  /** A customer reads only their own orders; staff read anyone's. */
  async findByCustomerForUser(
    customerId: string,
    user: { id: string; role: UserRole },
  ) {
    if (!isOrderStaff(user.role)) {
      const own =
        user.role === UserRole.CUSTOMER
          ? await this.prisma.customerProfile.findUnique({
              where: { userId: user.id },
              select: { id: true },
            })
          : null;
      if (own?.id !== customerId)
        throw new ForbiddenException('You can only see your own orders');
    }
    return this.findByCustomer(customerId);
  }

  findByProvider(providerId: string) {
    return this.prisma.order.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
      include: ORDER_RELATIONS_INCLUDE,
    });
  }

  findByCustomer(customerId: string, paging: PrismaPage = {}) {
    return this.prisma.order.findMany({
      where: { customerId, ...(paging.where ?? {}) },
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

    const isOwner = order.customer?.user?.id === user.id;
    const isAssignedProvider = order.provider?.user?.id === user.id;
    const isAssignedTech = order.technician?.user?.id === user.id;

    if (!isOwner && !isAssignedProvider && !isAssignedTech) {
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
    if (data.technicianId !== undefined) assertCanManageTechnicians(user.role);
    data = { ...data, orderStatus: normalizeOrderStatus(data.orderStatus) };

    const order = await this.findOne(id);
    if (data.orderStatus)
      assertOrderMove(
        order.orderStatus,
        data.orderStatus,
        orderMoveContext(order),
      );
    await assertTechnician(this.prisma, data.technicianId);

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
          technicianId: data.technicianId,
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
        text: `অর্ডারের দাম বদলানো হয়েছে ৳${prices.totalPrice ?? originalPrice + additionalPrice}`,
        exceptUserId: user.id,
      });
    }
    return updated;
  }

  /**
   * `cancel`: cancelling after the customer paid the provider cash. In the same transaction the platform's commission
   * (the order's own percent) on (paid - parts costs) is taken from the provider's wallet, once, and the costs are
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
     * provider's commission — it says so on the button — so it was the one way an order could end up filed
     * under Complete with the customer still owing money. Neither the office nor the customer could tell such
     * an order from a finished one.
     *
     * Settle it first: the customer's Pay Now, or the provider's Work Complete with cash, which an admin
     * approves (approveCompletionRequest). Both finish the order by themselves and never reach this line.
     */
    if (
      data.orderStatus === OrderStatus.COMPLETED &&
      Number(order.dueAmount) > 0
    ) {
      throw new ConflictException(
        `এই অর্ডারের ৳${Number(order.dueAmount)} এখনো বাকি, তাই Complete করা যাবে না। আগে পেমেন্ট নিন (কাস্টমারের Pay Now), অথবা প্রোভাইডারের "কাজ শেষ" অনুরোধটি অনুমোদন করুন — তাতে অর্ডারটি নিজে থেকেই সম্পন্ন হবে।`,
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
        order.providerId
      ) {
        return this.settleCancelledPayment(
          tx,
          {
            id,
            providerId: order.providerId,
            commissionRate: order.commissionRate,
          },
          cancel,
        );
      }
      return updatedOrder;
    });
  }

  /**
   * A cancelled order the customer paid cash for: the commission on what was paid leaves the provider's wallet (the
   * rest is theirs, already in hand), like a cash job that was completed. Recorded on the order (cancelPaidAmount,
   * and adminCommission becomes this commission), so it is settled only once and parts costs can be approved
   * against it later.
   */
  private async settleCancelledPayment(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      providerId: string;
      commissionRate: Prisma.Decimal | number;
    },
    cancel: CancelSettlement,
  ) {
    const { paidAmount, costs } = cancel;
    const costsTotal = (costs?.items ?? []).reduce(
      (total, item) => total + Math.max(0, item.amount),
      0,
    );
    // E.g. ৳5000 paid, ৳1300 parts, 50%: the platform gets 50% of ৳3700 = ৳1850; the provider keeps ৳1300 + ৳1850.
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
        await changeWalletBalance(tx, order.providerId, -commission);
      if (costs && costsTotal > 0) {
        await tx.orderExpenseClaim.create({
          data: approvedClaimData({
            orderId: order.id,
            items: costs.items,
            submittedBy: costs.submittedBy,
            isFromTechnician: costs.submittedBy.role === UserRole.TECHNICIAN,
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
   * The hold / cancel form's answers: did the customer pay (cash, to the provider), how much, and (cancel only) the
   * parts / costs. Null when the app did not ask (older apps): then nothing is settled, as before.
   */
  private closeAnswerOf(
    data: ChangeOrderStatusDto,
    isCancel: boolean,
  ): CloseAnswer | null {
    const expenses = isCancel
      ? (data.expenses ?? []).filter((item) => item.amount > 0)
      : [];
    if (data.customerPaid === undefined) {
      if (expenses.length > 0)
        throw new BadRequestException(
          'Say whether the customer paid before adding costs',
        );
      return null;
    }
    const paidAmount = data.customerPaid
      ? Number(data.customerPaidAmount ?? 0)
      : 0;
    if (data.customerPaid && !(paidAmount > 0))
      throw new BadRequestException('Write how much the customer paid');
    // Costs only lower the commission on money paid; with nothing paid there is nothing to take them from.
    if (expenses.length > 0 && paidAmount <= 0)
      throw new BadRequestException(
        'Costs can be added only when the customer paid',
      );
    return { customerPaid: data.customerPaid, paidAmount, expenses };
  }

  async updateStatusForUser(
    id: string,
    data: UpdateOrderStatusDto,
    user: { id: string; role: UserRole },
  ) {
    data = { ...data, orderStatus: normalizeOrderStatus(data.orderStatus) };
    const order = await this.findOne(id);

    // A provider taking a new order. Several providers were offered it, so the first to accept wins:
    // the claim only succeeds while the order is still PENDING, and everyone else's offer is withdrawn.
    if (
      user.role === UserRole.PROVIDER &&
      order.orderStatus === OrderStatus.PENDING &&
      (data.orderStatus === OrderStatus.IN_PROGRESS ||
        data.orderStatus === OrderStatus.ACCEPTED)
    ) {
      const provider = await this.prisma.providerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!provider) throw new ForbiddenException('Provider profile not found');
      await assertProvider(this.prisma, provider.id);
      await this.dispatch.assertLiveOffer(id, provider.id);

      const claimedOrder = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.order.updateMany({
          where: { id, orderStatus: OrderStatus.PENDING },
          // A pending order is held only as staff's Hold order; taking it (an admin's offer) starts it.
          data: {
            providerId: provider.id,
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
            'Another provider has already accepted this order',
          );

        await this.dispatch.closeOffersAfterAcceptance(tx, id, provider.id);
        return tx.order.findUniqueOrThrow({
          where: { id },
          include: ORDER_RELATIONS_INCLUDE,
        });
      });
      void this.notifier?.notifyOrder(id, {
        to: ORDER_EVERYONE,
        text: 'প্রোভাইডার অর্ডারটি নিয়েছেন',
        body: 'নির্ধারিত সময়ে কাজ শুরু হবে।',
        exceptUserId: user.id,
      });
      return claimedOrder;
    }

    // The new provider accepting an admin's reassignment offer on a running order: the order moves to them.
    if (
      user.role === UserRole.PROVIDER &&
      this.reassignment &&
      (data.orderStatus === OrderStatus.IN_PROGRESS ||
        data.orderStatus === OrderStatus.ACCEPTED)
    ) {
      const isRunning =
        order.orderStatus === OrderStatus.ACCEPTED ||
        order.orderStatus === OrderStatus.IN_PROGRESS;
      if (isRunning && order.provider?.user?.id !== user.id) {
        const provider = await this.prisma.providerProfile.findUnique({
          where: { userId: user.id },
          select: { id: true },
        });
        if (
          provider &&
          (await this.reassignment.hasLiveOffer(id, provider.id))
        ) {
          await this.reassignment.acceptOffer(id, user);
          return this.findOne(id);
        }
      }
    }

    // Assert authorization before executing other status changes
    await this.findOneForUser(id, user);
    // A running order's provider / technician cancel only through an admin-approved request (status box).
    const isWorker =
      user.role === UserRole.PROVIDER || user.role === UserRole.TECHNICIAN;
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
   * Put a running order on hold, or resume it. Allowed for the order's technician, its provider, and admins /
   * managers. Only the hold fields change: the status, payments and completion stay exactly as they were.
   */
  async setHold(
    id: string,
    data: SetOrderHoldDto,
    user: { id: string; role: UserRole },
  ) {
    const order = await this.findOne(id);

    const isHoldStaff = isHoldStaffRole(user.role);
    const isAssignedProvider = order.provider?.user?.id === user.id;
    const isAssignedTech = order.technician?.user?.id === user.id;
    if (!isHoldStaff && !isAssignedProvider && !isAssignedTech) {
      throw new ForbiddenException(
        'Only the technician, the provider or an admin can hold or resume this order',
      );
    }
    // The order's provider / technician may resume, but a hold waits for an admin (changeStatus makes the request).
    if (data.onHold && !isHoldStaff) {
      throw new ForbiddenException(
        'A hold needs approval from an admin: ask for it from the order status box',
      );
    }

    // Staff's Hold order waits for a provider: only sending it to one starts it (never offered by itself).
    if (
      order.orderStatus === OrderStatus.PENDING &&
      order.isOnHold &&
      !data.onHold
    ) {
      throw new BadRequestException(
        'This order has no provider yet: send it to a provider to start it',
      );
    }
    // PENDING is still only offered to providers; finished orders have nothing left to pause.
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

    // Resumed after the provider's follow-up time was over: that follow-up was missed.
    await recordMissIfDue(this.prisma, order);
    return this.prisma.order.update({
      where: { id: order.id },
      // The time on hold moves the arrival / work deadline, so a hold never makes the provider late.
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
   * Moves a held running order's follow-up with the customer (owner, 2026-12-08): its provider / technician (then it
   * is theirs to keep) or hold staff (then it is the office's). A provider's follow-up already over is recorded as
   * missed first, so moving it late does not wipe the miss.
   */
  async setHoldFollowUp(
    id: string,
    followUp: { date: string; slot: string },
    user: { id: string; role: UserRole },
  ) {
    const order = await this.findOne(id);
    const isWorker =
      order.provider?.user?.id === user.id ||
      order.technician?.user?.id === user.id;
    if (!isWorker && !isHoldStaffRole(user.role))
      throw new ForbiddenException(
        'Only the provider, technician or staff of this order can set its follow-up',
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
      text: 'ফলো-আপের সময় ঠিক করা হয়েছে',
      body: `পরের যোগাযোগ: ${followUp.date} (${followUp.slot})`,
      exceptUserId: user.id,
    });
    return moved;
  }

  /**
   * The order's status box. Every change carries a reason and is written to OrderStatusLog.
   * - Admin: any status at any time (the screen warns first where money cannot be undone), and hold / resume.
   * - The order's provider or technician: hold or cancel a running order only as a REQUEST that waits for an admin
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
      order.provider?.user?.id === user.id ||
      order.technician?.user?.id === user.id;
    // The customer of this order: they may ask for a cancel, which staff approve (owner, 2026-12-10).
    const isOrdersCustomer =
      user.role === UserRole.CUSTOMER && order.customer?.user?.id === user.id;
    // Money (what the customer paid, the parts used) is the worker's and staff's to answer, never the customer's.
    const answer =
      !isOrdersCustomer &&
      (isCancel || data.onHold === true) &&
      order.providerId &&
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
    // Hold of a running order: when to follow up with the customer (owner, 2026-12-08). Checked before anything changes.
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
          'A revision is finished with Revision Done by the provider or technician',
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
       * The customer asks to cancel their own order and staff decide (owner, 2026-12-10): from the moment it is
       * placed until it is finished, so a mistaken order can be stopped before a provider even takes it. Nothing
       * about money is taken from the customer: the staff who approve settle any cash, as on a provider's request.
       */
      if (isOrdersCustomer && status === OrderStatus.CANCELLED) {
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
          : isOrdersCustomer
            ? 'You can ask to cancel this order; staff decide the rest'
            : 'Only an admin can change the status of this order',
      );
    }

    // Hold: staff straight away; the order's provider / technician ask an admin. Resume: straight away for both.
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
    /** A hold's follow-up; byWorker: it is the provider's / technician's to keep (a miss counts against them). */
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
      // Cancelled after the customer paid cash: the payment and the parts costs are settled with the cancel (same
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
        customerPaid: answer?.customerPaid ?? null,
        customerPaidAmount: answer ? answer.paidAmount : null,
      },
    });
    // Everyone on the order hears it once: the admin who did it, and (on an approved request) the person who asked,
    // are left out — they are told by the request's own answer.
    const notice =
      'onHold' in change
        ? change.onHold
          ? 'অর্ডার হোল্ড করা হয়েছে'
          : 'অর্ডার আবার চালু হয়েছে'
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

  /** A provider's / technician's hold or cancel: saved for an admin, one waiting request per order. */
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
        customerPaid: answer?.customerPaid ?? null,
        customerPaidAmount: answer ? answer.paidAmount : null,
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
        user.role === UserRole.CUSTOMER
          ? ['COUNSELOR', 'PROVIDER', 'TECHNICIAN']
          : ['COUNSELOR'],
      text:
        'onHold' in change
          ? 'হোল্ডের অনুরোধ পাঠানো হয়েছে'
          : user.role === UserRole.CUSTOMER
            ? 'কাস্টমার অর্ডার বাতিলের অনুরোধ করেছেন'
            : 'অর্ডার বাতিলের অনুরোধ পাঠানো হয়েছে',
      body: `কারণ: ${reason.slice(0, 200)}`,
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
      request.customerPaid === null
        ? null
        : {
            customerPaid: request.customerPaid,
            paidAmount: Number(request.customerPaidAmount ?? 0),
            expenses: sentExpenses,
          };
    // The admin may correct it before approving (checked before the request is claimed, so a bad edit changes nothing).
    const answer =
      edits.customerPaid === undefined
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
      // A customer's cancel can come in before anyone has taken the order, so a waiting one is approved then too.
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
   * the provider's due. "Wrong info" sends the requester a warning in Support and counts it.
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
      isFlagged ? 'ভুল তথ্য: সতর্ক করা হয়েছে' : '',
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
        customerPaid: true,
        customerPaidAmount: Math.max(0, final.bill - advancePaid),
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
      changes.push(`বিল ৳${sent.bill} → ৳${final.bill}`);
    if (sent.tip !== final.tip)
      changes.push(`টিপস ৳${sent.tip} → ৳${final.tip}`);
    if (costsText(sent) !== costsText(final))
      changes.push(`খরচ ৳${costsTotal(sent)} → ৳${costsTotal(final)}`);
    return changes.length > 0 ? `বদলেছেন: ${changes.join(', ')}` : '';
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
        `সতর্কতা: অর্ডার ${order?.referenceCode ?? ''}-এর Work Complete-এ আপনার দেওয়া তথ্য (বিল, টিপস বা খরচ) ঠিক ছিল না। ` +
        'Admin কাস্টমারের সাথে কথা বলে হিসাব ঠিক করেছেন। সবসময় সঠিক তথ্য দিন; বারবার ভুল তথ্য দিলে আপনার বিরুদ্ধে ব্যবস্থা নেওয়া হবে।';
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

  /** What the admin corrected, for the status history: "টাকা ৳2000 → ৳3000 · খরচ ৳200 → ৳500". Empty when nothing. */
  private answerChanges(sent: CloseAnswer | null, final: CloseAnswer | null) {
    if (!final) return '';
    const paid = (answer: CloseAnswer | null) =>
      answer === null
        ? 'বলা হয়নি'
        : answer.customerPaid
          ? `৳${answer.paidAmount}`
          : 'দেননি';
    const costs = (answer: CloseAnswer | null) =>
      (answer?.expenses ?? []).reduce(
        (sum, item) => sum + Number(item.amount),
        0,
      );
    const costsText = (answer: CloseAnswer | null) =>
      (answer?.expenses ?? [])
        .map((item) => `${item.label} ৳${Number(item.amount)}`)
        .join(', ') || 'নেই';
    const changes: string[] = [];
    if (paid(sent) !== paid(final))
      changes.push(`টাকা ${paid(sent)} → ${paid(final)}`);
    if (costsText(sent) !== costsText(final))
      changes.push(`খরচ ৳${costs(sent)} → ৳${costs(final)}`);
    return changes.length > 0 ? `বদলেছেন: ${changes.join(', ')}` : '';
  }

  /**
   * Auto-approval: a provider's / technician's hold or cancel request that waited an hour, on an order whose provider
   * has auto-approval turned on by an admin, is approved as an admin would (payment and costs settled the same way).
   * One failing request (e.g. the order stopped running) is left waiting for an admin and does not stop the others.
   * A customer's own cancel request is never auto-approved (owner, 2026-12-10): staff always decide that one.
   */
  async autoApproveDueRequests(now = new Date()) {
    const due = await this.prisma.orderStatusRequest.findMany({
      where: {
        state: 'PENDING',
        requestedByRole: { not: UserRole.CUSTOMER },
        createdAt: { lte: new Date(now.getTime() - AUTO_APPROVE_AFTER_MS) },
        order: { provider: { autoApproveRequests: true } },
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
        customerPaid: true,
        customerPaidAmount: true,
        createdAt: true,
      },
    });
    // isMine: the viewer made this change, so the chat shows it on their side like a sent message (no ids go out).
    return entries.map(({ changedById, ...entry }) => ({
      ...entry,
      isMine: changedById === user.id,
    }));
  }

  /** Hold / cancel requests of one order, newest first: for its provider / technician and staff, not the customer. */
  async getStatusRequests(id: string, user: { id: string; role: UserRole }) {
    const order = await this.findOneForUser(id, user);
    if (user.role === UserRole.CUSTOMER)
      throw new ForbiddenException('Not available to customers');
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
        customerPaid: true,
        customerPaidAmount: true,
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
    await assertProvider(this.prisma, order.providerId);

    const accepted = await this.prisma.order.update({
      where: { id },
      data: {
        orderStatus: 'IN_PROGRESS',
      },
      include: ORDER_RELATIONS_INCLUDE,
    });
    void this.notifier?.notifyOrder(id, {
      to: ORDER_EVERYONE,
      text: 'কাস্টমার দাম মেনে নিয়েছেন, কাজ শুরু',
      body: `মোট ৳${Number(accepted.totalPrice)}`,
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
