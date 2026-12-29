import { OrderExtraChargeService } from './order-extra-charge.service';

const CLIENT = { id: 'client-user', role: 'CLIENT' as const };

const notifier = { notifyOrder: jest.fn(), notifyOthers: jest.fn() };

function build() {
  const request = {
    id: 'r1',
    orderId: 'o1',
    totalAmount: 1600,
    status: 'PENDING',
  };
  const tx = {
    extraChargeRequest: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(request),
    },
    // The order's own commission percent (the partner's when they got it).
    order: {
      update: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ commissionRate: 10 }),
    },
  };
  const prisma = {
    extraChargeRequest: { findUnique: jest.fn().mockResolvedValue(request) },
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        orderStatus: 'IN_PROGRESS',
        totalPrice: 2100,
        priceEditCount: 0,
        client: { userId: CLIENT.id },
        partner: { userId: 'p' },
        specialist: null,
      }),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  return {
    service: new OrderExtraChargeService(prisma as never, notifier as never),
    tx,
  };
}

describe('OrderExtraChargeService.list', () => {
  it('lets an admin read the requests but not a stranger', async () => {
    const { service } = build();
    const prisma = (
      service as unknown as {
        prisma: { extraChargeRequest: { findMany: jest.Mock } };
      }
    ).prisma;
    prisma.extraChargeRequest.findMany = jest.fn().mockResolvedValue([]);
    await expect(
      service.list('o1', { id: 'admin', role: 'ADMIN' }),
    ).resolves.toEqual([]);
    await expect(
      service.list('o1', { id: 'stranger', role: 'CLIENT' }),
    ).rejects.toThrow('not part of this order');
  });
});

describe('OrderExtraChargeService.respond', () => {
  it('adds the approved amount to the bill and to the platform commission', async () => {
    const { service, tx } = build();
    await service.respond('r1', 'APPROVED', CLIENT);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          additionalPrice: { increment: 1600 },
          adminCommission: { increment: 160 },
          totalPrice: { increment: 1600 },
        }),
      }),
    );
  });

  it("commissions extra work (a revision's too) at the partner's own percent", async () => {
    const { service, tx } = build();
    tx.order.findUniqueOrThrow.mockResolvedValue({ commissionRate: 30 });
    await service.respond('r1', 'APPROVED', CLIENT);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ adminCommission: { increment: 480 } }),
      }),
    );
  });

  /*
   * A revision's extra bill on an order already settled: it owes money again, so the order stops saying PAID.
   * Otherwise the client is shown no due and no Pay Now (owner, 2026-12-29).
   */
  it('takes a paid order back to PARTIAL when extra work is approved', async () => {
    const { service, tx } = build();
    tx.order.findUniqueOrThrow.mockResolvedValue({
      commissionRate: 10,
      paymentStatus: 'PAID',
    });
    await service.respond('r1', 'APPROVED', CLIENT);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          dueAmount: { increment: 1600 },
          paymentStatus: 'PARTIAL',
        }),
      }),
    );
  });

  it('leaves the payment status alone on an order that was not paid', async () => {
    const { service, tx } = build();
    tx.order.findUniqueOrThrow.mockResolvedValue({
      commissionRate: 10,
      paymentStatus: 'UNPAID',
    });
    await service.respond('r1', 'APPROVED', CLIENT);
    expect(tx.order.update.mock.calls[0][0].data).not.toHaveProperty(
      'paymentStatus',
    );
  });

  it('changes nothing on the order when rejected', async () => {
    const { service, tx } = build();
    await service.respond('r1', 'REJECTED', CLIENT);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});

describe('extra bill for a client who does not use the app', () => {
  const NOW = new Date('2026-11-22T10:00:00.000Z');
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  function buildRequest(
    isVerified: boolean,
    {
      openRevision = null as { createdAt: Date } | null,
      priceEditCount = 0,
      approvedInRevision = 0,
    } = {},
  ) {
    const order = {
      id: 'o1',
      orderStatus: 'IN_PROGRESS',
      totalPrice: 2100,
      priceEditCount,
      client: { userId: CLIENT.id, user: { isVerified } },
      partner: { userId: 'partner-user' },
      specialist: null,
    };
    const prisma = {
      order: { findUnique: jest.fn().mockResolvedValue(order) },
      serviceRevision: { findFirst: jest.fn().mockResolvedValue(openRevision) },
      orderPaymentAndTip: { findUnique: jest.fn().mockResolvedValue(null) },
      extraChargeRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(approvedInRevision),
        create: jest
          .fn()
          .mockImplementation(({ data }) => Promise.resolve(data)),
      },
    };
    return {
      service: new OrderExtraChargeService(prisma as never, notifier as never),
      prisma,
    };
  }
  const dto = { items: [{ label: 'Gas refill', amount: 1600 }] };
  const partner = { id: 'partner-user', role: 'PARTNER' as const };

  it('is set to approve itself after 15 minutes when the client never signed in', async () => {
    const { service } = buildRequest(false);
    const created = await service.request('o1', dto, partner);
    expect(created.autoApproveAt).toEqual(
      new Date(NOW.getTime() + 15 * 60 * 1000),
    );
  });

  it('allows extra charges during a warranty revision (parts are not covered)', async () => {
    const { service } = buildRequest(true, {
      openRevision: { createdAt: NOW },
      priceEditCount: 2,
    });
    const created = await service.request('o1', dto, partner);
    expect(created.totalAmount).toBe(1600);
  });

  it('limits each revision to its own two price changes', async () => {
    const { service } = buildRequest(true, {
      openRevision: { createdAt: NOW },
      approvedInRevision: 2,
    });
    await expect(service.request('o1', dto, partner)).rejects.toThrow(
      'at most 2 times',
    );
  });

  it('waits for the client when they use the app', async () => {
    const { service } = buildRequest(true);
    const created = await service.request('o1', dto, partner);
    expect(created.autoApproveAt).toBeNull();
  });

  it('the timer approves only due requests of app-less clients, marks them automatic and bills them once', async () => {
    const { service, tx } = build();
    const prisma = (
      service as unknown as {
        prisma: { extraChargeRequest: { findMany: jest.Mock } };
      }
    ).prisma;
    prisma.extraChargeRequest.findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'r1', orderId: 'o1', totalAmount: 1600 }]);

    await expect(service.autoApproveDue(NOW)).resolves.toBe(1);
    expect(prisma.extraChargeRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'PENDING',
          autoApproveAt: { lte: NOW },
          order: {
            orderStatus: 'IN_PROGRESS',
            client: { user: { isVerified: false } },
          },
        }),
      }),
    );
    expect(tx.extraChargeRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'APPROVED',
          isAutoApproved: true,
        }),
      }),
    );
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalPrice: { increment: 1600 } }),
      }),
    );
  });

  it('skips a request the client answered a moment earlier', async () => {
    const { service, tx } = build();
    const prisma = (
      service as unknown as {
        prisma: { extraChargeRequest: { findMany: jest.Mock } };
      }
    ).prisma;
    prisma.extraChargeRequest.findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'r1', orderId: 'o1', totalAmount: 1600 }]);
    tx.extraChargeRequest.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.autoApproveDue(NOW)).resolves.toBe(0);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});
