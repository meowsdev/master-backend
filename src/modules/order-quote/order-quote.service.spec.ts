import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  acceptedQuotePrices,
  buildQuoteItems,
  OrderQuoteService,
  QUOTATION_AUTO_HOLD_REASON,
  UNVERIFIED_QUOTE_AUTO_ACCEPT_MINUTES,
} from './order-quote.service';

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderStatus: 'ACCEPTED',
  isPricePending: true,
  // A client's own custom order unless a test says otherwise.
  createdByRole: 'CLIENT',
  isOnHold: false,
  holdReason: null,
  advancePaid: 0,
  commissionRate: 12,
  client: { userId: 'cust' },
  partner: { userId: 'prov' },
  specialist: null,
  ...overrides,
});

const notifier = { notifyOrder: jest.fn(), notifyOthers: jest.fn() };

function setup(
  orderRow = order(),
  quote: Record<string, unknown> | null = {
    id: 'q1',
    orderId: 'o1',
    totalAmount: 2000,
  },
  claimed = 1,
) {
  const tx = {
    orderQuote: {
      updateMany: jest.fn().mockResolvedValue({ count: claimed }),
      create: jest
        .fn()
        .mockImplementation(({ data }) => ({ id: 'q-new', ...data })),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'q1' }),
    },
    order: { update: jest.fn() },
  };
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(orderRow) },
    orderQuote: {
      count: jest.fn().mockResolvedValue(0),
      findUnique: jest.fn().mockResolvedValue(quote),
    },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  return {
    service: new OrderQuoteService(prisma as never, notifier as never),
    prisma,
    tx,
  };
}

describe('OrderQuoteService', () => {
  const partner = { id: 'prov', role: 'PARTNER' as never };
  const client = { id: 'cust', role: 'CLIENT' as never };
  const items = [
    { label: 'Labour', amount: 1500 },
    { label: 'Parts', amount: 500 },
  ];

  it('lets the partner price an accepted custom order, replacing an unanswered price', async () => {
    const { service, tx } = setup();
    const created = await service.send('o1', { items }, partner);
    expect(created).toMatchObject({ totalAmount: 2000, requestedById: 'prov' });
    expect(tx.orderQuote.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: 'o1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'REPLACED' }),
      }),
    );
  });

  it('refuses a price from anyone else, for a priced order, or before the partner takes it', async () => {
    await expect(
      setup().service.send('o1', { items }, client),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      setup(order({ isPricePending: false })).service.send(
        'o1',
        { items },
        partner,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      setup(order({ orderStatus: 'PENDING' })).service.send(
        'o1',
        { items },
        partner,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('on a timed order, the partner prices only after "arrived"; untimed orders and admins are not held', async () => {
    const visit = {
      isTimed: true,
      arrivedAt: null,
      bookingDetail: {
        scheduledDate: new Date('2026-12-04T00:00:00Z'),
        timeSlot: '09:00 AM - 11:00 AM',
      },
    };
    await expect(
      setup(order(visit)).service.send('o1', { items }, partner),
    ).rejects.toThrow('Arrived');
    await expect(
      setup(order({ ...visit, arrivedAt: new Date() })).service.send(
        'o1',
        { items },
        partner,
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
    // Old (untimed) order, or one without a readable visit time: as before.
    await expect(
      setup(order({ ...visit, isTimed: false })).service.send(
        'o1',
        { items },
        partner,
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
    await expect(
      setup(order({ ...visit, bookingDetail: null })).service.send(
        'o1',
        { items },
        partner,
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
    // An admin edits a quotation's price without visiting.
    await expect(
      setup(order({ ...visit, createdByRole: 'ADMIN' })).service.send(
        'o1',
        { items },
        { id: 'admin', role: 'ADMIN' },
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
  });

  it('prices the order when the client accepts', async () => {
    const { service, tx } = setup();
    await service.respond('q1', 'ACCEPTED', client);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      // The order's own commission percent (12%), not the default.
      data: acceptedQuotePrices(2000, 0, 12),
    });
  });

  it('cancels the order when the client rejects', async () => {
    const { service, tx } = setup();
    await service.respond('q1', 'REJECTED', client);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { orderStatus: 'CANCELLED' },
    });
  });

  it('answers only once and only as the client', async () => {
    await expect(
      setup(order(), undefined, 0).service.respond('q1', 'ACCEPTED', client),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      setup().service.respond('q1', 'ACCEPTED', partner),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('works out the accepted price fields', () => {
    expect(acceptedQuotePrices(2000, 500)).toMatchObject({
      isPricePending: false,
      originalPrice: 2000,
      totalPrice: 2000,
      adminCommission: 200,
      dueAmount: 1500,
    });
    expect(acceptedQuotePrices(2000, 500, 15)).toMatchObject({
      adminCommission: 300,
    });
  });

  /* A revision priced ৳1000 higher on an order already settled: it owes again, so it stops saying PAID. */
  it('takes a paid order back to PARTIAL when the new price leaves money due', () => {
    expect(acceptedQuotePrices(3000, 2000, 12, 'PAID')).toMatchObject({
      dueAmount: 1000,
      paymentStatus: 'PARTIAL',
    });
    // Nothing owed, or never paid: the payment status is left exactly as it was.
    expect(acceptedQuotePrices(2000, 2000, 12, 'PAID')).not.toHaveProperty(
      'paymentStatus',
    );
    expect(acceptedQuotePrices(3000, 2000, 12, 'UNPAID')).not.toHaveProperty(
      'paymentStatus',
    );
    expect(acceptedQuotePrices(3000, 2000, 12, 'REFUNDED')).not.toHaveProperty(
      'paymentStatus',
    );
  });

  describe("quotation orders (the + button's Quotation)", () => {
    const admin = { id: 'adm', role: 'ADMIN' as never };
    const quotation = (overrides: Record<string, unknown> = {}) =>
      order({
        createdByRole: 'PARTNER',
        orderStatus: 'IN_PROGRESS',
        ...overrides,
      });

    it('counts quantity times unit price and leaves optional lines out of the total', () => {
      const { items: lines, totalAmount } = buildQuoteItems([
        {
          label: 'Capacitor',
          amount: 1,
          quantity: 2,
          unitPrice: 350,
          type: 'PARTS',
        },
        { label: 'Fitting', amount: 500 },
        { label: 'Gas', amount: 1200, isOptional: true },
      ]);
      expect(totalAmount).toBe(1200);
      expect(lines[0]).toMatchObject({
        amount: 700,
        quantity: 2,
        type: 'PARTS',
      });
      expect(() =>
        buildQuoteItems([{ label: 'Gas', amount: 1200, isOptional: true }]),
      ).toThrow(BadRequestException);
    });

    it("lets an admin edit the price once a partner took the order, but not on a client's own custom order", async () => {
      await expect(
        setup(quotation()).service.send('o1', { items }, admin),
      ).resolves.toMatchObject({ totalAmount: 2000 });
      // Before a partner takes it there is no chat yet, so no one changes the price.
      await expect(
        setup(
          quotation({ createdByRole: 'ADMIN', orderStatus: 'PENDING' }),
        ).service.send('o1', { items }, admin),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        setup(order()).service.send('o1', { items }, admin),
      ).rejects.toBeInstanceOf(ForbiddenException);
      // The stand-in partner of a pending order cannot price it.
      await expect(
        setup(
          quotation({ createdByRole: 'ADMIN', orderStatus: 'PENDING' }),
        ).service.send('o1', { items }, partner),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows 10 prices on a quotation and 3 on a custom order', async () => {
      const capped = (row: ReturnType<typeof order>, count: number) => {
        const env = setup(row);
        env.prisma.orderQuote.count.mockResolvedValue(count);
        return env.service.send('o1', { items }, partner);
      };
      await expect(capped(quotation(), 9)).resolves.toBeDefined();
      await expect(capped(quotation(), 10)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(capped(order(), 3)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('lifts the 72-hour hold when a new price is sent or the client accepts, and only that hold', async () => {
      const autoHeld = quotation({
        isOnHold: true,
        holdReason: QUOTATION_AUTO_HOLD_REASON,
      });
      const sent = setup(autoHeld);
      await sent.service.send('o1', { items }, partner);
      expect(sent.tx.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: { isOnHold: false, holdReason: null, heldAt: null },
      });

      const accepted = setup(autoHeld);
      await accepted.service.respond('q1', 'ACCEPTED', client);
      const [[acceptArgs]] = accepted.tx.order.update.mock.calls as [
        [{ data: Record<string, unknown> }],
      ];
      expect(acceptArgs.data).toMatchObject({
        isPricePending: false,
        isOnHold: false,
      });

      const heldByAdmin = setup(
        quotation({ isOnHold: true, holdReason: 'Client away' }),
      );
      await heldByAdmin.service.send('o1', { items }, partner);
      expect(heldByAdmin.tx.order.update).not.toHaveBeenCalled();
    });

    it('holds running quotation orders whose price waited 72 hours, only quotation orders', async () => {
      const now = new Date('2026-12-05T12:00:00Z');
      const { service, prisma } = setup();
      const findMany = jest.fn().mockResolvedValue([{ id: 'o1' }]);
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      Object.assign(prisma.order, { findMany, updateMany });

      await expect(service.holdExpiredQuotations(now)).resolves.toBe(1);
      const [[query]] = findMany.mock.calls as [
        [{ where: Record<string, unknown> }],
      ];
      expect(query.where).toMatchObject({
        isPricePending: true,
        isOnHold: false,
        createdByRole: { in: ['PARTNER', 'ADMIN'] },
      });
      const [[write]] = updateMany.mock.calls as [
        [{ data: Record<string, unknown> }],
      ];
      expect(write.data).toMatchObject({
        isOnHold: true,
        holdReason: QUOTATION_AUTO_HOLD_REASON,
      });

      findMany.mockResolvedValue([]);
      await expect(service.holdExpiredQuotations(now)).resolves.toBe(0);
    });
  });
});

describe('OrderQuoteService.autoAcceptUnverifiedQuotes', () => {
  const now = new Date('2026-12-07T12:00:00Z');

  it('accepts a price an unverified client left 15 minutes, as if they pressed Accept', async () => {
    const { service, prisma, tx } = setup(
      order({
        isOnHold: true,
        holdReason: QUOTATION_AUTO_HOLD_REASON,
        isTimed: false,
      }),
    );
    (prisma.orderQuote as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'q1', orderId: 'o1', totalAmount: 2000 }]);

    await expect(service.autoAcceptUnverifiedQuotes(now)).resolves.toBe(1);

    const query = (prisma.orderQuote as Record<string, jest.Mock>).findMany.mock
      .calls[0][0];
    expect(query.where.createdAt.lte).toEqual(
      new Date(now.getTime() - UNVERIFIED_QUOTE_AUTO_ACCEPT_MINUTES * 60_000),
    );
    expect(query.where.order.client).toEqual({ user: { isVerified: false } });
    expect(tx.orderQuote.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'q1',
          status: 'PENDING',
          order: { client: { user: { isVerified: false } } },
        }),
        data: { status: 'ACCEPTED', respondedAt: now },
      }),
    );
    const data = tx.order.update.mock.calls[0][0].data;
    expect(data).toMatchObject(acceptedQuotePrices(2000, 0, 12));
    expect(data).toMatchObject({ isOnHold: false, holdReason: null });
  });

  it('leaves it when the client answered or verified in between', async () => {
    const { service, prisma, tx } = setup(
      order(),
      { id: 'q1', orderId: 'o1', totalAmount: 2000 },
      0,
    );
    (prisma.orderQuote as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'q1', orderId: 'o1', totalAmount: 2000 }]);
    await expect(service.autoAcceptUnverifiedQuotes(now)).resolves.toBe(0);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});

/*
 * "Accept & Pay" (owner, 2026-12-29): a digital order's price is accepted by paying it. Accept on its own must
 * be refused, or an unpaid order would move from Negotiating to Active; the money is what accepts it.
 */
describe('a digital order’s price is accepted by paying it', () => {
  const client = { id: 'cust', role: 'CLIENT' as never };

  it('refuses a plain Accept on a digital order', async () => {
    const { service, tx } = setup(order({ serviceKind: 'DIGITAL' }));
    await expect(
      service.respond('q1', 'ACCEPTED', client),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('still lets the client reject a digital price', async () => {
    const { service, tx } = setup(order({ serviceKind: 'DIGITAL' }));
    await service.respond('q1', 'REJECTED', client);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { orderStatus: 'CANCELLED' } }),
    );
  });

  it('prices the order once the money for that price is in', async () => {
    const { service, tx } = setup(order({ serviceKind: 'DIGITAL' }));
    await service.acceptPaidQuote('q1', 'cust');
    expect(tx.orderQuote.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'q1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'ACCEPTED' }),
      }),
    );
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalPrice: 2000 }),
      }),
    );
  });

  it('refuses to accept a paid price for anyone but the order’s client', async () => {
    const { service } = setup(order({ serviceKind: 'DIGITAL' }));
    await expect(
      service.acceptPaidQuote('q1', 'someone-else'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('never auto-accepts a digital price for an unverified client', async () => {
    const { service, prisma } = setup();
    (
      prisma as unknown as { orderQuote: { findMany: jest.Mock } }
    ).orderQuote.findMany = jest.fn().mockResolvedValue([]);
    await service.autoAcceptUnverifiedQuotes(new Date());
    expect(
      (prisma as unknown as { orderQuote: { findMany: jest.Mock } }).orderQuote
        .findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          order: expect.objectContaining({ serviceKind: 'HOME' }),
        }),
      }),
    );
  });
});
