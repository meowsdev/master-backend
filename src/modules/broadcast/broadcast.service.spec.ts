import { BadRequestException } from '@nestjs/common';
import { BroadcastService } from './broadcast.service';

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
  clientProfile: role === 'CLIENT' ? { id: `cp-${id}` } : null,
  partnerProfile:
    role === 'PARTNER'
      ? { id: `pp-${id}`, companyName: null, kyc: { status: 'APPROVED' } }
      : null,
  specialistProfile: role === 'SPECIALIST' ? { id: `tp-${id}` } : null,
  ...extra,
});

function build(
  people = [
    person('c1', 'CLIENT'),
    person('c2', 'CLIENT'),
    person('c3', 'CLIENT'),
  ],
  storedExtra: Record<string, unknown> = {},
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
    message: 'Offer!',
    audienceRole: 'CLIENT',
    verification: 'ALL',
    pickMode: 'ALL',
    topN: null,
    includeIds: [],
    excludeIds: [],
    viaApp: true,
    viaSms: true,
    appSent: 0,
    createdAt: new Date(),
    channel: 'MESSAGE',
    title: null,
    ...storedExtra,
  };
  const prisma = {
    user: { findMany: jest.fn().mockResolvedValue(people) },
    order: {
      groupBy: jest.fn(({ by }: { by: string[] }) =>
        Promise.resolve(
          by[0] === 'clientId'
            ? [
                { clientId: 'cp-c2', _count: { _all: 5 } },
                { clientId: 'cp-c3', _count: { _all: 2 } },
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
    notification: { findMany: jest.fn().mockResolvedValue([]) },
    smsLog: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const events = { publishToUser: jest.fn<void, [string, string, unknown]>() };
  const notifications = { notify: jest.fn().mockResolvedValue({ id: 'n1' }) };
  // The gateway, with enough balance for these three and nothing left out: the money rules have their own tests
  // in broadcast-sms.spec.ts, so these only check that the SMS half is reached and recorded.
  const sms = {
    send: jest
      .fn()
      .mockResolvedValue({ ok: true, sent: 3, failed: 0, skipped: 0 }),
    deliverable: jest.fn((numbers: string[]) => ({
      ok: numbers.map((number) => number.replace('+', '')),
      invalid: 0,
      notInTestList: 0,
    })),
    activeBalance: jest.fn().mockResolvedValue({
      account: 'A',
      balance: 500,
      error: null,
      checkedAt: new Date(),
    }),
  };
  // Who has an open socket. By default nobody is proven online, which is what a worker with no gateway sees.
  const onlineIds = new Set<string>(
    (storedExtra.onlineIds as string[] | undefined) ?? [],
  );
  const presence = {
    isUserOnline: (id: string) => onlineIds.has(id),
    onlineUserIds: (ids: string[]) =>
      new Set(ids.filter((id) => onlineIds.has(id))),
  };
  return {
    prisma,
    tx,
    events,
    notifications,
    presence,
    sms,
    service: new BroadcastService(
      prisma as never,
      notifications as never,
      sms as never,
      events,
      presence,
    ),
  };
}

describe('BroadcastService', () => {
  it('picks the top N by completed orders', async () => {
    const { service } = build();
    const top = await service.resolveRecipients({
      audienceRole: 'CLIENT',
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
      audienceRole: 'CLIENT',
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
        audienceRole: 'CLIENT',
        message: 'hi',
        viaApp: false,
        viaSms: false,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create('admin', {
        audienceRole: 'CLIENT',
        message: 'hi',
        scheduledAt: '2020-01-01T00:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps a scheduled broadcast for later', async () => {
    const { service, prisma } = build();
    const later = new Date(Date.now() + 3600_000).toISOString();
    await service.create('admin', {
      audienceRole: 'CLIENT',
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

  it("writes into each person's Support chat, alerts them, and sends the SMS half", async () => {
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
          smsStatus: 'SENT',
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

  it('sends a NOTIFICATION broadcast to the bell, not the Support chat', async () => {
    const { service, prisma, tx, notifications } = build(undefined, {
      channel: 'NOTIFICATION',
      title: '20% off this week',
      viaSms: false,
    });
    await expect(service.sendDue()).resolves.toBe(1);
    expect(tx.supportMessage.create).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledTimes(3);
    expect(notifications.notify).toHaveBeenCalledWith({
      userId: 'c2',
      type: 'INFO',
      title: '20% off this week',
      body: 'Offer!',
    });
    expect(prisma.broadcast.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        data: expect.objectContaining({ status: 'SENT', appSent: 3 }),
      }),
    );
  });

  it('skips people who already have that notification when a half-sent one resumes', async () => {
    const { service, prisma, notifications } = build(undefined, {
      channel: 'NOTIFICATION',
      title: '20% off this week',
    });
    prisma.notification.findMany.mockResolvedValue([{ userId: 'c2' }]);
    await service.sendDue();
    expect(notifications.notify).toHaveBeenCalledTimes(2);
  });

  it('a notification needs a title', async () => {
    const { service } = build();
    await expect(
      service.create('admin', {
        audienceRole: 'CLIENT',
        channel: 'NOTIFICATION',
        message: 'hi',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('asks for office accounts when the audience is STAFF, and for everyone with EVERYONE', async () => {
    const { service, prisma } = build();
    await service.resolveRecipients({ audienceRole: 'STAFF' });
    expect(prisma.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            {
              role: {
                in: ['ADMIN', 'MANAGER', 'SUPPORT', 'HR', 'COUNSELOR'],
              },
            },
          ]) as unknown,
        },
      }),
    );
    await service.resolveRecipients({ audienceRole: 'EVERYONE' });
    expect(prisma.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            {
              role: {
                in: [
                  'CLIENT',
                  'PARTNER',
                  'SPECIALIST',
                  'ADMIN',
                  'MANAGER',
                  'SUPPORT',
                  'HR',
                  'COUNSELOR',
                ],
              },
            },
          ]) as unknown,
        },
      }),
    );
  });

  it('asks the database for people with no live session when LOGGED_OUT', async () => {
    const { service, prisma } = build();
    await service.resolveRecipients({
      audienceRole: 'CLIENT',
      presence: 'LOGGED_OUT',
    });
    const where = (
      prisma.user.findMany.mock.calls[0] as [{ where: { AND: object[] } }]
    )[0].where;
    expect(JSON.stringify(where.AND)).toContain('refreshTokens');
    expect(JSON.stringify(where.AND)).toContain('none');
  });

  it('keeps only the people with an open socket when ONLINE', async () => {
    const { service } = build(undefined, { onlineIds: ['c1', 'c3'] });
    const rows = await service.resolveRecipients({
      audienceRole: 'CLIENT',
      presence: 'ONLINE',
    });
    expect(rows.map((row) => row.id).sort()).toEqual(['c1', 'c3']);
  });

  it('writes down who was online the moment it was sent', async () => {
    const { service, prisma } = build(undefined, { onlineIds: ['c1', 'c3'] });
    await service.create('admin', {
      audienceRole: 'CLIENT',
      presence: 'ONLINE',
      message: 'Offer!',
    });
    const data = (
      prisma.broadcast.create.mock.calls[0] as [
        { data: Record<string, unknown> },
      ]
    )[0].data;
    expect(data.pickMode).toBe('SELECTED');
    expect((data.includeIds as string[]).sort()).toEqual(['c1', 'c3']);
  });

  it('only cancels one that has not started', async () => {
    const { service, prisma } = build();
    prisma.broadcast.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.cancel('b1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
