import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  DEADLINE_AUTO_APPROVE_MS,
  OrderScheduleChangeService,
  SCHEDULE_AUTO_APPROVE_MS,
} from './order-schedule-change.service';

const CUSTOMER = {
  id: 'customer-user',
  role: 'CUSTOMER' as const,
  name: 'Rahim',
};
const PROVIDER = {
  id: 'provider-user',
  role: 'PROVIDER' as const,
  name: 'Karim Service',
};
const TECHNICIAN = {
  id: 'technician-user',
  role: 'TECHNICIAN' as const,
  name: 'Jamal',
};
const ADMIN = { id: 'admin-user', role: 'ADMIN' as const, name: 'Admin' };
const OUTSIDER = {
  id: 'someone-else',
  role: 'CUSTOMER' as const,
  name: 'Nobody',
};

/** Far enough ahead that the window is never in the past while the test runs. */
const NEXT_DAY = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);
const NEW_SLOT = '03:00 PM - 04:00 PM';

function build(
  orderOverrides: Record<string, unknown> = {},
  pending: Record<string, unknown> | null = null,
) {
  const order = {
    id: 'o1',
    orderStatus: 'IN_PROGRESS',
    arrivedAt: null,
    providerId: 'pp1',
    counselorId: 'counselor-user',
    customer: { userId: CUSTOMER.id },
    provider: { userId: PROVIDER.id },
    technician: { userId: TECHNICIAN.id },
    bookingDetail: {
      scheduledDate: new Date('2026-12-12T00:00:00.000Z'),
      timeSlot: '10:00 AM - 12:00 PM',
    },
    ...orderOverrides,
  };
  const stored: Record<string, unknown> = {
    id: 'sc1',
    orderId: 'o1',
    requestedById: CUSTOMER.id,
    approverSide: 'PROVIDER',
    state: 'PENDING',
    toDate: new Date(`${NEXT_DAY}T00:00:00.000Z`),
    toSlot: NEW_SLOT,
    ...(pending ?? {}),
  };
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    orderBookingDetail: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    orderScheduleChange: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(pending ? stored : null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'sc1', ...data }),
        ),
    },
  };
  const notifier = {
    notifyOrder: jest.fn().mockResolvedValue(undefined),
    notifyUsers: jest.fn(),
    notifyOthers: jest.fn(),
  };
  return {
    service: new OrderScheduleChangeService(prisma as never, notifier as never),
    prisma,
    notifier,
    order,
  };
}

const createdWith = (prisma: { orderScheduleChange: { create: jest.Mock } }) =>
  (
    prisma.orderScheduleChange.create.mock.calls[0] as [
      { data: Record<string, unknown> },
    ]
  )[0].data;
const answeredWith = (prisma: {
  orderScheduleChange: { updateMany: jest.Mock };
}) =>
  (
    prisma.orderScheduleChange.updateMany.mock.calls[0] as [
      { data: Record<string, unknown> },
    ]
  )[0].data;
const noticeOf = (notifier: { notifyOrder: jest.Mock }) =>
  notifier.notifyOrder.mock.calls.map(
    ([, notice]: [
      string,
      { to: string[]; text: string; body?: string | null },
    ]) => notice,
  );

describe('asking for a new visit time', () => {
  it('offers the hour windows, 8 AM to 8 PM', () => {
    const { service } = build();
    const { hourSlots } = service.options();
    expect(hourSlots).toHaveLength(12);
    expect(hourSlots[0]).toBe('08:00 AM - 09:00 AM');
    expect(hourSlots.at(-1)).toBe('07:00 PM - 08:00 PM');
  });

  it("the customer's change waits for the provider, with a three-hour clock", async () => {
    const { service, prisma, notifier } = build();
    await service.request(
      'o1',
      {
        scheduledDate: NEXT_DAY,
        timeSlot: NEW_SLOT,
        reason: ' বাসায় থাকব না ',
      },
      CUSTOMER,
    );
    const data = createdWith(prisma);
    expect(data).toMatchObject({
      state: 'PENDING',
      approverSide: 'PROVIDER',
      toSlot: NEW_SLOT,
      reason: 'বাসায় থাকব না',
    });
    expect((data.autoApproveAt as Date).getTime()).toBeGreaterThan(
      Date.now() + SCHEDULE_AUTO_APPROVE_MS - 60_000,
    );
    // Nothing moves until it is approved.
    expect(prisma.orderBookingDetail.updateMany).not.toHaveBeenCalled();
    expect(noticeOf(notifier)[0].to).toEqual([
      'PROVIDER',
      'TECHNICIAN',
      'COUNSELOR',
    ]);
    expect(noticeOf(notifier)[0].body).toContain('৩ ঘণ্টা');
  });

  it("the provider's and the technician's change waits for the customer", async () => {
    for (const worker of [PROVIDER, TECHNICIAN]) {
      const { service, prisma, notifier } = build();
      await service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        worker,
      );
      expect(createdWith(prisma)).toMatchObject({
        state: 'PENDING',
        approverSide: 'CUSTOMER',
      });
      expect(noticeOf(notifier)[0].to).toEqual(['CUSTOMER', 'COUNSELOR']);
    }
  });

  it('staff change it straight away, and everyone is told', async () => {
    const { service, prisma, notifier } = build();
    await service.request(
      'o1',
      { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
      ADMIN,
    );
    expect(createdWith(prisma)).toMatchObject({
      state: 'APPROVED',
      approverSide: null,
      autoApproveAt: null,
    });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalledWith({
      where: { orderId: 'o1' },
      data: {
        scheduledDate: new Date(`${NEXT_DAY}T00:00:00.000Z`),
        timeSlot: NEW_SLOT,
      },
    });
    expect(noticeOf(notifier)[0].to).toEqual([
      'CUSTOMER',
      'PROVIDER',
      'TECHNICIAN',
      'COUNSELOR',
    ]);
  });

  it("a customer's change applies at once while no provider has the order", async () => {
    const { service, prisma } = build({
      orderStatus: 'PENDING',
      providerId: null,
      provider: null,
      technician: null,
    });
    await service.request(
      'o1',
      { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
      CUSTOMER,
    );
    expect(createdWith(prisma)).toMatchObject({ state: 'APPROVED' });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalled();
  });

  it('refuses someone who is not on the order', async () => {
    const { service } = build();
    await expect(
      service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        OUTSIDER,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a time that is not one of the windows, a past time and the same time again', async () => {
    const { service } = build();
    await expect(
      service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: '03:17 PM' },
        CUSTOMER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.request(
        'o1',
        { scheduledDate: '2020-01-02', timeSlot: NEW_SLOT },
        CUSTOMER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.request(
        'o1',
        { scheduledDate: '2026-12-12', timeSlot: '10:00 AM - 12:00 PM' },
        CUSTOMER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses once the work has started, or when the order is finished', async () => {
    const arrived = build({ arrivedAt: new Date() });
    await expect(
      arrived.service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        CUSTOMER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const done = build({ orderStatus: 'COMPLETED' });
    await expect(
      done.service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        PROVIDER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets only one change wait at a time', async () => {
    const { service, prisma } = build();
    prisma.orderScheduleChange.findFirst.mockResolvedValue({ id: 'sc0' });
    await expect(
      service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        CUSTOMER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('answering a waiting change', () => {
  it('the provider approves a customer’s change and the order moves', async () => {
    const { service, prisma, notifier } = build({}, {});
    await service.respond('sc1', true, undefined, PROVIDER);
    expect(answeredWith(prisma)).toMatchObject({
      state: 'APPROVED',
      isAutoApproved: false,
      decidedById: PROVIDER.id,
    });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalledWith({
      where: { orderId: 'o1' },
      data: {
        scheduledDate: new Date(`${NEXT_DAY}T00:00:00.000Z`),
        timeSlot: NEW_SLOT,
      },
    });
    expect(noticeOf(notifier)[0].text).toContain('নতুন শিডিউল ঠিক হয়েছে');
  });

  it('a turned-down change leaves the visit time as it was', async () => {
    const { service, prisma, notifier } = build({}, {});
    await service.respond('sc1', false, 'ওই সময়ে পারব না', PROVIDER);
    expect(answeredWith(prisma)).toMatchObject({
      state: 'REJECTED',
      decisionNote: 'ওই সময়ে পারব না',
    });
    expect(prisma.orderBookingDetail.updateMany).not.toHaveBeenCalled();
    expect(noticeOf(notifier)[0].text).toBe(
      'শিডিউল বদলের অনুরোধ গ্রহণ করা হয়নি',
    );
  });

  it('staff may answer either side’s change', async () => {
    const { service, prisma } = build({}, {});
    await service.respond('sc1', true, undefined, ADMIN);
    expect(answeredWith(prisma)).toMatchObject({
      state: 'APPROVED',
      decidedById: ADMIN.id,
    });
  });

  it('the side that asked cannot approve its own change', async () => {
    const { service } = build({}, {});
    await expect(
      service.respond('sc1', true, undefined, CUSTOMER),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a second answer', async () => {
    const { service, prisma } = build({}, {});
    prisma.orderScheduleChange.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.respond('sc1', true, undefined, PROVIDER),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('the three-hour clock', () => {
  it('approves what nobody answered', async () => {
    const { service, prisma, notifier } = build({}, {});
    prisma.orderScheduleChange.findMany.mockResolvedValue([{ id: 'sc1' }]);
    await expect(service.autoApproveDue()).resolves.toBe(1);
    expect(answeredWith(prisma)).toMatchObject({
      state: 'APPROVED',
      isAutoApproved: true,
      decidedByName: 'নিজে থেকেই',
    });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalled();
    expect(noticeOf(notifier)[0].body).toContain('৩ ঘণ্টা');
  });

  it('turns down what can no longer be applied, instead of rewriting a finished visit', async () => {
    const { service, prisma } = build({ orderStatus: 'COMPLETED' }, {});
    prisma.orderScheduleChange.findMany.mockResolvedValue([{ id: 'sc1' }]);
    await service.autoApproveDue();
    expect(answeredWith(prisma)).toMatchObject({ state: 'REJECTED' });
    expect(prisma.orderBookingDetail.updateMany).not.toHaveBeenCalled();
  });
});


/*
 * A digital order moves its delivery deadline, not a visit hour (owner, 2026-12-12): no time window is sent, the
 * customer is given three days to answer, and staff can still approve it at once.
 */
describe('a digital order: moving the delivery deadline', () => {
  const digital = {
    serviceKind: 'DIGITAL',
    bookingDetail: {
      scheduledDate: new Date('2026-12-20T00:00:00.000Z'),
      timeSlot: '',
    },
  };

  it("the provider's new deadline waits for the customer, with a three-day clock", async () => {
    const { service, prisma, notifier } = build(digital);
    const before = Date.now();
    await service.request(
      'o1',
      { scheduledDate: NEXT_DAY, reason: 'আরও কিছু কাজ বাকি' },
      PROVIDER,
    );
    const data = createdWith(prisma);
    expect(data).toMatchObject({
      toSlot: '',
      approverSide: 'CUSTOMER',
      state: 'PENDING',
    });
    const waitMs = (data.autoApproveAt as Date).getTime() - before;
    expect(waitMs).toBeGreaterThan(DEADLINE_AUTO_APPROVE_MS - 5000);
    expect(waitMs).toBeLessThan(DEADLINE_AUTO_APPROVE_MS + 5000);
    expect(waitMs).toBeGreaterThan(SCHEDULE_AUTO_APPROVE_MS);
    expect(noticeOf(notifier)[0].body).toContain('৩ দিনের');
  });

  it('an admin moves it at once, and the order carries the new deadline', async () => {
    const { service, prisma } = build(digital);
    await service.request('o1', { scheduledDate: NEXT_DAY }, ADMIN);
    expect(createdWith(prisma)).toMatchObject({ state: 'APPROVED' });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalled();
  });

  it('refuses a deadline that has already gone by', async () => {
    const { service } = build(digital);
    await expect(
      service.request('o1', { scheduledDate: '2020-01-01' }, PROVIDER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a Home & Field order still needs its hour window', async () => {
    const { service } = build();
    await expect(
      service.request('o1', { scheduledDate: NEXT_DAY }, CUSTOMER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
