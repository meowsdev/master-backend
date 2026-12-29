import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrderCompletionService } from './order-completion.service';
import { PaymentGateway } from './payment-gateway';

const PARTNER = { id: 'partner-user', role: 'PARTNER' as const };
const CLIENT = { id: 'client-user', role: 'CLIENT' as const };
const ADMIN = { id: 'admin-user', role: 'ADMIN' as const };

/** A partner wallet that remembers its balance, so a test can check where the money ended up. */
function walletMock(start: number) {
  const wallet = { balance: start };
  const update = jest.fn(
    ({
      data,
    }: {
      data: { walletBalance?: number | { increment: number } };
    }) => {
      if (typeof data.walletBalance === 'number')
        wallet.balance = data.walletBalance;
      else if (data.walletBalance)
        wallet.balance += data.walletBalance.increment;
      return Promise.resolve({ walletBalance: wallet.balance });
    },
  );
  const findUnique = jest.fn(() =>
    Promise.resolve({ id: 'partner-profile', walletBalance: wallet.balance }),
  );
  return { wallet, partnerProfile: { findUnique, update } };
}

function build(
  orderOverrides: Record<string, unknown> = {},
  { advance = 0 } = {},
) {
  const { wallet, partnerProfile } = walletMock(1000);
  const order = {
    id: 'order-1',
    orderStatus: 'IN_PROGRESS',
    totalPrice: 2900,
    originalPrice: 2900,
    advancePaid: 0,
    dueAmount: 2900,
    adminCommission: 290,
    commissionRate: 10,
    partnerId: 'partner-profile',
    client: { userId: CLIENT.id, user: { isVerified: true } },
    partner: { userId: PARTNER.id },
    specialist: null,
    // The settlement columns that were the OrderPaymentAndTip row; paymentCreatedAt null = not settled.
    paymentMode: null,
    serviceAmountPaid: 0,
    tipAmount: 0,
    hasTip: false,
    confirmationStatus: 'PENDING',
    confirmationDeadline: null,
    clientConfirmedAt: null,
    disputeReason: null,
    varianceFlag: false,
    isGuestOrder: false,
    completedByPartner: false,
    paymentCreatedAt: null,
    paymentUpdatedAt: null,
    ...orderOverrides,
  };
  // The order as the settlement's own updates leave it (settleApprovedCompletion reads it back).
  let saved: Record<string, unknown> = {};
  const tx = {
    serviceRevision: { updateMany: jest.fn() },
    order: {
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        saved = { ...saved, ...data };
        return Promise.resolve({ id: 'order-1', ...data });
      }),
      // The settle-once claim: a conditional update whose row count decides (count 0 = already paid).
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ ...order, ...saved })),
    },
    orderExpenseClaim: { create: jest.fn() },
    extraChargeRequest: { findMany: jest.fn().mockResolvedValue([]) },
    partnerProfile,
    // Advance payments are online: the platform holds them until the order is settled.
    orderAdvancePayment: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: advance } }),
    },
    walletCredit: { create: jest.fn() },
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({ paymentMode: 'ONLINE' }),
    },
    extraChargeRequest: { count: jest.fn().mockResolvedValue(0) },
    orderStatusRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'Rahim' }) },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const gateway = {
    charge: jest.fn().mockResolvedValue({ success: true, transactionId: 'T1' }),
  };
  const expenses = {
    checkAtClose: jest.fn().mockResolvedValue(undefined),
    addAtClose: jest.fn(),
  };
  const notifier = {
    notifyOrder: jest.fn().mockResolvedValue(undefined),
    notifyUsers: jest.fn(),
    notifyOthers: jest.fn(),
  };
  const service = new OrderCompletionService(
    prisma as never,
    gateway,
    expenses as never,
    undefined,
    notifier as never,
  );
  return { service, prisma, tx, gateway, wallet, expenses, notifier };
}

describe('OrderCompletionService', () => {
  it('lets only the partner handling the order complete it', async () => {
    const { service } = build();
    await expect(
      service.complete('order-1', { paymentMode: 'CASH' }, CLIENT),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('waits for a held order to be resumed before Work Complete or Revision Done', async () => {
    const held = build({ isOnHold: true });
    await expect(
      held.service.complete('order-1', { paymentMode: 'CASH' }, PARTNER),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(held.tx.order.update).not.toHaveBeenCalled();

    const heldRevision = build({
      isOnHold: true,
      revisions: [{ revisionStatus: 'REQUESTED' }],
    });
    await expect(
      heldRevision.service.finishRevision(
        'order-1',
        { reason: 'fixed the leak', wasQualityIssue: false },
        PARTNER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(heldRevision.tx.order.update).not.toHaveBeenCalled();
  });

  it('sends a cash Work Complete to an admin instead of completing it', async () => {
    const { service, prisma, tx, wallet } = build();
    const result = await service.complete(
      'order-1',
      {
        paymentMode: 'CASH',
        tipAmount: 80,
        billAmount: 2700,
        note: 'The fan has been fixed',
      },
      PARTNER,
    );
    expect(result).toEqual(
      expect.objectContaining({
        orderStatus: 'IN_PROGRESS',
        isAwaitingApproval: true,
      }),
    );
    expect(prisma.orderStatusRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        toStatus: 'COMPLETED',
        billAmount: 2700,
        tipAmount: 80,
        clientPaidAmount: 2700,
        reason: 'The fan has been fixed',
      }),
    });
    // Nothing is settled until the admin approves.
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(wallet.balance).toBe(1000);
  });

  it('completes a staff cash Work Complete at once, with its costs, and asks nobody to approve it', async () => {
    const { service, prisma, tx, wallet } = build();
    await service.complete(
      'order-1',
      {
        paymentMode: 'CASH',
        billAmount: 2900,
        tipAmount: 0,
        expenses: [{ label: 'Parts', amount: 400 }],
        note: 'Counselor finished it',
      },
      ADMIN,
    );
    // Straight to settled: no request is made for anyone to approve.
    expect(prisma.orderStatusRequest.create).not.toHaveBeenCalled();
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ orderStatus: 'COMPLETED' }),
      }),
    );
    // The costs given at completion are recorded as approved, so none are left to add later.
    expect(tx.orderExpenseClaim.create).toHaveBeenCalled();
    // Commission on (bill - costs), as on an approved partner request.
    expect(wallet.balance).toBe(1000 - 2500 * 0.1);
  });

  it('will not let staff step over a Work Complete already waiting for an admin', async () => {
    const { service, prisma } = build();
    prisma.orderStatusRequest.findFirst.mockResolvedValue({
      toStatus: 'COMPLETED',
    });
    await expect(
      service.complete('order-1', { paymentMode: 'CASH' }, ADMIN),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("uses the order's bill when an older app sends no bill", async () => {
    const { service, prisma } = build();
    await service.complete('order-1', { paymentMode: 'CASH' }, PARTNER);
    expect(prisma.orderStatusRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ billAmount: 2900, tipAmount: 0 }),
    });
  });

  it('refuses a second Work Complete while one waits for an admin', async () => {
    const { service, prisma } = build();
    prisma.orderStatusRequest.findFirst.mockResolvedValue({
      toStatus: 'COMPLETED',
    });
    await expect(
      service.complete('order-1', { paymentMode: 'CASH' }, PARTNER),
    ).rejects.toThrow('waiting for an admin');
    await expect(
      service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.orderStatusRequest.create).not.toHaveBeenCalled();
  });

  it('refuses a bill below what the client already paid in the app', async () => {
    const { service } = build({ advancePaid: 500, dueAmount: 2400 });
    await expect(
      service.complete(
        'order-1',
        { paymentMode: 'CASH', billAmount: 400 },
        PARTNER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('on approval completes the order and settles the bill once', async () => {
    const { service, tx, wallet } = build();
    await service.settleApprovedCompletion(
      'order-1',
      { bill: 2900, tip: 0, expenses: [] },
      PARTNER,
      ADMIN,
    );
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          orderStatus: 'COMPLETED',
          paymentStatus: 'PAID',
          dueAmount: 0,
        }),
      }),
    );
    // COD: the platform commission leaves the partner's wallet; nothing online comes in.
    expect(wallet.balance).toBe(710);
    expect(tx.walletCredit.create).not.toHaveBeenCalled();
    expect(tx.orderExpenseClaim.create).not.toHaveBeenCalled();
  });

  it("gives a cash job's online advance to the partner, less the commission", async () => {
    const { service, tx, wallet } = build(
      { advancePaid: 500, dueAmount: 2400 },
      { advance: 500 },
    );
    await service.settleApprovedCompletion(
      'order-1',
      { bill: 2900, tip: 0, expenses: [] },
      PARTNER,
      ADMIN,
    );
    // +500 advance the platform holds, −290 commission.
    expect(wallet.balance).toBe(1210);
    expect(tx.walletCredit.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orderId: 'order-1', amount: 210 }),
    });
  });

  it('takes the commission on (approved bill - costs) and records the costs as approved', async () => {
    const { service, tx, wallet } = build();
    await service.settleApprovedCompletion(
      'order-1',
      { bill: 2500, tip: 50, expenses: [{ label: 'Capacitor', amount: 500 }] },
      PARTNER,
      ADMIN,
    );
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'order-1' },
      data: {
        totalPrice: 2500,
        additionalPrice: -400,
        dueAmount: 2500,
        adminCommission: 200,
      },
    });
    // 10% of (2500 - 500).
    expect(wallet.balance).toBe(800);
    expect(tx.orderExpenseClaim.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'APPROVED',
        approvedTotal: 500,
        commissionBefore: 250,
        commissionAfter: 200,
      }),
    });
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tipAmount: 50, hasTip: true }),
      }),
    );
  });

  it('approves nothing on an order that is no longer running', async () => {
    const { service, tx } = build({ orderStatus: 'CANCELLED' });
    await expect(
      service.settleApprovedCompletion(
        'order-1',
        { bill: 2900, tip: 0, expenses: [] },
        PARTNER,
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('only records an online request and leaves the order running', async () => {
    const { service, prisma, tx } = build();
    await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
    expect(prisma.order.update).toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('refuses online payment for a client who never verified their number by OTP', async () => {
    const { service, prisma } = build({
      client: { userId: CLIENT.id, user: { isVerified: false } },
    });
    await expect(
      service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER),
    ).rejects.toThrow('cannot pay online');
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('still takes cash from a client who never verified (sent to an admin)', async () => {
    const { service, prisma } = build({
      client: { userId: CLIENT.id, user: { isVerified: false } },
    });
    await service.complete('order-1', { paymentMode: 'CASH' }, PARTNER);
    expect(prisma.orderStatusRequest.create).toHaveBeenCalled();
  });

  it('does not take a reported tip for an online payment', async () => {
    const { service } = build();
    await expect(
      service.complete(
        'order-1',
        { paymentMode: 'ONLINE', tipAmount: 80 },
        PARTNER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a second completion while the client has not paid', async () => {
    const { service } = build({
      paymentMode: 'ONLINE',
      confirmationStatus: 'PENDING',
      paymentCreatedAt: new Date(),
    });
    await expect(
      service.complete('order-1', { paymentMode: 'CASH' }, PARTNER),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses payment from anyone but the client', async () => {
    const { service } = build({
      paymentMode: 'ONLINE',
      confirmationStatus: 'PENDING',
      paymentCreatedAt: new Date(),
    });
    await expect(
      service.payOnline('order-1', { method: 'BKASH' }, PARTNER),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses payment when no online payment was requested', async () => {
    const { service } = build();
    await expect(
      service.payOnline('order-1', { method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("charges due + tip, completes the order and puts the partner's share in the wallet", async () => {
    const { service, gateway, tx, wallet } = build({
      paymentMode: 'ONLINE',
      confirmationStatus: 'PENDING',
      paymentCreatedAt: new Date(),
    });
    const before = Date.now();
    await service.payOnline(
      'order-1',
      { method: 'NAGAD', tipAmount: 100 },
      CLIENT,
    );
    expect(gateway.charge).toHaveBeenCalledWith({
      method: 'NAGAD',
      amount: 3000,
      orderId: 'order-1',
    });
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ orderStatus: 'COMPLETED' }),
      }),
    );
    // +3000 received online (bill + tip), −290 commission.
    expect(wallet.balance).toBe(3710);
    const credit = tx.walletCredit.create.mock.calls[0][0].data;
    expect(credit).toEqual(
      expect.objectContaining({
        partnerId: 'partner-profile',
        orderId: 'order-1',
        amount: 2710,
      }),
    );
    // Withdrawable after the 7-day clearance.
    expect(credit.availableAt.getTime()).toBeGreaterThanOrEqual(
      before + 7 * 24 * 60 * 60 * 1000,
    );
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalCompletedOrders: { increment: 1 },
        }),
      }),
    );
  });

  it('does not complete twice when the payment was already claimed', async () => {
    const { service, tx } = build({
      paymentMode: 'ONLINE',
      confirmationStatus: 'PENDING',
      paymentCreatedAt: new Date(),
    });
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.payOnline('order-1', { method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  describe('revision (7-day warranty)', () => {
    const revisionStart = new Date('2026-11-20T10:00:00.000Z');
    const firstCompletion = new Date('2026-11-18T10:00:00.000Z');
    const inRevision = {
      revisions: [{ revisionStatus: 'REQUESTED', createdAt: revisionStart }],
      paymentMode: 'CASH',
      tipAmount: 50,
      paymentCreatedAt: firstCompletion,
      completedAt: firstCompletion,
      dueAmount: 0,
      advancePaid: 2900,
    };
    const finishDto = {
      reason: 'Gas leak missed in the first service',
      wasQualityIssue: true,
    };

    it('closes the revision and the order again without a new payment or commission, keeping the reason', async () => {
      const { service, tx } = build(inRevision);
      await service.finishRevision('order-1', finishDto, PARTNER);
      expect(tx.serviceRevision.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { completionReason: finishDto.reason, wasQualityIssue: true },
        }),
      );
      expect(tx.serviceRevision.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ revisionStatus: 'COMPLETED' }),
        }),
      );
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { orderStatus: 'COMPLETED' } }),
      );
      expect(tx.order.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ confirmationStatus: 'CONFIRMED' }),
        }),
      );
      expect(tx.partnerProfile.update).not.toHaveBeenCalled();
    });

    it('asks how the client pays when extra charges were added during the revision', async () => {
      const { service } = build({
        ...inRevision,
        dueAmount: 1500,
        totalPrice: 4400,
      });
      await expect(
        service.finishRevision('order-1', finishDto, PARTNER),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('settles revision extras in cash: only their commission, warranty clock and tip kept', async () => {
      const { service, tx, wallet } = build({
        ...inRevision,
        dueAmount: 1500,
        totalPrice: 4400,
        adminCommission: 440,
      });
      tx.extraChargeRequest.findMany.mockResolvedValue([{ totalAmount: 1500 }]);
      await service.finishRevision(
        'order-1',
        { ...finishDto, paymentMode: 'CASH' },
        PARTNER,
      );

      expect(tx.extraChargeRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ createdAt: { gte: revisionStart } }),
        }),
      );
      // 10% of 1500 only; the first job's 290 was taken at the first completion, and its advance not counted again.
      expect(wallet.balance).toBe(850);
      expect(tx.orderAdvancePayment.aggregate).not.toHaveBeenCalled();
      expect(tx.walletCredit.create).not.toHaveBeenCalled();
      const orderData = tx.order.update.mock.calls[0][0].data;
      expect(orderData).toEqual(
        expect.objectContaining({
          orderStatus: 'COMPLETED',
          dueAmount: 0,
          paymentStatus: 'PAID',
        }),
      );
      expect(orderData.completedAt).toBeUndefined();
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tipAmount: 50 }),
        }),
      );
    });

    it('sends revision extras to the client to pay online and keeps the order running', async () => {
      const { service, tx } = build({
        ...inRevision,
        dueAmount: 1500,
        totalPrice: 4400,
      });
      await service.finishRevision(
        'order-1',
        { ...finishDto, paymentMode: 'ONLINE' },
        PARTNER,
      );
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ paymentMode: 'ONLINE' }),
        }),
      );
      // The settlement is recorded, but the order itself must not be completed yet.
      expect(tx.order.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ orderStatus: 'COMPLETED' }),
        }),
      );
    });

    it('pays revision extras online: the extras less their commission go into the wallet', async () => {
      const { service, tx, wallet } = build({
        ...inRevision,
        dueAmount: 1500,
        totalPrice: 4400,
        paymentMode: 'ONLINE',
        confirmationStatus: 'PENDING',
        tipAmount: 50,
        paymentCreatedAt: firstCompletion,
      });
      tx.extraChargeRequest.findMany.mockResolvedValue([{ totalAmount: 1500 }]);
      await service.payOnline('order-1', { method: 'BKASH' }, CLIENT);
      // +1500 online, −150 commission on the extras; the first job is not counted again.
      expect(wallet.balance).toBe(2350);
      expect(tx.walletCredit.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ amount: 1350 }),
      });
    });

    it('will not finish while an extra-charge request is unanswered', async () => {
      const { service, prisma } = build(inRevision);
      prisma.extraChargeRequest.count.mockResolvedValue(1);
      await expect(
        service.finishRevision('order-1', finishDto, PARTNER),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('lets only the partner handling the order finish it', async () => {
      const { service } = build(inRevision);
      await expect(
        service.finishRevision('order-1', finishDto, CLIENT),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses when there is no revision in progress', async () => {
      const { service } = build({ revisions: [] });
      await expect(
        service.finishRevision('order-1', finishDto, PARTNER),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('will not bill an order in revision a second time through Work Complete', async () => {
      const { service } = build(inRevision);
      await expect(
        service.complete('order-1', { paymentMode: 'CASH' }, PARTNER),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});

/** Owner, 2026-12-10: completing, paying and finishing a revision all reach the people on the order. */
describe('completion notifications', () => {
  const noticeOf = (notifier: { notifyOrder: jest.Mock }) =>
    notifier.notifyOrder.mock.calls.map(
      ([, notice]: [string, { to: string[]; text: string }]) => notice,
    );

  it('tells the order when a cash Work Complete goes to an admin', async () => {
    const { service, notifier } = build();
    await service.complete(
      'order-1',
      { paymentMode: 'CASH', billAmount: 2700 },
      PARTNER,
    );
    expect(noticeOf(notifier)[0].text).toContain('Work Complete request');
  });

  it('tells the client what is left to pay online', async () => {
    const { service, notifier } = build();
    await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
    expect(noticeOf(notifier)[0]).toMatchObject({
      to: ['CLIENT', 'COUNSELOR'],
    });
    expect(noticeOf(notifier)[0].text).toContain('payment due');
  });

  it('tells everyone when the admin approves the completion', async () => {
    const { service, notifier } = build();
    await service.settleApprovedCompletion(
      'order-1',
      { bill: 2700, tip: 100, expenses: [] },
      PARTNER,
      ADMIN,
    );
    expect(noticeOf(notifier)[0].to).toEqual([
      'CLIENT',
      'PARTNER',
      'SPECIALIST',
      'COUNSELOR',
    ]);
    expect(noticeOf(notifier)[0].text).toContain('Order completed');
  });

  it('tells everyone when the client pays online', async () => {
    const { service, notifier } = build({
      paymentMode: 'ONLINE',
      confirmationStatus: 'PENDING',
      paymentCreatedAt: new Date(),
    });
    await service.payOnline(
      'order-1',
      { method: 'BKASH', tipAmount: 50 } as never,
      CLIENT,
    );
    expect(noticeOf(notifier)[0].text).toContain('Payment complete');
  });

  it('tells everyone when a revision is finished', async () => {
    const { service, notifier } = build({
      revisions: [
        { revisionStatus: 'REQUESTED', createdAt: new Date('2026-12-01') },
      ],
      dueAmount: 0,
    });
    await service.finishRevision(
      'order-1',
      { reason: 'Fixed again', wasQualityIssue: false },
      PARTNER,
    );
    expect(noticeOf(notifier)[0].text).toBe('Revision work finished');
  });

  /*
   * A client who paid the whole bill in advance leaves ৳0 due. Before this, Work Complete still parked the
   * order in "waiting for the client to pay online": a ৳0 payment card nobody could send, so the order
   * stayed Active for ever.
   */
  describe('an order the client already paid for in full', () => {
    const prepaid = { dueAmount: 0, advancePaid: 2900 };

    it('completes as soon as the partner finishes the work', async () => {
      const { service, tx } = build(prepaid);
      await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            orderStatus: 'COMPLETED',
            dueAmount: 0,
            paymentStatus: 'PAID',
          }),
        }),
      );
    });

    it('charges the client nothing more', async () => {
      const { service, gateway } = build(prepaid);
      await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
      expect(gateway.charge).not.toHaveBeenCalled();
    });

    it('frees an order already stuck waiting for a ৳0 payment', async () => {
      const { service, tx } = build({
        ...prepaid,
        paymentMode: 'ONLINE',
        confirmationStatus: 'PENDING',
        paymentCreatedAt: new Date(),
      });
      await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ orderStatus: 'COMPLETED' }),
        }),
      );
    });

    it('completes only once, however many times it is sent', async () => {
      const { service, tx } = build(prepaid);
      await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
      tx.order.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(
        service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('does not promise a payment that already happened in the status note', async () => {
      const { service, prisma } = build(prepaid);
      await service.complete(
        'order-1',
        { paymentMode: 'ONLINE', note: 'The fan has been fixed' },
        PARTNER,
      );
      const log = prisma.orderStatusLog.create.mock.calls[0]?.[0] as
        { data: { reason: string } } | undefined;
      expect(log?.data.reason).toBe('The fan has been fixed');
    });
  });

  /*
   * Digital work is handed to the client as a link, so the client -- not the partner -- says when it is good
   * (owner, 2026-12-29). Even a fully paid digital order waits for that word; Home & Field above is untouched.
   */
  describe('a digital order the client already paid for in full', () => {
    const digital = {
      serviceKind: 'DIGITAL',
      dueAmount: 0,
      advancePaid: 2900,
    };
    const link = 'https://drive.google.com/file/d/abc/view';

    it('waits for the client to accept instead of completing itself', async () => {
      const { service, tx, prisma } = build(digital);
      await service.complete(
        'order-1',
        { paymentMode: 'ONLINE', deliveryLink: link },
        PARTNER,
      );
      // The waiting state is written; nothing settles the order.
      expect(prisma.order.update).toHaveBeenCalled();
      expect(tx.order.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ orderStatus: 'COMPLETED' }),
        }),
      );
    });

    it('completes when the client accepts the work', async () => {
      const { service, tx } = build({
        ...digital,
        paymentMode: 'ONLINE',
        confirmationStatus: 'PENDING',
      });
      await service.acceptDelivery('order-1', CLIENT.id);
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            orderStatus: 'COMPLETED',
            dueAmount: 0,
            paymentStatus: 'PAID',
          }),
        }),
      );
    });

    it('accepts only once, however many times it is pressed', async () => {
      const { service, tx } = build({
        ...digital,
        paymentMode: 'ONLINE',
        confirmationStatus: 'PENDING',
      });
      tx.order.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(
        service.acceptDelivery('order-1', CLIENT.id),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses to accept an order that still owes money: that one is paid, not accepted', async () => {
      const { service } = build({
        serviceKind: 'DIGITAL',
        dueAmount: 1500,
        paymentMode: 'ONLINE',
        confirmationStatus: 'PENDING',
      });
      await expect(
        service.acceptDelivery('order-1', CLIENT.id),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses to accept an order that is not waiting for anything', async () => {
      const { service } = build(digital);
      await expect(
        service.acceptDelivery('order-1', CLIENT.id),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  /* The money still due must keep the old behaviour exactly: the order waits for the client. */
  describe('an order with money still due', () => {
    it('still waits for the client to pay online', async () => {
      const { service, tx, prisma } = build({
        dueAmount: 1,
        advancePaid: 2899,
      });
      await service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER);
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(prisma.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ confirmationStatus: 'PENDING' }),
        }),
      );
    });

    it('still refuses a second Work Complete while that payment is waiting', async () => {
      const { service } = build({
        dueAmount: 2900,
        paymentMode: 'ONLINE',
        confirmationStatus: 'PENDING',
        paymentCreatedAt: new Date(),
      });
      await expect(
        service.complete('order-1', { paymentMode: 'ONLINE' }, PARTNER),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});

/*
 * An order completed from the admin's status box keeps its bill: COMPLETED, money still due, the online
 * payment row still PENDING. Before the fix the client's "Accept & Pay" and the office's approval of their
 * bKash send money were both refused with "This order is not waiting for an online payment", so that bill
 * could never be paid. ("complete means paid", owner 2026-12-13.)
 */
describe('an order completed while money was still due', () => {
  const stuck = {
    orderStatus: 'COMPLETED',
    completedAt: new Date('2026-12-13T08:26:35.819Z'),
    totalPrice: 2500,
    dueAmount: 2500,
    adminCommission: 2000,
    commissionRate: 100,
    revisions: [],
    paymentMode: 'ONLINE',
    confirmationStatus: 'PENDING',
    tipAmount: 0,
    paymentCreatedAt: new Date('2026-11-18T10:00:00.000Z'),
  };

  it('lets the client pay it off', async () => {
    const { service, tx } = build(stuck);
    await service.payOnline('order-1', { method: 'BKASH' }, CLIENT);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dueAmount: 0, paymentStatus: 'PAID' }),
      }),
    );
  });

  it('lets the office approve the bKash send money', async () => {
    const { service, tx } = build(stuck);
    await service.confirmManualOnlinePayment('order-1', 101);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dueAmount: 0, paymentStatus: 'PAID' }),
      }),
    );
  });

  it('pays the partner without taking the commission a second time', async () => {
    const { service, tx, wallet } = build(stuck);
    await service.payOnline(
      'order-1',
      { method: 'BKASH', tipAmount: 101 },
      CLIENT,
    );
    // Bill 2500 + tip 101 reaches the partner, clearing like any other online credit.
    expect(tx.walletCredit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amount: 2601 }),
      }),
    );
    // The whole 2601 lands and nothing leaves: the ৳2,000 commission and the completed count were both
    // taken when the status box completed the order. A second commission would make this 1601.
    expect(wallet.balance).toBe(1000 + 2601);
    expect(tx.partnerProfile.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalCompletedOrders: { increment: 1 },
        }),
      }),
    );
  });

  it('refuses a second payment once it is settled', async () => {
    const { service, tx } = build(stuck);
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.payOnline('order-1', { method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('still refuses an order nobody has started', async () => {
    const { service } = build({ ...stuck, orderStatus: 'PENDING' });
    await expect(
      service.payOnline('order-1', { method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
