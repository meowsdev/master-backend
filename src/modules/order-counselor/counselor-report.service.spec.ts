import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CounselorReportService } from './counselor-report.service';

const base = {
  isOnHold: false,
  unservedAt: null,
  isPricePending: false,
  cancelPaidAmount: null,
  cancelSettledAt: null,
  commissionRate: 50,
  completedAt: null,
  createdAt: new Date('2026-12-05T06:00:00Z'),
  service: { name: 'AC Repair', category: { name: 'AC' } },
  bookingDetail: null,
  customer: { user: { name: 'Rahim', mobileNumber: '+8801700000001' } },
  providerReview: null,
};

const orders = [
  // The owner's example: ৳1000 bill, ৳200 parts, 50% → the platform (and the counselor's income) gets ৳400.
  {
    ...base,
    id: 'o1',
    referenceCode: 'A1',
    orderStatus: 'COMPLETED',
    totalPrice: 1000,
    adminCommission: 400,
    completedAt: new Date('2026-12-06T06:00:00Z'),
    providerReview: { customerRating: 5, publishedAt: new Date() },
  },
  {
    ...base,
    id: 'o2',
    referenceCode: 'A2',
    orderStatus: 'COMPLETED',
    totalPrice: 500,
    adminCommission: 50,
    providerReview: { customerRating: 1, publishedAt: new Date() },
  },
  // A blind review not published yet does not count.
  {
    ...base,
    id: 'o3',
    referenceCode: 'A3',
    orderStatus: 'COMPLETED',
    totalPrice: 300,
    adminCommission: 30,
    providerReview: { customerRating: 1, publishedAt: null },
  },
  {
    ...base,
    id: 'o4',
    referenceCode: 'A4',
    orderStatus: 'IN_PROGRESS',
    totalPrice: 800,
    adminCommission: 80,
  },
  {
    ...base,
    id: 'o5',
    referenceCode: 'A5',
    orderStatus: 'IN_PROGRESS',
    isOnHold: true,
    totalPrice: 600,
    adminCommission: 60,
  },
  // Cancelled after the customer paid ৳300 cash: its commission came in.
  {
    ...base,
    id: 'o6',
    referenceCode: 'A6',
    orderStatus: 'CANCELLED',
    totalPrice: 900,
    cancelPaidAmount: 300,
    cancelSettledAt: new Date(),
    adminCommission: 30,
  },
  {
    ...base,
    id: 'o7',
    referenceCode: 'A7',
    orderStatus: 'CANCELLED',
    totalPrice: 900,
    adminCommission: 90,
  },
  {
    ...base,
    id: 'o8',
    referenceCode: 'A8',
    orderStatus: 'PENDING',
    isOnHold: true,
    unservedAt: new Date(),
    totalPrice: 700,
    adminCommission: 70,
  },
  {
    ...base,
    id: 'o9',
    referenceCode: 'A9',
    orderStatus: 'PENDING',
    totalPrice: 700,
    adminCommission: 70,
  },
];

function build(
  role = 'COUNSELOR',
  joinedAt = new Date('2026-12-01T06:00:00Z'),
  firstOrderAt: Date | null = new Date('2026-12-05T06:00:00Z'),
) {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'c1',
        name: 'Karim',
        role,
        createdAt: new Date('2025-01-01'),
        counselorProfile: { createdAt: joinedAt },
      }),
    },
    order: {
      findMany: jest.fn().mockResolvedValue(orders),
      findFirst: jest
        .fn()
        .mockResolvedValue(firstOrderAt ? { createdAt: firstOrderAt } : null),
    },
    orderStatusLog: {
      findMany: jest.fn().mockResolvedValue([
        {
          fromStatus: 'IN_PROGRESS',
          toStatus: 'IN_PROGRESS',
          wasOnHold: false,
          isOnHold: true,
        },
        {
          fromStatus: 'IN_PROGRESS',
          toStatus: 'IN_PROGRESS',
          wasOnHold: true,
          isOnHold: false,
        },
        {
          fromStatus: 'ACCEPTED',
          toStatus: 'CANCELLED',
          wasOnHold: false,
          isOnHold: false,
        },
        {
          fromStatus: 'IN_PROGRESS',
          toStatus: 'COMPLETED',
          wasOnHold: false,
          isOnHold: false,
        },
      ]),
    },
    orderExpenseClaim: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ orderId: 'o1', approvedTotal: 200 }]),
    },
  };
  return { service: new CounselorReportService(prisma as never), prisma };
}

describe('CounselorReportService.report', () => {
  it("counts only commission that came in as the counselor's income, after the provider's parts", async () => {
    const { service } = build();
    const report = await service.report('c1');
    // o1 400 + o2 50 + o3 30 + o6 30 (paid cancel).
    expect(report.summary.income).toBe(510);
    // Running and priced: o4 (o5 is on hold, so not counted as running).
    expect(report.summary.expectedIncome).toBe(80);
    expect(report.summary.costs).toBe(200);
    expect(report.orders.find((row) => row.orderId === 'o1')).toMatchObject({
      billed: 1000,
      costs: 200,
      commissionRate: 50,
      earned: 400,
      reviewStars: 5,
    });
    expect(report.orders.find((row) => row.orderId === 'o7')).toMatchObject({
      earned: 0,
      expected: 0,
    });
  });

  it('groups the orders by state and counts what the counselor did themselves', async () => {
    const report = await build().service.report('c1');
    expect(report.orderStates).toEqual({
      COMPLETED: 3,
      RUNNING: 1,
      PENDING: 1,
      HOLD: 1,
      UNSERVED: 1,
      CANCELLED: 2,
    });
    expect(report.actions).toEqual({ held: 1, cancelled: 1, completed: 1 });
  });

  it('counts published reviews only: positive 4★+, negative 2★ or less', async () => {
    const report = await build().service.report('c1');
    expect(report.reviews).toEqual({
      positive: 1,
      neutral: 0,
      negative: 1,
      none: 1,
      average: 3,
    });
  });

  it('a month is the Dhaka calendar month the orders were made in', async () => {
    const { service, prisma } = build();
    await service.report('c1', '2026-12');
    expect(prisma.order.findMany.mock.calls[0][0].where.createdAt).toEqual({
      gte: new Date('2026-11-30T18:00:00Z'),
      lt: new Date('2026-12-31T18:00:00Z'),
    });
  });

  it('the month chips start the month they joined as a counselor, not before', async () => {
    const now = new Date('2026-12-08T06:00:00Z');
    // Joined 28 November (Dhaka): November keeps those two days.
    expect(
      (
        await build(
          'COUNSELOR',
          new Date('2026-11-27T20:00:00Z'),
          null,
        ).service.report('c1', undefined, now)
      ).months,
    ).toEqual(['2026-12', '2026-11']);
    expect(
      (
        await build(
          'COUNSELOR',
          new Date('2026-12-02T06:00:00Z'),
          null,
        ).service.report('c1', undefined, now)
      ).months,
    ).toEqual(['2026-12']);
    // An older order handed to them still has its month.
    expect(
      (
        await build(
          'COUNSELOR',
          new Date('2026-12-02T06:00:00Z'),
          new Date('2026-10-10T06:00:00Z'),
        ).service.report('c1', undefined, now)
      ).months,
    ).toEqual(['2026-12', '2026-11', '2026-10']);
  });

  it('refuses a bad month and anyone who is not a counselor', async () => {
    await expect(
      build().service.report('c1', '2026-13'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(build('PROVIDER').service.report('c1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
