import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  OrderStatus,
  PriceUnit,
  TimeExtensionKind,
  UserRole,
} from '@prisma/client';
import { OrderTimingService } from './order-timing.service';

const partner = { id: 'u-partner', role: UserRole.PARTNER };
const client = { id: 'u-client', role: UserRole.CLIENT };
const stranger = { id: 'u-other', role: UserRole.PARTNER };

// Now: 3 June, 12:00 noon Dhaka (06:00 UTC). The order's slot is 11 AM - 1 PM, so arrival is due in an hour.
const NOW = new Date('2026-06-03T06:00:00.000Z');
beforeEach(() =>
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  }),
);
afterEach(() => jest.useRealTimers());

const notifier = { notifyOrder: jest.fn(), notifyOthers: jest.fn() };

function loadedOrder(over: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    referenceCode: 'A1B2C3',
    partnerId: 'p1',
    isTimed: true,
    orderStatus: OrderStatus.IN_PROGRESS,
    acceptedAt: new Date('2026-06-01T06:00:00.000Z'),
    completedAt: null,
    isOnHold: false,
    heldAt: null,
    arrivedAt: null,
    workMinutes: null,
    arrivalShiftMin: 0,
    workShiftMin: 0,
    arrivalDisputedAt: null,
    arrivalDisputeConfirmed: null,
    bookingDetail: {
      scheduledDate: new Date('2026-06-03T00:00:00.000Z'),
      timeSlot: '11:00 AM - 01:00 PM',
    },
    items: [
      {
        durationSnapshot: 180,
        quantity: 1,
        priceUnitSnapshot: PriceUnit.FIXED,
      },
    ],
    partner: { userId: partner.id },
    specialist: null,
    client: { userId: client.id },
    ...over,
  };
}

function build(
  order = loadedOrder(),
  extensions: Array<{ status: string }> = [],
) {
  const tx = {
    order: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    orderStatusLog: { create: jest.fn() },
    orderTimeExtension: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'e1' }),
    },
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn(),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'Karim' }) },
    orderTimeExtension: {
      findMany: jest.fn().mockResolvedValue(extensions),
      findUnique: jest.fn().mockResolvedValue({
        id: 'e1',
        orderId: 'o1',
        kind: TimeExtensionKind.ARRIVAL,
        minutes: 60,
      }),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)),
    },
    $transaction: jest
      .fn()
      .mockImplementation((work: (client: typeof tx) => unknown) => work(tx)),
  };
  return {
    service: new OrderTimingService(prisma as never, notifier as never),
    prisma,
    tx,
  };
}

describe('OrderTimingService.markArrived', () => {
  it('starts the work clock with the order lines time, and logs it', async () => {
    const { service, tx } = build();
    const timing = await service.markArrived('o1', partner);
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', arrivedAt: null },
      data: { arrivedAt: expect.any(Date), workMinutes: 180 },
    });
    expect(tx.orderStatusLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reason: 'Arrived, work started',
        changedByName: 'Karim',
      }),
    });
    expect(timing?.phase).toBe('WORKING');
  });

  it('is only for the partner or specialist of the order', async () => {
    await expect(
      build().service.markArrived('o1', stranger),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses while on hold', async () => {
    const { service } = build(
      loadedOrder({ isOnHold: true, heldAt: new Date() }),
    );
    await expect(service.markArrived('o1', partner)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('OrderTimingService.requestExtension', () => {
  const ask = {
    kind: TimeExtensionKind.ARRIVAL,
    minutes: 120,
    reason: 'Traffic jam on the road',
  };

  it('sends a request that is accepted on its own if the client does not answer', async () => {
    const { service, prisma } = build();
    await service.requestExtension('o1', ask, partner);
    expect(prisma.orderTimeExtension.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'o1',
        kind: 'ARRIVAL',
        minutes: 120,
        requestedByName: 'Karim',
        autoAcceptAt: expect.any(Date),
      }),
    });
  });

  it('refuses after the deadline has passed', async () => {
    // A slot that ended yesterday.
    const { service } = build(
      loadedOrder({
        bookingDetail: {
          scheduledDate: new Date('2026-06-02T00:00:00.000Z'),
          timeSlot: '11:00 AM - 01:00 PM',
        },
      }),
    );
    await expect(service.requestExtension('o1', ask, partner)).rejects.toThrow(
      'deadline has already passed',
    );
  });

  it('allows at most two per kind, and one waiting at a time', async () => {
    await expect(
      build(loadedOrder(), [
        { status: 'DECLINED' },
        { status: 'ACCEPTED' },
      ]).service.requestExtension('o1', ask, partner),
    ).rejects.toThrow('at most 2');
    await expect(
      build(loadedOrder(), [{ status: 'PENDING' }]).service.requestExtension(
        'o1',
        ask,
        partner,
      ),
    ).rejects.toThrow('not answered');
  });

  it('asks for work time only after arriving', async () => {
    await expect(
      build().service.requestExtension(
        'o1',
        { ...ask, kind: TimeExtensionKind.WORK },
        partner,
      ),
    ).rejects.toThrow('Mark arrival first');
  });

  it('refuses a phone number in the reason (the client reads it)', async () => {
    await expect(
      build().service.requestExtension(
        'o1',
        { ...ask, reason: 'call 01712345678' },
        partner,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('OrderTimingService.respondExtension', () => {
  it('moves the deadline when the client accepts', async () => {
    const { service, tx } = build();
    await service.respondExtension('e1', true, client);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { arrivalShiftMin: { increment: 60 } },
    });
  });

  it('changes nothing when declined', async () => {
    const { service, tx } = build();
    await service.respondExtension('e1', false, client);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('is not for the partner', async () => {
    await expect(
      build().service.respondExtension('e1', true, partner),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('OrderTimingService.disputeArrival', () => {
  it('only the client, and only after arrival was marked', async () => {
    await expect(build().service.disputeArrival('o1', client)).rejects.toThrow(
      'not been marked',
    );
    await expect(
      build(loadedOrder({ arrivedAt: new Date() })).service.disputeArrival(
        'o1',
        partner,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const { service, prisma } = build(loadedOrder({ arrivedAt: new Date() }));
    await service.disputeArrival('o1', client);
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: {
        arrivalDisputedAt: expect.any(Date),
        arrivalDisputeConfirmed: null,
      },
    });
  });
});
