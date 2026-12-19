// @nestjs/schedule is ESM-only and cannot be loaded by ts-jest; the cron decorator is not under test.
jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => undefined,
  CronExpression: { EVERY_5_MINUTES: '*/5 * * * *' },
}));
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { followUpStartOf, recordMissIfDue } from './hold-follow-up';
import { HoldFollowUpScheduler } from './hold-follow-up.scheduler';

// 8 Dec 2026, 10:00 in Dhaka.
const NOW = new Date('2026-12-08T04:00:00Z');

const ORDER = {
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  isOnHold: false,
  partnerId: 'pp1',
  client: { user: { id: 'cust' } },
  partner: { user: { id: 'prov' } },
  specialist: { user: { id: 'tech' } },
};

function build(
  order: Record<string, unknown> = ORDER,
  request: Record<string, unknown> | null = null,
) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ ...order, ...data }),
        ),
    },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    orderStatusRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(request),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    activityLog: {
      create: jest.fn(),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return { service: new OrdersService(prisma as never, {} as never), prisma };
}

const partner = { id: 'prov', role: 'PARTNER', name: 'Prov' } as never;
const admin = { id: 'a', role: 'ADMIN', name: 'Admin' } as never;

beforeEach(() =>
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }),
);
afterEach(() => jest.useRealTimers());

describe("a hold's follow-up with the client", () => {
  it('is the slot start, and must not be over already', () => {
    expect(
      followUpStartOf({ date: '2026-12-10', slot: '11:00 AM - 01:00 PM' }, NOW),
    ).toEqual(new Date('2026-12-10T05:00:00Z'));
    // Today's 9-11 slot is still running at 10:00: allowed. Yesterday is not.
    expect(
      followUpStartOf({ date: '2026-12-08', slot: '09:00 AM - 11:00 AM' }, NOW),
    ).toEqual(new Date('2026-12-08T03:00:00Z'));
    expect(() =>
      followUpStartOf({ date: '2026-12-07', slot: '09:00 AM - 11:00 AM' }, NOW),
    ).toThrow(BadRequestException);
  });

  it("goes with the partner's hold request, and on the order (theirs to keep) when an admin approves", async () => {
    const asked = build();
    await asked.service.changeStatus(
      'o1',
      {
        onHold: true,
        reason: 'client travelling',
        followUp: { date: '2026-12-10', slot: '11:00 AM - 01:00 PM' },
      },
      partner,
    );
    expect(
      asked.prisma.orderStatusRequest.create.mock.calls[0][0].data,
    ).toMatchObject({
      onHold: true,
      followUpAt: new Date('2026-12-10T05:00:00Z'),
    });
    expect(asked.prisma.order.update).not.toHaveBeenCalled();

    const request = {
      id: 'r1',
      orderId: 'o1',
      onHold: true,
      toStatus: null,
      reason: 'client travelling',
      clientPaid: null,
      requestedById: 'prov',
      requestedByRole: 'PARTNER',
      requestedByName: 'Prov',
      followUpAt: new Date('2026-12-10T05:00:00Z'),
    };
    const approved = build(ORDER, request);
    await approved.service.approveStatusRequest('r1', admin);
    const followUpWrite = approved.prisma.order.update.mock.calls
      .map((call) => call[0].data)
      .find((data) => 'followUpAt' in data);
    expect(followUpWrite).toEqual({
      followUpAt: new Date('2026-12-10T05:00:00Z'),
      followUpByWorker: true,
    });
  });

  it("is the office's when staff hold directly", async () => {
    const { service, prisma } = build();
    await service.changeStatus(
      'o1',
      {
        onHold: true,
        reason: 'client asked',
        followUp: { date: '2026-12-09', slot: '09:00 AM - 11:00 AM' },
      },
      admin,
    );
    const followUpWrite = prisma.order.update.mock.calls
      .map((call) => call[0].data)
      .find((data) => 'followUpAt' in data);
    expect(followUpWrite).toEqual({
      followUpAt: new Date('2026-12-09T03:00:00Z'),
      followUpByWorker: false,
    });
  });

  it('can be moved by the partner or staff, never the client; a late move still records the miss', async () => {
    const held = {
      ...ORDER,
      isOnHold: true,
      followUpAt: new Date('2026-12-07T03:00:00Z'),
      followUpByWorker: true,
    };
    const { service, prisma } = build(held);
    await service.setHoldFollowUp(
      'o1',
      { date: '2026-12-09', slot: '09:00 AM - 11:00 AM' },
      partner,
    );
    expect(prisma.activityLog.createMany).toHaveBeenCalledWith({
      data: [
        {
          type: 'ORDER_FOLLOW_UP_MISS',
          orderId: 'o1',
          partnerId: 'pp1',
          at: held.followUpAt,
        },
      ],
      skipDuplicates: true,
    });
    expect(prisma.order.update.mock.calls[0][0].data).toEqual({
      followUpAt: new Date('2026-12-09T03:00:00Z'),
      followUpByWorker: true,
    });

    await expect(
      build(held).service.setHoldFollowUp(
        'o1',
        { date: '2026-12-09', slot: '09:00 AM - 11:00 AM' },
        { id: 'cust', role: 'CLIENT' } as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build(ORDER).service.setHoldFollowUp(
        'o1',
        { date: '2026-12-09', slot: '09:00 AM - 11:00 AM' },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("counts a miss only for the partner's own follow-up once its slot is over", async () => {
    const client = {
      activityLog: { create: jest.fn(), createMany: jest.fn() },
    };
    const base = {
      id: 'o1',
      partnerId: 'pp1',
      isOnHold: true,
      orderStatus: 'IN_PROGRESS' as never,
      followUpByWorker: true,
    };
    // Started 09:00, now 10:00: still on time.
    expect(
      await recordMissIfDue(
        client,
        { ...base, followUpAt: new Date('2026-12-08T03:00:00Z') },
        NOW,
      ),
    ).toBe(false);
    // The office's follow-up: not the partner's miss.
    expect(
      await recordMissIfDue(
        client,
        {
          ...base,
          followUpByWorker: false,
          followUpAt: new Date('2026-12-07T03:00:00Z'),
        },
        NOW,
      ),
    ).toBe(false);
    expect(
      await recordMissIfDue(
        client,
        { ...base, followUpAt: new Date('2026-12-07T03:00:00Z') },
        NOW,
      ),
    ).toBe(true);
    expect(client.activityLog.createMany).toHaveBeenCalledTimes(1);
  });

  it('the sweep records the miss and hands the follow-up to the counselor', async () => {
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'o1',
            partnerId: 'pp1',
            isOnHold: true,
            followUpAt: new Date('2026-12-07T03:00:00Z'),
            followUpByWorker: true,
            orderStatus: 'IN_PROGRESS',
          },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      activityLog: {
        create: jest.fn(),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    expect(await new HoldFollowUpScheduler(prisma as never).sweep(NOW)).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'o1',
        followUpAt: new Date('2026-12-07T03:00:00Z'),
        followUpByWorker: true,
      },
      data: { followUpByWorker: false },
    });
  });
});
