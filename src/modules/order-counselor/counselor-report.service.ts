import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, Prisma, ReviewSide, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { approvedCostsByOrder } from '../partner-wallet/partner-income';
import { DHAKA_OFFSET_MS, dhakaMonth, dhakaMonthRange } from '../../common/time';

/** A published review of this many stars or more is positive; this many or fewer is negative; between is neutral. */
const POSITIVE_MIN_STARS = 4;
const NEGATIVE_MAX_STARS = 2;

/** Where an order stands, as the counselor's report groups it. */
export type CounselorOrderState =
  'COMPLETED' | 'RUNNING' | 'PENDING' | 'HOLD' | 'UNSERVED' | 'CANCELLED';

const ORDER_SELECT = {
  id: true,
  referenceCode: true,
  orderStatus: true,
  isOnHold: true,
  unservedAt: true,
  isPricePending: true,
  totalPrice: true,
  cancelPaidAmount: true,
  cancelSettledAt: true,
  adminCommission: true,
  commissionRate: true,
  completedAt: true,
  createdAt: true,
  service: { select: { name: true, category: { select: { name: true } } } },
  bookingDetail: { select: { customServiceName: true } },
  client: {
    select: { user: { select: { name: true, mobileNumber: true } } },
  },
  // The client's review of the partner, when it is published: the report shows its stars.
  reviews: {
    where: { side: ReviewSide.OF_PARTNER },
    select: { rating: true, publishedAt: true },
  },
} satisfies Prisma.OrderSelect;
type ReportOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const dhakaMonthKey = dhakaMonth;
const monthRange = dhakaMonthRange;

/** "YYYY-MM" keys from this month (Dhaka) back to the start month, newest first; at least this month. */
function monthsSince(startMonth: string, now: Date): string[] {
  const today = new Date(now.getTime() + DHAKA_OFFSET_MS);
  const months: string[] = [];
  for (let index = 0; ; index += 1) {
    const key = dhakaMonthKey(
      new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - index, 15),
      ),
    );
    if (index > 0 && key < startMonth) break;
    months.push(key);
  }
  return months;
}

const stateOf = (order: ReportOrder): CounselorOrderState => {
  if (order.orderStatus === OrderStatus.COMPLETED) return 'COMPLETED';
  if (order.orderStatus === OrderStatus.CANCELLED) return 'CANCELLED';
  if (
    order.orderStatus === OrderStatus.PENDING &&
    order.isOnHold &&
    order.unservedAt
  )
    return 'UNSERVED';
  if (order.isOnHold || order.orderStatus === OrderStatus.DISPUTED)
    return 'HOLD';
  if (order.orderStatus === OrderStatus.PENDING) return 'PENDING';
  return 'RUNNING';
};

/*
 * A counselor's income and expense report (owner, 2026-12-08). A counselor has no wallet and withdraws nothing: their "income"
 * is the platform's commission their orders brought (the order's adminCommission, already after the partner's
 * approved parts / costs). Only money that came in counts: completed orders and cancelled ones the client paid for;
 * running priced orders show what they should bring. Also their orders by state, what they themselves held, cancelled
 * and completed, and the clients' published reviews on their orders (the partner's / service's, shown for the
 * record). An order counts for the counselor it is with now, in the month it was made (Dhaka).
 */
@Injectable()
export class CounselorReportService {
  constructor(private readonly prisma: PrismaService) {}

  async report(counselorUserId: string, month?: string, now = new Date()) {
    if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new BadRequestException('month must be YYYY-MM');
    const counselor = await this.prisma.user.findUnique({
      where: { id: counselorUserId },
      select: {
        id: true,
        name: true,
        role: true,
        createdAt: true,
        counselorProfile: { select: { createdAt: true } },
      },
    });
    if (!counselor || counselor.role !== UserRole.COUNSELOR)
      throw new NotFoundException('Counselor not found');

    const createdAt = month ? monthRange(month) : undefined;
    const [orders, actions, firstOrder] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          counselorId: counselorUserId,
          ...(createdAt ? { createdAt } : {}),
        },
        select: ORDER_SELECT,
        orderBy: { createdAt: 'desc' },
      }),
      // What the counselor did themselves on any order, in the same period.
      this.prisma.orderStatusLog.findMany({
        where: {
          changedById: counselorUserId,
          ...(createdAt ? { createdAt } : {}),
        },
        select: {
          fromStatus: true,
          toStatus: true,
          wasOnHold: true,
          isOnHold: true,
        },
      }),
      // Their oldest order, whatever the period, for the month chips.
      this.prisma.order.findFirst({
        where: { counselorId: counselorUserId },
        select: { createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    // The months start the month they joined as a counselor (owner, 2026-12-08: no empty months before that), or
    // earlier only if an order they hold was made before (an older order handed to them).
    const joinedAt =
      counselor.counselorProfile?.createdAt ?? counselor.createdAt;
    const firstOrderAt = firstOrder?.createdAt ?? null;
    const startMonth = dhakaMonthKey(
      firstOrderAt && firstOrderAt < joinedAt ? firstOrderAt : joinedAt,
    );
    const costsOf = await approvedCostsByOrder(
      this.prisma,
      orders.map((order) => order.id),
    );

    const rows = orders.map((order) => {
      const state = stateOf(order);
      const isCancelled = order.orderStatus === OrderStatus.CANCELLED;
      const billed = isCancelled
        ? Number(order.cancelPaidAmount ?? 0)
        : Number(order.totalPrice);
      const costs = costsOf.get(order.id) ?? 0;
      const commission = Number(order.adminCommission);
      // Money in: a completed order, or a cancelled one the client paid for (settled).
      const isEarned =
        state === 'COMPLETED' ||
        (isCancelled && order.cancelSettledAt !== null);
      const isExpected = state === 'RUNNING' && !order.isPricePending;
      const clientReview = order.reviews[0];
      const review = clientReview?.publishedAt ? clientReview.rating : null;
      return {
        orderId: order.id,
        referenceCode: order.referenceCode,
        serviceName:
          order.bookingDetail?.customServiceName ??
          order.service.category?.name ??
          order.service.name,
        clientName:
          order.client.user.name ?? order.client.user.mobileNumber,
        state,
        createdAt: order.createdAt,
        doneAt: isCancelled ? order.cancelSettledAt : order.completedAt,
        billed: isEarned || isExpected ? billed : 0,
        costs: isEarned ? costs : 0,
        commissionRate: Number(order.commissionRate),
        // The platform's commission this order brought (the counselor's income), or should bring when it completes.
        earned: isEarned ? commission : 0,
        expected: isExpected ? commission : 0,
        reviewStars: review,
      };
    });

    type Row = (typeof rows)[number];
    const sum = (pick: (row: Row) => number) =>
      rows.reduce((total, row) => total + pick(row), 0);
    const countState = (state: CounselorOrderState) =>
      rows.filter((row) => row.state === state).length;
    const reviewed = rows.filter((row) => row.reviewStars !== null);

    return {
      counselor: { id: counselor.id, name: counselor.name },
      month: month ?? null,
      // The period chips: from this month back to the month they started, newest first.
      months: monthsSince(startMonth, now),
      summary: {
        income: sum((row) => row.earned),
        expectedIncome: sum((row) => row.expected),
        billed: sum((row) => (row.earned > 0 ? row.billed : 0)),
        costs: sum((row) => row.costs),
        totalOrders: rows.length,
      },
      orderStates: {
        COMPLETED: countState('COMPLETED'),
        RUNNING: countState('RUNNING'),
        PENDING: countState('PENDING'),
        HOLD: countState('HOLD'),
        UNSERVED: countState('UNSERVED'),
        CANCELLED: countState('CANCELLED'),
      },
      // Their own actions (from the orders' status history).
      actions: {
        held: actions.filter((row) => row.isOnHold && !row.wasOnHold).length,
        cancelled: actions.filter(
          (row) =>
            row.toStatus === OrderStatus.CANCELLED &&
            row.fromStatus !== OrderStatus.CANCELLED,
        ).length,
        completed: actions.filter(
          (row) =>
            row.toStatus === OrderStatus.COMPLETED &&
            row.fromStatus !== OrderStatus.COMPLETED,
        ).length,
      },
      reviews: {
        positive: reviewed.filter(
          (row) => row.reviewStars! >= POSITIVE_MIN_STARS,
        ).length,
        neutral: reviewed.filter(
          (row) =>
            row.reviewStars! > NEGATIVE_MAX_STARS &&
            row.reviewStars! < POSITIVE_MIN_STARS,
        ).length,
        negative: reviewed.filter(
          (row) => row.reviewStars! <= NEGATIVE_MAX_STARS,
        ).length,
        // Completed orders with no published review yet.
        none: rows.filter(
          (row) => row.state === 'COMPLETED' && row.reviewStars === null,
        ).length,
        average:
          reviewed.length > 0
            ? Math.round(
                (reviewed.reduce((total, row) => total + row.reviewStars!, 0) /
                  reviewed.length) *
                  100,
              ) / 100
            : null,
      },
      orders: rows,
    };
  }
}
