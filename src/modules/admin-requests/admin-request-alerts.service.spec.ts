import { AdminRequestAlertsService } from './admin-request-alerts.service';

function build() {
  const tx = {
    supportThread: { upsert: jest.fn().mockResolvedValue({ id: 't1' }) },
    supportMessage: {
      create: jest.fn().mockResolvedValue({ id: 'm1', createdAt: new Date() }),
    },
  };
  const prisma = {
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: 'a1' }, { id: 'a2' }]),
      findFirst: jest.fn().mockResolvedValue({ id: 'a1' }),
    },
    orderStatusRequest: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([
        { toStatus: 'COMPLETED', onHold: false },
        { toStatus: null, onHold: true },
        { toStatus: 'CANCELLED', onHold: false },
      ]),
    },
    withdrawalRequest: {
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(2),
    },
    orderExpenseClaim: {
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(1),
    },
    dueCashPayment: {
      count: jest.fn().mockResolvedValue(2),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const events = { publishToUser: jest.fn<void, [string, string, unknown]>() };
  return {
    prisma,
    tx,
    events,
    service: new AdminRequestAlertsService(prisma as never, events),
  };
}

describe('AdminRequestAlertsService', () => {
  it('counts each kind of waiting request', async () => {
    const { service } = build();
    await expect(service.counts()).resolves.toEqual({
      status: { total: 3, COMPLETED: 1, HOLD: 1, CANCELLED: 1 },
      withdrawals: 2,
      expenses: 1,
      dueCash: 2,
      approvals: 6,
    });
  });

  it('counts every waiting cash payment for an admin, only their own for a counselor', async () => {
    const { service, prisma } = build();
    await service.counts({ id: 'a1', role: 'ADMIN' });
    expect(prisma.dueCashPayment.count).toHaveBeenLastCalledWith({
      where: { status: 'PENDING' },
    });
    await service.counts({ id: 'c1', role: 'COUNSELOR' });
    expect(prisma.dueCashPayment.count).toHaveBeenLastCalledWith({
      where: { status: 'PENDING', receiverId: 'c1' },
    });
  });

  it('lists a waiting cash payment as DUE_CASH, with or without an order', async () => {
    const { service, prisma } = build();
    prisma.orderStatusRequest.findMany.mockResolvedValue([]);
    (prisma.orderExpenseClaim as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([]);
    prisma.dueCashPayment.findMany.mockResolvedValue([
      {
        id: 'p1',
        orderId: null,
        amount: '400',
        createdAt: new Date('2026-12-09T10:00:00Z'),
        provider: { userId: 'u9', companyName: null, user: { name: 'Karim' } },
        order: null,
      },
    ]);
    const items = await service.pendingList({ id: 'c1', role: 'COUNSELOR' });
    expect(prisma.dueCashPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PENDING', receiverId: 'c1' },
      }),
    );
    expect(items).toEqual([
      expect.objectContaining({
        id: 'p1',
        type: 'DUE_CASH',
        orderId: null,
        referenceCode: null,
        requestedByName: 'Karim',
        amount: 400,
        providerUserId: 'u9',
      }),
    ]);
  });

  it('alerts every admin of a new Work Complete request', async () => {
    const { service, prisma, events } = build();
    prisma.orderStatusRequest.findUnique.mockResolvedValue({
      orderId: 'o1',
      toStatus: 'COMPLETED',
      onHold: false,
      requestedByName: 'Rahim',
      order: { referenceCode: 'AB12CD' },
    });
    await service.statusRequestCreated('r1');
    expect(events.publishToUser.mock.calls).toEqual([
      [
        'a1',
        'adminRequest',
        {
          kind: 'STATUS',
          action: 'CREATED',
          id: 'r1',
          orderId: 'o1',
          text: 'কাজ শেষ · #AB12CD · Rahim',
        },
      ],
      [
        'a2',
        'adminRequest',
        {
          kind: 'STATUS',
          action: 'CREATED',
          id: 'r1',
          orderId: 'o1',
          text: 'কাজ শেষ · #AB12CD · Rahim',
        },
      ],
    ]);
  });

  it('tells the provider in Support when a withdrawal is paid', async () => {
    const { service, prisma, tx, events } = build();
    prisma.withdrawalRequest.findUnique.mockResolvedValue({
      amount: 6698,
      status: 'PAID',
      transactionRef: 'TRX9',
      reviewNote: null,
      provider: { userId: 'p1' },
    });
    await service.withdrawalDecided('w1', 'a1');
    expect(tx.supportMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        data: expect.objectContaining({
          senderId: 'a1',
          text: 'আপনার ৳6,698 উইথড্র পাঠানো হয়েছে।\nTrxID: TRX9',
        }),
      }),
    );
    const sentTo = events.publishToUser.mock.calls.map((call) => [
      call[0],
      call[1],
    ]);
    expect(sentTo).toContainEqual(['p1', 'supportNotification']);
    expect(sentTo).toContainEqual(['p1', 'withdrawalUpdated']);
    expect(sentTo).toContainEqual(['a1', 'adminRequest']);
  });

  it('tells the requester why a request was rejected', async () => {
    const { service, prisma, tx } = build();
    prisma.orderStatusRequest.findUnique.mockResolvedValue({
      orderId: 'o1',
      requestedById: 'p1',
      toStatus: null,
      onHold: true,
      state: 'REJECTED',
      decisionNote: 'কাস্টমার রাজি নয়',
      order: { referenceCode: 'AB12CD' },
    });
    await service.statusRequestDecided('r1', 'a1');
    expect(tx.supportMessage.create).toHaveBeenCalledWith({
      data: {
        threadId: 't1',
        senderId: 'a1',
        text: 'অর্ডার #AB12CD: আপনার "Hold" অনুরোধ বাতিল করা হয়েছে।\nকারণ: কাস্টমার রাজি নয়',
      },
      select: { id: true, createdAt: true },
    });
  });

  it('never throws: a failure is only logged', async () => {
    const { service, prisma } = build();
    prisma.withdrawalRequest.findUnique.mockRejectedValue(new Error('db down'));
    await expect(service.withdrawalCreated('w1')).resolves.toBeUndefined();
  });

  it('does not announce costs that went to the provider first', async () => {
    const { service, prisma, events } = build();
    prisma.orderExpenseClaim.findUnique.mockResolvedValue({
      orderId: 'o1',
      status: 'PROVIDER_REVIEW',
      claimedTotal: 500,
      order: { referenceCode: 'AB12CD' },
    });
    await service.expenseClaimCreated('c1');
    expect(events.publishToUser).not.toHaveBeenCalled();
  });
});
