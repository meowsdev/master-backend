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

const CLIENT = {
  id: 'client-user',
  role: 'CLIENT' as const,
  name: 'Rahim',
};
const PARTNER = {
  id: 'partner-user',
  role: 'PARTNER' as const,
  name: 'Karim Service',
};
const SPECIALIST = {
  id: 'specialist-user',
  role: 'SPECIALIST' as const,
  name: 'Jamal',
};
const ADMIN = { id: 'admin-user', role: 'ADMIN' as const, name: 'Admin' };
const OUTSIDER = {
  id: 'someone-else',
  role: 'CLIENT' as const,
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
    partnerId: 'pp1',
    counselorId: 'counselor-user',
    client: { userId: CLIENT.id },
    partner: { userId: PARTNER.id },
    specialist: { userId: SPECIALIST.id },
    bookingDetail: {
      scheduledDate: new Date('2026-12-12T00:00:00.000Z'),
      timeSlot: '10:00 AM - 12:00 PM',
    },
    ...orderOverrides,
  };
  const stored: Record<string, unknown> = {
    id: 'sc1',
    orderId: 'o1',
    requestedById: CLIENT.id,
    approverSide: 'PARTNER',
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

  it("the client's change waits for the partner, with a three-hour clock", async () => {
    const { service, prisma, notifier } = build();
    await service.request(
      'o1',
      {
        scheduledDate: NEXT_DAY,
        timeSlot: NEW_SLOT,
        reason: ' I will not be at home ',
      },
      CLIENT,
    );
    const data = createdWith(prisma);
    expect(data).toMatchObject({
      state: 'PENDING',
      approverSide: 'PARTNER',
      toSlot: NEW_SLOT,
      reason: 'I will not be at home',
    });
    expect((data.autoApproveAt as Date).getTime()).toBeGreaterThan(
      Date.now() + SCHEDULE_AUTO_APPROVE_MS - 60_000,
    );
    // Nothing moves until it is approved.
    expect(prisma.orderBookingDetail.updateMany).not.toHaveBeenCalled();
    expect(noticeOf(notifier)[0].to).toEqual([
      'PARTNER',
      'SPECIALIST',
      'COUNSELOR',
    ]);
    expect(noticeOf(notifier)[0].body).toContain('3 hours');
  });

  it("the partner's and the specialist's change waits for the client", async () => {
    for (const worker of [PARTNER, SPECIALIST]) {
      const { service, prisma, notifier } = build();
      await service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        worker,
      );
      expect(createdWith(prisma)).toMatchObject({
        state: 'PENDING',
        approverSide: 'CLIENT',
      });
      expect(noticeOf(notifier)[0].to).toEqual(['CLIENT', 'COUNSELOR']);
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
      'CLIENT',
      'PARTNER',
      'SPECIALIST',
      'COUNSELOR',
    ]);
  });

  it("a client's change applies at once while no partner has the order", async () => {
    const { service, prisma } = build({
      orderStatus: 'PENDING',
      partnerId: null,
      partner: null,
      specialist: null,
    });
    await service.request(
      'o1',
      { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
      CLIENT,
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
        CLIENT,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.request(
        'o1',
        { scheduledDate: '2020-01-02', timeSlot: NEW_SLOT },
        CLIENT,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.request(
        'o1',
        { scheduledDate: '2026-12-12', timeSlot: '10:00 AM - 12:00 PM' },
        CLIENT,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses once the work has started, or when the order is finished', async () => {
    const arrived = build({ arrivedAt: new Date() });
    await expect(
      arrived.service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        CLIENT,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const done = build({ orderStatus: 'COMPLETED' });
    await expect(
      done.service.request(
        'o1',
        { scheduledDate: NEXT_DAY, timeSlot: NEW_SLOT },
        PARTNER,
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
        CLIENT,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('answering a waiting change', () => {
  it('the partner approves a client’s change and the order moves', async () => {
    const { service, prisma, notifier } = build({}, {});
    await service.respond('sc1', true, undefined, PARTNER);
    expect(answeredWith(prisma)).toMatchObject({
      state: 'APPROVED',
      isAutoApproved: false,
      decidedById: PARTNER.id,
    });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalledWith({
      where: { orderId: 'o1' },
      data: {
        scheduledDate: new Date(`${NEXT_DAY}T00:00:00.000Z`),
        timeSlot: NEW_SLOT,
      },
    });
    expect(noticeOf(notifier)[0].text).toContain('New schedule set');
  });

  it('a turned-down change leaves the visit time as it was', async () => {
    const { service, prisma, notifier } = build({}, {});
    await service.respond('sc1', false, 'I cannot make that time', PARTNER);
    expect(answeredWith(prisma)).toMatchObject({
      state: 'REJECTED',
      decisionNote: 'I cannot make that time',
    });
    expect(prisma.orderBookingDetail.updateMany).not.toHaveBeenCalled();
    expect(noticeOf(notifier)[0].text).toBe(
      'The schedule change request was not accepted',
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
      service.respond('sc1', true, undefined, CLIENT),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a second answer', async () => {
    const { service, prisma } = build({}, {});
    prisma.orderScheduleChange.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.respond('sc1', true, undefined, PARTNER),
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
      decidedByName: 'automatically',
    });
    expect(prisma.orderBookingDetail.updateMany).toHaveBeenCalled();
    expect(noticeOf(notifier)[0].body).toContain('3 hours');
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
 * client is given three days to answer, and staff can still approve it at once.
 */
describe('a digital order: moving the delivery deadline', () => {
  const digital = {
    serviceKind: 'DIGITAL',
    bookingDetail: {
      // Relative, so the deadline it starts from is never the day NEXT_DAY lands on (a fixed date here made
      // these two tests fail once the calendar reached it).
      scheduledDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      timeSlot: '',
    },
  };

  it("the partner's new deadline waits for the client, with a three-day clock", async () => {
    const { service, prisma, notifier } = build(digital);
    const before = Date.now();
    await service.request(
      'o1',
      { scheduledDate: NEXT_DAY, reason: 'some work is still left' },
      PARTNER,
    );
    const data = createdWith(prisma);
    expect(data).toMatchObject({
      toSlot: '',
      approverSide: 'CLIENT',
      state: 'PENDING',
    });
    const waitMs = (data.autoApproveAt as Date).getTime() - before;
    expect(waitMs).toBeGreaterThan(DEADLINE_AUTO_APPROVE_MS - 5000);
    expect(waitMs).toBeLessThan(DEADLINE_AUTO_APPROVE_MS + 5000);
    expect(waitMs).toBeGreaterThan(SCHEDULE_AUTO_APPROVE_MS);
    expect(noticeOf(notifier)[0].body).toContain('3 days');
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
      service.request('o1', { scheduledDate: '2020-01-01' }, PARTNER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a Home & Field order still needs its hour window', async () => {
    const { service } = build();
    await expect(
      service.request('o1', { scheduledDate: NEXT_DAY }, CLIENT),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
