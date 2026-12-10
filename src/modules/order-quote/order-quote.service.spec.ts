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
  // A customer's own custom order unless a test says otherwise.
  createdByRole: 'CUSTOMER',
  isOnHold: false,
  holdReason: null,
  advancePaid: 0,
  commissionRate: 12,
  customer: { userId: 'cust' },
  provider: { userId: 'prov' },
  technician: null,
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
  return { service: new OrderQuoteService(prisma as never, notifier as never), prisma, tx };
}

describe('OrderQuoteService', () => {
  const provider = { id: 'prov', role: 'PROVIDER' as never };
  const customer = { id: 'cust', role: 'CUSTOMER' as never };
  const items = [
    { label: 'Labour', amount: 1500 },
    { label: 'Parts', amount: 500 },
  ];

  it('lets the provider price an accepted custom order, replacing an unanswered price', async () => {
    const { service, tx } = setup();
    const created = await service.send('o1', { items }, provider);
    expect(created).toMatchObject({ totalAmount: 2000, requestedById: 'prov' });
    expect(tx.orderQuote.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: 'o1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'REPLACED' }),
      }),
    );
  });

  it('refuses a price from anyone else, for a priced order, or before the provider takes it', async () => {
    await expect(
      setup().service.send('o1', { items }, customer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      setup(order({ isPricePending: false })).service.send(
        'o1',
        { items },
        provider,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      setup(order({ orderStatus: 'PENDING' })).service.send(
        'o1',
        { items },
        provider,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('on a timed order, the provider prices only after "arrived"; untimed orders and admins are not held', async () => {
    const visit = {
      isTimed: true,
      arrivedAt: null,
      bookingDetail: {
        scheduledDate: new Date('2026-12-04T00:00:00Z'),
        timeSlot: '09:00 AM - 11:00 AM',
      },
    };
    await expect(
      setup(order(visit)).service.send('o1', { items }, provider),
    ).rejects.toThrow('পৌঁছেছি');
    await expect(
      setup(order({ ...visit, arrivedAt: new Date() })).service.send(
        'o1',
        { items },
        provider,
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
    // Old (untimed) order, or one without a readable visit time: as before.
    await expect(
      setup(order({ ...visit, isTimed: false })).service.send(
        'o1',
        { items },
        provider,
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
    await expect(
      setup(order({ ...visit, bookingDetail: null })).service.send(
        'o1',
        { items },
        provider,
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
    // An admin edits a quotation's price without visiting.
    await expect(
      setup(order({ ...visit, createdByRole: 'ADMIN' })).service.send(
        'o1',
        { items },
        { id: 'admin', role: 'ADMIN' as never },
      ),
    ).resolves.toMatchObject({ totalAmount: 2000 });
  });

  it('prices the order when the customer accepts', async () => {
    const { service, tx } = setup();
    await service.respond('q1', 'ACCEPTED', customer);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      // The order's own commission percent (12%), not the default.
      data: acceptedQuotePrices(2000, 0, 12),
    });
  });

  it('cancels the order when the customer rejects', async () => {
    const { service, tx } = setup();
    await service.respond('q1', 'REJECTED', customer);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { orderStatus: 'CANCELLED' },
    });
  });

  it('answers only once and only as the customer', async () => {
    await expect(
      setup(order(), undefined, 0).service.respond('q1', 'ACCEPTED', customer),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      setup().service.respond('q1', 'ACCEPTED', provider),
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

  describe("quotation orders (the + button's Quotation)", () => {
    const admin = { id: 'adm', role: 'ADMIN' as never };
    const quotation = (overrides: Record<string, unknown> = {}) =>
      order({
        createdByRole: 'PROVIDER',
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

    it("lets an admin edit the price once a provider took the order, but not on a customer's own custom order", async () => {
      await expect(
        setup(quotation()).service.send('o1', { items }, admin),
      ).resolves.toMatchObject({ totalAmount: 2000 });
      // Before a provider takes it there is no chat yet, so no one changes the price.
      await expect(
        setup(
          quotation({ createdByRole: 'ADMIN', orderStatus: 'PENDING' }),
        ).service.send('o1', { items }, admin),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        setup(order()).service.send('o1', { items }, admin),
      ).rejects.toBeInstanceOf(ForbiddenException);
      // The stand-in provider of a pending order cannot price it.
      await expect(
        setup(
          quotation({ createdByRole: 'ADMIN', orderStatus: 'PENDING' }),
        ).service.send('o1', { items }, provider),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows 10 prices on a quotation and 3 on a custom order', async () => {
      const capped = (row: ReturnType<typeof order>, count: number) => {
        const env = setup(row);
        env.prisma.orderQuote.count.mockResolvedValue(count);
        return env.service.send('o1', { items }, provider);
      };
      await expect(capped(quotation(), 9)).resolves.toBeDefined();
      await expect(capped(quotation(), 10)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(capped(order(), 3)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('lifts the 72-hour hold when a new price is sent or the customer accepts, and only that hold', async () => {
      const autoHeld = quotation({
        isOnHold: true,
        holdReason: QUOTATION_AUTO_HOLD_REASON,
      });
      const sent = setup(autoHeld);
      await sent.service.send('o1', { items }, provider);
      expect(sent.tx.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: { isOnHold: false, holdReason: null, heldAt: null },
      });

      const accepted = setup(autoHeld);
      await accepted.service.respond('q1', 'ACCEPTED', customer);
      const [[acceptArgs]] = accepted.tx.order.update.mock.calls as [
        [{ data: Record<string, unknown> }],
      ];
      expect(acceptArgs.data).toMatchObject({
        isPricePending: false,
        isOnHold: false,
      });

      const heldByAdmin = setup(
        quotation({ isOnHold: true, holdReason: 'Customer away' }),
      );
      await heldByAdmin.service.send('o1', { items }, provider);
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
        createdByRole: { in: ['PROVIDER', 'ADMIN'] },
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

  it('accepts a price an unverified customer left 15 minutes, as if they pressed Accept', async () => {
    const { service, prisma, tx } = setup(order({ isOnHold: true, holdReason: QUOTATION_AUTO_HOLD_REASON, isTimed: false }));
    (prisma.orderQuote as Record<string, jest.Mock>).findMany = jest.fn().mockResolvedValue([{ id: 'q1', orderId: 'o1', totalAmount: 2000 }]);

    await expect(service.autoAcceptUnverifiedQuotes(now)).resolves.toBe(1);

    const query = (prisma.orderQuote as Record<string, jest.Mock>).findMany.mock.calls[0][0];
    expect(query.where.createdAt.lte).toEqual(new Date(now.getTime() - UNVERIFIED_QUOTE_AUTO_ACCEPT_MINUTES * 60_000));
    expect(query.where.order.customer).toEqual({ user: { isVerified: false } });
    expect(tx.orderQuote.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'q1', status: 'PENDING', order: { customer: { user: { isVerified: false } } } }), data: { status: 'ACCEPTED', respondedAt: now } }),
    );
    const data = tx.order.update.mock.calls[0][0].data;
    expect(data).toMatchObject(acceptedQuotePrices(2000, 0, 12));
    expect(data).toMatchObject({ isOnHold: false, holdReason: null });
  });

  it('leaves it when the customer answered or verified in between', async () => {
    const { service, prisma, tx } = setup(order(), { id: 'q1', orderId: 'o1', totalAmount: 2000 }, 0);
    (prisma.orderQuote as Record<string, jest.Mock>).findMany = jest.fn().mockResolvedValue([{ id: 'q1', orderId: 'o1', totalAmount: 2000 }]);
    await expect(service.autoAcceptUnverifiedQuotes(now)).resolves.toBe(0);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});
