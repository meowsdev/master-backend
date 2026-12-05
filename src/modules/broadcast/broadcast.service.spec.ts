import { BadRequestException } from '@nestjs/common';
import { BroadcastService, SMS_NO_GATEWAY } from './broadcast.service';

const person = (
  id: string,
  role: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  name: id,
  role,
  mobileNumber: `+8801${id}`,
  profilePhoto: null,
  isVerified: true,
  customerProfile: role === 'CUSTOMER' ? { id: `cp-${id}` } : null,
  providerProfile:
    role === 'PROVIDER'
      ? { id: `pp-${id}`, companyName: null, kyc: { status: 'APPROVED' } }
      : null,
  technicianProfile: role === 'TECHNICIAN' ? { id: `tp-${id}` } : null,
  ...extra,
});

function build(
  people = [
    person('c1', 'CUSTOMER'),
    person('c2', 'CUSTOMER'),
    person('c3', 'CUSTOMER'),
  ],
) {
  let messageNo = 0;
  const tx = {
    supportThread: {
      upsert: jest.fn(({ where }: { where: { memberId: string } }) =>
        Promise.resolve({ id: `t-${where.memberId}` }),
      ),
    },
    supportMessage: {
      create: jest.fn(() =>
        Promise.resolve({ id: `m${++messageNo}`, createdAt: new Date() }),
      ),
    },
  };
  const stored = {
    id: 'b1',
    createdById: 'admin',
    message: 'অফার!',
    audienceRole: 'CUSTOMER',
    verification: 'ALL',
    pickMode: 'ALL',
    topN: null,
    includeIds: [],
    excludeIds: [],
    viaApp: true,
    viaSms: true,
    appSent: 0,
    createdAt: new Date(),
  };
  const prisma = {
    user: { findMany: jest.fn().mockResolvedValue(people) },
    order: {
      groupBy: jest.fn(({ by }: { by: string[] }) =>
        Promise.resolve(
          by[0] === 'customerId'
            ? [
                { customerId: 'cp-c2', _count: { _all: 5 } },
                { customerId: 'cp-c3', _count: { _all: 2 } },
              ]
            : [],
        ),
      ),
    },
    broadcast: {
      create: jest.fn(({ data }: { data: object }) =>
        Promise.resolve({ id: 'b1', ...data }),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(stored),
      findUnique: jest.fn().mockResolvedValue({ id: 'b1' }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([{ id: 'b1' }]),
    },
    supportMessage: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const events = { publishToUser: jest.fn<void, [string, string, unknown]>() };
  return {
    prisma,
    tx,
    events,
    service: new BroadcastService(prisma as never, events),
  };
}

describe('BroadcastService', () => {
  it('picks the top N by completed orders', async () => {
    const { service } = build();
    const top = await service.resolveRecipients({
      audienceRole: 'CUSTOMER',
      pickMode: 'TOP',
      topN: 2,
    });
    expect(top.map((row) => [row.id, row.completedOrders])).toEqual([
      ['c2', 5],
      ['c3', 2],
    ]);
  });

  it('sends only to the hand-picked people, minus the excluded', async () => {
    const { service } = build();
    const rows = await service.resolveRecipients({
      audienceRole: 'CUSTOMER',
      pickMode: 'SELECTED',
      includeIds: ['c1', 'c3'],
      excludeIds: ['c3'],
    });
    expect(rows.map((row) => row.id)).toEqual(['c1']);
  });

  it('never includes banned people and filters verification by role', async () => {
    const { service, prisma } = build();
    await service.resolveRecipients({
      audienceRole: 'ALL',
      verification: 'VERIFIED',
    });
    const where = (
      prisma.user.findMany.mock.calls[0] as [{ where: { AND: object[] } }]
    )[0].where;
    expect(where.AND).toContainEqual({ status: { not: 'BANNED' } });
    expect(JSON.stringify(where.AND)).toContain('"kyc":{"status":"APPROVED"}');
  });

  it('refuses a broadcast without a channel or in the past', async () => {
    const { service } = build();
    await expect(
      service.create('admin', {
        audienceRole: 'CUSTOMER',
        message: 'hi',
        viaApp: false,
        viaSms: false,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create('admin', {
        audienceRole: 'CUSTOMER',
        message: 'hi',
        scheduledAt: '2020-01-01T00:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps a scheduled broadcast for later', async () => {
    const { service, prisma } = build();
    const later = new Date(Date.now() + 3600_000).toISOString();
    await service.create('admin', {
      audienceRole: 'CUSTOMER',
      message: 'hi',
      scheduledAt: later,
    });
    expect(prisma.broadcast.create).toHaveBeenCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        data: expect.objectContaining({ recipientCount: 3 }),
      }),
    );
    expect(prisma.broadcast.updateMany).not.toHaveBeenCalled();
  });

  it("writes into each person's Support chat, alerts them, and marks SMS as waiting for a gateway", async () => {
    const { service, prisma, tx, events } = build();
    await expect(service.sendDue()).resolves.toBe(1);
    expect(tx.supportMessage.create).toHaveBeenCalledTimes(3);
    expect(
      events.publishToUser.mock.calls.map((call) => [call[0], call[1]]),
    ).toEqual([
      ['c2', 'supportNotification'],
      ['c3', 'supportNotification'],
      ['c1', 'supportNotification'],
    ]);
    expect(prisma.broadcast.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        data: expect.objectContaining({
          status: 'SENT',
          appSent: 3,
          smsStatus: SMS_NO_GATEWAY,
        }),
      }),
    );
  });

  it('skips people who already got it when a half-sent broadcast resumes', async () => {
    const { service, prisma, tx } = build();
    prisma.supportMessage.findMany.mockResolvedValue([
      { thread: { memberId: 'c2' } },
    ]);
    await service.sendDue();
    expect(tx.supportMessage.create).toHaveBeenCalledTimes(2);
  });

  it('does nothing when another run already took it', async () => {
    const { service, prisma, tx } = build();
    prisma.broadcast.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.sendDue()).resolves.toBe(0);
    expect(tx.supportMessage.create).not.toHaveBeenCalled();
  });

  it('only cancels one that has not started', async () => {
    const { service, prisma } = build();
    prisma.broadcast.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.cancel('b1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
