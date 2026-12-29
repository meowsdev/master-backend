import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  SUPPORT_LOCK_IDLE_MS,
  SupportChatService,
  supportMessagePreview,
} from './support-chat.service';

const thread = { id: 't1', memberId: 'member-1' };

function build() {
  const prisma = {
    supportThread: {
      findUnique: jest.fn().mockResolvedValue(thread),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    supportMessage: {
      create: jest
        .fn()
        .mockResolvedValue({ id: 'm1', text: 'hi', createdAt: new Date() }),
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'a',
          text: 'from member',
          createdAt: new Date(),
          senderId: 'member-1',
        },
        {
          id: 'b',
          text: 'from staff',
          createdAt: new Date(),
          senderId: 'admin-1',
        },
      ]),
    },
    user: { findUnique: jest.fn() },
  };
  return { prisma, service: new SupportChatService(prisma as never) };
}

describe('SupportChatService', () => {
  it('lets a member read only their own thread', async () => {
    const { service } = build();
    await expect(
      service.getMessages({ id: 'someone-else', role: 'CLIENT' }, 't1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.getMessages({ id: 'member-1', role: 'CLIENT' }, 't1'),
    ).resolves.toHaveLength(2);
  });

  it('lets any staff role read any thread and marks who wrote what without naming staff', async () => {
    const { service } = build();
    const messages = await service.getMessages(
      { id: 'manager-9', role: 'MANAGER' },
      't1',
    );
    expect(messages.map((message) => message.fromSupport)).toEqual([
      false,
      true,
    ]);
    expect(messages[1]).not.toHaveProperty('senderId');
  });

  it('pages: newest `limit` first, returned oldest first; older than `before`; unpaged call unchanged', async () => {
    const { prisma, service } = build();
    prisma.supportMessage.findMany.mockResolvedValueOnce([
      { id: 'b', text: 'newer', createdAt: new Date(2), senderId: 'admin-1' },
      { id: 'a', text: 'older', createdAt: new Date(1), senderId: 'member-1' },
    ]);
    const page = await service.getMessages(
      { id: 'member-1', role: 'CLIENT' },
      't1',
      { limit: 2 },
    );
    expect(page.map((message) => message.id)).toEqual(['a', 'b']);
    expect(prisma.supportMessage.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        take: 2,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );

    (prisma.supportMessage as Record<string, jest.Mock>).findFirst = jest
      .fn()
      .mockResolvedValue({ id: 'a', createdAt: new Date(1) });
    await service.getMessages({ id: 'member-1', role: 'CLIENT' }, 't1', {
      limit: 2,
      before: 'a',
    });
    expect(prisma.supportMessage.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { createdAt: { lt: new Date(1) } },
            { createdAt: new Date(1), id: { lt: 'a' } },
          ],
        }),
      }),
    );

    (
      prisma.supportMessage as Record<string, jest.Mock>
    ).findFirst.mockResolvedValueOnce(null);
    await expect(
      service.getMessages({ id: 'member-1', role: 'CLIENT' }, 't1', {
        limit: 2,
        before: 'gone',
      }),
    ).resolves.toEqual([]);

    await service.getMessages({ id: 'member-1', role: 'CLIENT' }, 't1');
    expect(prisma.supportMessage.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'asc' }, take: 500 }),
    );
  });

  it('keeps the directory and thread opening for staff', async () => {
    const { service } = build();
    await expect(
      service.listDirectory({ id: 'u', role: 'PARTNER' }, 'CLIENT'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.openThreadForStaff({ id: 'u', role: 'CLIENT' }, 'x'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("shows each partner's verification, and clients and specialists who sent one, in the partners list", async () => {
    const { service, prisma } = build();
    const sentAt = new Date('2026-11-30T10:00:00Z');
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'p1',
        role: 'PARTNER',
        partnerProfile: { kyc: { status: 'APPROVED', submittedAt: sentAt } },
        supportThread: null,
      },
      {
        id: 'p2',
        role: 'PARTNER',
        partnerProfile: { kyc: { status: 'PENDING', submittedAt: sentAt } },
        supportThread: null,
      },
      {
        id: 'p3',
        role: 'PARTNER',
        partnerProfile: { kyc: { status: 'PENDING', submittedAt: null } },
        supportThread: null,
      },
      { id: 'p4', role: 'PARTNER', partnerProfile: null, supportThread: null },
      {
        id: 'p5',
        role: 'PARTNER',
        partnerProfile: { kyc: { status: 'REJECTED', submittedAt: sentAt } },
        supportThread: null,
      },
      // A specialist switching over: still a specialist, their request belongs in this list (owner, 2026-12-17).
      {
        id: 's1',
        role: 'SPECIALIST',
        partnerProfile: { kyc: { status: 'PENDING', submittedAt: sentAt } },
        supportThread: null,
      },
    ]);
    (prisma.user as Record<string, jest.Mock>).findMany = findMany;
    const rows = await service.listDirectory(
      { id: 'a', role: 'ADMIN' },
      'PARTNER',
    );
    expect(
      rows.map((row) => (row as { kycStatus?: string }).kycStatus),
    ).toEqual([
      'APPROVED',
      'REQUEST',
      'NOT_SENT',
      'NOT_SENT',
      'REJECTED',
      'REQUEST',
    ]);
    expect(rows[0]).not.toHaveProperty('partnerProfile');
    const where = (
      findMany.mock.calls[0] as [{ where: { AND: { OR?: unknown[] }[] } }]
    )[0].where;
    // A sent verification is listed whichever side they are sitting on, so an admin can find it and approve it.
    expect(where.AND[0].OR).toContainEqual({
      partnerProfile: {
        kyc: { status: 'PENDING', submittedAt: { not: null } },
      },
    });
    /*
     * A partner side is owned, not sat on (owner, 2026-12-29): an approved partner stays in this list while they
     * look at their client side, instead of vanishing from it the moment they switch.
     */
    expect(where.AND[0].OR).toContainEqual({
      partnerProfile: { kyc: { status: 'APPROVED' } },
    });
  });

  it('keeps the partners list to partners (and requests) when searching, so a client number is not listed there', async () => {
    const { service, prisma } = build();
    const findMany = jest.fn().mockResolvedValue([]);
    (prisma.user as Record<string, jest.Mock>).findMany = findMany;
    await service.listDirectory(
      { id: 'a', role: 'ADMIN' },
      'PARTNER',
      '01704347965',
    );
    const where = (
      findMany.mock.calls[0] as [
        { where: { OR?: unknown; AND: { OR: unknown[] }[] } },
      ]
    )[0].where;
    expect(where.OR).toBeUndefined();
    expect(where.AND).toHaveLength(2);
    expect(where.AND[0].OR).toContainEqual({ role: { in: ['PARTNER'] } });
    expect(where.AND[1].OR).toContainEqual({
      mobileNumber: { contains: '01704347965' },
    });
  });

  it('keeps the clients list without verification fields', async () => {
    const { service, prisma } = build();
    (prisma.user as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([
        { id: 'c1', role: 'CLIENT', partnerProfile: null, supportThread: null },
      ]);
    const rows = await service.listDirectory(
      { id: 'a', role: 'ADMIN' },
      'CLIENT',
    );
    expect(rows[0]).not.toHaveProperty('kycStatus');
  });

  it('only lets staff open a thread with a partner or client', async () => {
    const { service, prisma } = build();
    prisma.user.findUnique.mockResolvedValue({ id: 'x', role: 'ADMIN' });
    await expect(
      service.openThreadForStaff({ id: 'admin-1', role: 'ADMIN' }, 'x'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks phone numbers from members but not from staff', async () => {
    const { service, prisma } = build();
    await expect(
      service.sendMessage(
        { id: 'member-1', role: 'PARTNER' },
        't1',
        'call 01711111111',
      ),
    ).rejects.toThrow();
    await expect(
      service.sendMessage(
        { id: 'admin-1', role: 'ADMIN' },
        't1',
        'call 01711111111',
      ),
    ).resolves.toMatchObject({ fromSupport: true });
    expect(prisma.supportMessage.create).toHaveBeenCalledTimes(1);
  });

  it('sends voice, photo and PDF messages only from our own upload folders', async () => {
    const { service, prisma } = build();
    const member = { id: 'member-1', role: 'PARTNER' };
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    await service.sendMessage(member, 't1', {
      type: 'AUDIO',
      fileUrl: `/uploads/voice-messages/${uuid}.webm?d=5`,
    });
    await service.sendMessage(member, 't1', {
      type: 'IMAGE',
      fileUrl: `/uploads/chat-images/${uuid}.jpg`,
      text: 'bill',
    });
    await service.sendMessage(member, 't1', {
      type: 'FILE',
      fileUrl: `/uploads/chat-documents/${uuid}.pdf`,
      text: 'invoice.pdf',
    });
    expect(
      (
        prisma.supportMessage.create.mock.calls as Array<[{ data: unknown }]>
      ).map((call) => call[0].data),
    ).toEqual([
      expect.objectContaining({
        type: 'AUDIO',
        text: '',
        fileUrl: `/uploads/voice-messages/${uuid}.webm?d=5`,
      }),
      expect.objectContaining({ type: 'IMAGE', text: 'bill' }),
      expect.objectContaining({ type: 'FILE', text: 'invoice.pdf' }),
    ]);
    await expect(
      service.sendMessage(member, 't1', {
        type: 'FILE',
        fileUrl: 'https://evil.example/x.pdf',
      }),
    ).rejects.toThrow();
    await expect(
      service.sendMessage(member, 't1', {
        type: 'IMAGE',
        fileUrl: `/uploads/chat-documents/${uuid}.pdf`,
      }),
    ).rejects.toThrow();
    await expect(
      service.sendMessage(member, 't1', { type: 'AUDIO' }),
    ).rejects.toThrow();
    await expect(
      service.sendMessage(member, 't1', { text: '  ' }),
    ).rejects.toThrow();
    expect(prisma.supportMessage.create).toHaveBeenCalledTimes(3);
  });

  it('shows what kind of file a message is in previews', () => {
    expect(supportMessagePreview({ text: '', type: 'AUDIO' })).toBe(
      '🎤 Voice message',
    );
    expect(supportMessagePreview({ text: '', type: 'IMAGE' })).toBe('📷 Photo');
    expect(supportMessagePreview({ text: 'a.pdf', type: 'FILE' })).toBe(
      '📄 a.pdf',
    );
    expect(supportMessagePreview({ text: 'hello', type: 'TEXT' })).toBe(
      'hello',
    );
  });

  it('keeps support chat away from counselors', async () => {
    const { service } = build();
    await expect(
      service.getMine({ id: 'c', role: 'COUNSELOR' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('SupportChatService live alerts', () => {
  function buildWithEvents() {
    const { prisma } = build();
    (prisma.user as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'admin-1' }, { id: 'support-2' }]);
    prisma.user.findUnique = jest
      .fn()
      .mockResolvedValue({ name: 'Rahim', role: 'PARTNER' });
    const events = {
      publishToUser: jest.fn<void, [string, string, unknown]>(),
    };
    return {
      prisma,
      events,
      service: new SupportChatService(prisma as never, events),
    };
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('alerts every support staff member when a member writes, never the member', async () => {
    const { service, events } = buildWithEvents();
    await service.sendMessage(
      { id: 'member-1', role: 'PARTNER' },
      't1',
      'hello',
    );
    await flush();
    const alerts = events.publishToUser.mock.calls.filter(
      (call) => call[1] === 'supportNotification',
    );
    expect(alerts.map((call) => call[0])).toEqual(['admin-1', 'support-2']);
    expect(alerts[0][2]).toMatchObject({
      threadId: 't1',
      fromSupport: false,
      memberId: 'member-1',
      memberName: 'Rahim',
      memberRole: 'PARTNER',
    });
  });

  it('alerts only the member when staff write, and tells other staff quietly', async () => {
    const { service, events } = buildWithEvents();
    await service.sendMessage({ id: 'admin-1', role: 'ADMIN' }, 't1', 'hi');
    await flush();
    const alerts = events.publishToUser.mock.calls.filter(
      (call) => call[1] === 'supportNotification',
    );
    expect(alerts.map((call) => call[0])).toEqual(['member-1']);
    expect(alerts[0][2]).not.toHaveProperty('memberName');
    expect(
      events.publishToUser.mock.calls.filter(
        (call) => call[1] === 'supportUpdated',
      ),
    ).toHaveLength(2);
  });

  it('keeps the message saved when the alert fails', async () => {
    const { service, prisma } = buildWithEvents();
    (prisma.user as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockRejectedValue(new Error('db down'));
    await expect(
      service.sendMessage({ id: 'member-1', role: 'PARTNER' }, 't1', 'hello'),
    ).resolves.toMatchObject({ id: 'm1' });
    await flush();
  });

  it('counts unread member messages per list for staff only', async () => {
    const { service, prisma } = buildWithEvents();
    (prisma as Record<string, unknown>).$queryRaw = jest
      .fn()
      .mockResolvedValue([
        { role: 'PARTNER', count: 3 },
        { role: 'CLIENT', count: 2 },
      ]);
    await expect(
      service.unreadForStaff({ id: 'a', role: 'ADMIN' }),
    ).resolves.toEqual({ PARTNER: 3, SPECIALIST: 0, CLIENT: 2, total: 5 });
    await expect(
      service.unreadForStaff({ id: 'p', role: 'PARTNER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('SupportChatService support lock', () => {
  /** A thread held by `handlerId`, last seen `agoMs` ago; updateMany follows the real where clause. */
  function lockSetup(handlerId: string | null, agoMs = 0) {
    const { prisma, service } = build();
    const row = {
      ...thread,
      handlerId,
      handlerSeenAt: handlerId ? new Date(Date.now() - agoMs) : null,
    };
    prisma.supportThread.findUnique = jest
      .fn()
      .mockImplementation(() => Promise.resolve({ ...row }));
    prisma.supportThread.updateMany = jest
      .fn()
      .mockImplementation(
        ({
          where,
          data,
        }: {
          where: { OR?: unknown[]; handlerId?: string };
          data: { handlerId: string | null; handlerSeenAt: Date | null };
        }) => {
          if (
            where.handlerId !== undefined &&
            where.handlerId !== row.handlerId
          )
            return Promise.resolve({ count: 0 });
          const lapsed =
            !row.handlerSeenAt ||
            Date.now() - row.handlerSeenAt.getTime() >= SUPPORT_LOCK_IDLE_MS;
          const free =
            !where.OR ||
            !row.handlerId ||
            lapsed ||
            row.handlerId === (data.handlerId ?? '');
          if (!free) return Promise.resolve({ count: 0 });
          Object.assign(row, data);
          return Promise.resolve({ count: 1 });
        },
      );
    prisma.user.findUnique = jest
      .fn()
      .mockImplementation(({ where }: { where: { id: string } }) =>
        Promise.resolve({ name: `name-${where.id}` }),
      );
    return { service, row };
  }

  it('gives a free thread to the first staff member who opens it', async () => {
    const { service, row } = lockSetup(null);
    await expect(
      service.claimLock({ id: 'c1', role: 'SUPPORT' }, 't1'),
    ).resolves.toEqual({
      handler: { id: 'c1', name: 'name-c1' },
      isMine: true,
    });
    expect(row.handlerId).toBe('c1');
  });

  it('keeps it from other staff: they read, but cannot write', async () => {
    const { service, row } = lockSetup('c1', 60_000);
    await expect(
      service.claimLock({ id: 'c2', role: 'SUPPORT' }, 't1'),
    ).resolves.toEqual({
      handler: { id: 'c1', name: 'name-c1' },
      isMine: false,
    });
    await expect(
      service.sendMessage({ id: 'c2', role: 'SUPPORT' }, 't1', 'hi'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.getMessages({ id: 'c2', role: 'SUPPORT' }, 't1'),
    ).resolves.toHaveLength(2);
    expect(row.handlerId).toBe('c1');
  });

  it('lapses after 5 minutes without an action, so another can take it', async () => {
    const { service, row } = lockSetup('c1', SUPPORT_LOCK_IDLE_MS + 1000);
    await expect(
      service.claimLock({ id: 'c2', role: 'SUPPORT' }, 't1'),
    ).resolves.toMatchObject({ isMine: true });
    expect(row.handlerId).toBe('c2');
  });

  it('lets admin and manager take it over, not other staff', async () => {
    const held = lockSetup('c1', 1000);
    await held.service.claimLock({ id: 's1', role: 'SUPPORT' }, 't1', true);
    expect(held.row.handlerId).toBe('c1');
    await held.service.claimLock({ id: 'm1', role: 'MANAGER' }, 't1', true);
    expect(held.row.handlerId).toBe('m1');
  });

  it('frees it when the handler leaves; a member writes whatever the lock', async () => {
    const { service, row } = lockSetup('c1', 1000);
    await service.releaseLock({ id: 'c2', role: 'SUPPORT' }, 't1');
    expect(row.handlerId).toBe('c1');
    await expect(
      service.sendMessage({ id: 'member-1', role: 'CLIENT' }, 't1', 'hello'),
    ).resolves.toMatchObject({ id: 'm1' });
    await service.releaseLock({ id: 'c1', role: 'SUPPORT' }, 't1');
    expect(row.handlerId).toBeNull();
  });
});
