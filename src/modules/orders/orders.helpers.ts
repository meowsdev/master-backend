import { OrderStatus, Prisma } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import {
  dueLimitOf,
  dueOf,
  dueStopsWork,
  readPartnerDueLimit,
} from '../../common/partner-eligibility';
import {
  assertClientExists,
  assertServiceAvailable,
} from '../../common/load-profile';

export const ORDER_RELATIONS_INCLUDE = {
  // The "created by" tag every role sees: the name only, never the creator's number. The id, photo and role are
  // read by order-view's `people` (the avatar row), which only shows an office creator to staff and the partner.
  createdBy: {
    select: { id: true, name: true, profilePhoto: true, role: true },
  },
  // The counselor looking after the order, for `people`. order-view drops this relation from every response.
  counselor: {
    select: { id: true, name: true, username: true, profilePhoto: true },
  },
  // Explicit fields: the client must never receive the partner's wallet, earnings or blocked flag.
  partner: {
    select: {
      id: true,
      userId: true,
      bio: true,
      rating: true,
      companyName: true,
      totalCompletedOrders: true,
      level: true,
      experienceYears: true,
      isAvailable: true,
      autoApproveRequests: true,
      user: {
        select: {
          id: true,
          name: true,
          username: true,
          profilePhoto: true,
          // The partner's default saved address is shown to clients as the workshop.
          addresses: {
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            take: 1,
            select: { addressText: true },
          },
          mobileNumber: true,
          role: true,
          status: true,
        },
      },
    },
  },
  client: {
    include: {
      user: {
        select: {
          id: true,
          name: true,
          username: true,
          profilePhoto: true,
          mobileNumber: true,
          role: true,
          status: true,
          // False until the client verifies their number by OTP: such a client cannot pay online.
          isVerified: true,
        },
      },
    },
  },
  specialist: {
    include: {
      user: {
        select: {
          id: true,
          name: true,
          username: true,
          profilePhoto: true,
          mobileNumber: true,
          role: true,
          status: true,
        },
      },
    },
  },
  service: { include: { category: true } },
  items: true,
  bookingDetail: true,
  advancePayments: {
    select: {
      amount: true,
      method: true,
      totalAtPayment: true,
      dueAfter: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  },
  // Online payments that did NOT go through (docs/online-payment.md): they stay in the chat as their own card, so
  // the client, the partner and the office can see later that one attempt failed and a later one worked. A payment
  // that went through is already there as the advance receipt above, so it is left out here.
  gatewayPayments: {
    where: { status: { not: 'PAID' } },
    select: {
      tranId: true,
      status: true,
      amount: true,
      failReason: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  },
  revisions: true,
  // Both sides' reviews of the order, in one list. order-review.ts turns them back into the `partnerReview`
  // and `clientRating` objects the app reads, so this include covers both.
  reviews: true,
  // A partner's / specialist's hold, cancel or cash Work Complete waiting for an admin (at most one at a time).
  statusRequests: {
    where: { state: 'PENDING' },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: {
      id: true,
      requestedByRole: true,
      requestedByName: true,
      toStatus: true,
      onHold: true,
      reason: true,
      followUpAt: true,
      clientPaid: true,
      clientPaidAmount: true,
      expenseItems: true,
      billAmount: true,
      tipAmount: true,
      createdAt: true,
    },
  },
} satisfies Prisma.OrderInclude;

/**
 * The platform keeps a share of every job; on cash jobs the partner owes it, on online jobs the platform already
 * holds it. Each partner has their own percent (PartnerProfile.commissionRate, set by an admin); this is the
 * percent a new partner starts with.
 */
export const DEFAULT_COMMISSION_PERCENT = 10;

/** The platform's share of `amount` at `percent` (10 = 10%), in whole taka. */
export function commissionFor(
  amount: number,
  percent: number | Prisma.Decimal,
): number {
  return Math.round((amount * Number(percent)) / 100);
}

/** The global commission on orders from the platform, until an admin changes it (PlatformSetting). */
export const DEFAULT_PLATFORM_ORDER_COMMISSION = 50;

type GlobalCommissionReader = {
  platformSetting: {
    findUnique: Prisma.TransactionClient['platformSetting']['findUnique'];
  };
};

/** The admin's global commission on orders from the platform, for partners without their own rate. */
export async function readPlatformOrderCommission(
  client: GlobalCommissionReader,
): Promise<number> {
  const row = await client.platformSetting.findUnique({
    where: { id: 'default' },
    select: { platformOrderCommissionRate: true },
  });
  return row
    ? Number(row.platformOrderCommissionRate)
    : DEFAULT_PLATFORM_ORDER_COMMISSION;
}

/** A partner's rate on platform orders: their own if an admin set one, else the global rate. Never 0 by accident. */
export const effectiveCommissionRate = (
  ownRate: Prisma.Decimal | number | null,
  globalRate: number,
): number => (ownRate === null ? globalRate : Number(ownRate));

/** The commission percent a partner is on now for orders from the platform (their own, or the global rate). */
export async function partnerCommissionPercent(
  client: {
    partnerProfile: {
      findUnique: Prisma.TransactionClient['partnerProfile']['findUnique'];
    };
  } & GlobalCommissionReader,
  partnerId: string,
): Promise<number> {
  const partner = await client.partnerProfile.findUnique({
    where: { id: partnerId },
    select: { commissionRate: true },
  });
  if (partner && partner.commissionRate !== null)
    return Number(partner.commissionRate);
  return readPlatformOrderCommission(client);
}

export interface PriceCalculationInput {
  originalPrice: number;
  adminCommission?: number;
  /** Used when adminCommission is not given. */
  commissionPercent?: number;
  additionalPrice?: number;
  advancePaid?: number;
}

export function calculateOrderPrices(data: PriceCalculationInput) {
  const originalPrice = data.originalPrice;
  const adminCommission =
    data.adminCommission !== undefined
      ? data.adminCommission
      : commissionFor(
          originalPrice,
          data.commissionPercent ?? DEFAULT_COMMISSION_PERCENT,
        );
  const additionalPrice = data.additionalPrice ?? 0;
  const advancePaid = data.advancePaid ?? 0;
  const totalPrice = originalPrice + additionalPrice;
  const dueAmount = totalPrice - advancePaid;

  if (advancePaid > totalPrice) {
    throw new BadRequestException('Advance paid cannot exceed total price');
  }

  return {
    originalPrice,
    adminCommission,
    additionalPrice,
    totalPrice,
    advancePaid,
    dueAmount,
  };
}

export async function handleCommissionBalance(
  tx: any,
  order: {
    orderStatus: string;
    adminCommission: any;
    partnerId: string;
    completedAt?: Date | string | null;
  },
  newStatus?: string,
) {
  // An order is settled once: completing it again after a revision charges nothing and counts nothing.
  if (order.completedAt) return;
  if (newStatus === 'COMPLETED' && order.orderStatus !== 'COMPLETED') {
    const commission = Number(order.adminCommission || 0);
    if (commission > 0) {
      const partner = await tx.partnerProfile.findUnique({
        where: { id: order.partnerId },
        select: { id: true, walletBalance: true },
      });

      if (partner) {
        const newBalance = Number(partner.walletBalance) - commission;
        await tx.partnerProfile.update({
          where: { id: order.partnerId },
          data: {
            walletBalance: newBalance,
            isAvailable: newBalance >= 0,
            isBlockedForNegative: newBalance < 0,
            totalCompletedOrders: { increment: 1 },
          },
        });
      }
    } else {
      await tx.partnerProfile.update({
        where: { id: order.partnerId },
        data: {
          totalCompletedOrders: { increment: 1 },
        },
      });
    }
  }
}

/**
 * The gate a partner meets when they try to take an order (owner, 2026-12-13): a due below their limit
 * changes nothing, a due AT the limit or over it stops them here. They still receive the offer and its
 * notification — only accepting breaks. A company employee is never stopped.
 */
export async function assertPartner(prisma: any, partnerId: string) {
  const partner = await prisma.partnerProfile.findUnique({
    where: { id: partnerId },
    select: {
      id: true,
      walletBalance: true,
      isCompanyEmployee: true,
      dueLimit: true,
    },
  });

  if (!partner) {
    throw new BadRequestException('Partner profile not found');
  }

  const limit = dueLimitOf(partner, await readPartnerDueLimit(prisma));
  if (dueStopsWork(partner, limit)) {
    throw new BadRequestException(
      `Your due is ৳${Math.ceil(dueOf(partner))}, which has reached your ৳${limit} limit. Pay it down below ৳${limit} to accept new orders.`,
    );
  }
}

export function assertClient(prisma: any, clientId: string) {
  return assertClientExists(prisma, clientId);
}

export function assertService(prisma: any, serviceId: string) {
  return assertServiceAvailable(prisma, serviceId);
}

export async function assertSpecialist(prisma: any, specialistId?: string) {
  if (!specialistId) return;

  const specialist = await prisma.specialistProfile.findUnique({
    where: { id: specialistId },
    select: { id: true },
  });

  if (!specialist) {
    throw new BadRequestException('Specialist profile not found');
  }
}

/**
 * The app has six order states: Pending, Active (IN_PROGRESS), Revision, Complete, Cancel and Hold (the last two of
 * which are a revision / the hold flag on a running order). ACCEPTED and DISPUTED are no longer written: an old client
 * still sending ACCEPTED gets Active, and DISPUTED is refused (hold the order instead).
 */
export function normalizeOrderStatus<T extends OrderStatus | undefined>(
  status: T,
): T {
  if (status === OrderStatus.ACCEPTED) return OrderStatus.IN_PROGRESS as T;
  if (status === OrderStatus.DISPUTED)
    throw new BadRequestException(
      'DISPUTED is no longer used: put the order on hold instead',
    );
  return status;
}
