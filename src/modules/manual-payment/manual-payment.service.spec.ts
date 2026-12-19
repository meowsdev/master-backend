import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ManualPaymentService } from './manual-payment.service';

const PENDING_ORDER = {
  orderStatus: 'IN_PROGRESS',
  dueAmount: 4500,
  client: { userId: 'cust-user' },
  paymentMode: 'ONLINE',
  confirmationStatus: 'PENDING',
};

const PROOF = {
  purpose: 'ORDER_COMPLETION' as const,
  orderId: 'order-1',
  amount: 4500,
  tipAmount: 100,
  senderNumber: '01712345678',
  transactionId: 'CL7A4B2XYZ',
  screenshotUrl: '/uploads/payment-proofs/a.jpg',
};

const CLIENT = { id: 'cust-user', role: 'CLIENT' as never };
const ADMIN = { id: 'admin-1', role: 'ADMIN' as never };

function build(overrides: Record<string, unknown> = {}) {
  const prisma = {
    platformSetting: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(),
    },
    order: { findUnique: jest.fn().mockResolvedValue(PENDING_ORDER) },
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({ walletBalance: -750 }),
    },
    manualPayment: {
      count: jest.fn().mockResolvedValue(0),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({
        id: 'mp1',
        status: 'PENDING',
        createdAt: new Date(),
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    ...overrides,
  };
  const completion = {
    confirmManualOnlinePayment: jest.fn().mockResolvedValue({ id: 'order-1' }),
  };
  const advance = {
    confirmManualAdvance: jest.fn().mockResolvedValue({ dueAmount: 0 }),
  };
  const wallet = {
    confirmManualDue: jest.fn().mockResolvedValue({ dueAmount: 0 }),
  };
  const notifications = { notify: jest.fn().mockResolvedValue({ id: 'n1' }) };
  const alerts = {
    manualPaymentCreated: jest.fn(),
    manualPaymentAnswered: jest.fn(),
  };
  return {
    prisma,
    completion,
    advance,
    wallet,
    notifications,
    alerts,
    service: new ManualPaymentService(
      prisma as never,
      completion as never,
      advance as never,
      wallet as never,
      notifications as never,
      alerts as never,
    ),
  };
}

describe('ManualPaymentService', () => {
  it('shows the default bKash number until an admin sets one', async () => {
    const { service } = build();
    await expect(service.bkashNumber()).resolves.toEqual({
      bkashNumber: '01844909222',
    });
  });

  it('keeps the proof waiting and pays nothing yet', async () => {
    const { service, prisma, completion } = build();
    await service.submit(PROOF, CLIENT);
    expect(prisma.manualPayment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        data: expect.objectContaining({
          status: 'PENDING',
          amount: 4500,
          tipAmount: 100,
        }),
      }),
    );
    expect(completion.confirmManualOnlinePayment).not.toHaveBeenCalled();
  });

  it('refuses a transaction id that was used before', async () => {
    const { service, prisma } = build();
    prisma.manualPayment.findUnique.mockResolvedValue({ id: 'old' });
    await expect(service.submit(PROOF, CLIENT)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses a second proof while one is still being checked', async () => {
    const { service, prisma } = build();
    prisma.manualPayment.count.mockResolvedValue(1);
    await expect(service.submit(PROOF, CLIENT)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses a bill paid in part: the whole due is sent', async () => {
    const { service } = build();
    await expect(
      service.submit({ ...PROOF, amount: 1000 }, CLIENT),
    ).rejects.toThrow('in full');
  });

  it('completes the order only when the office approves it', async () => {
    const { service, completion, prisma } = build();
    prisma.manualPayment.findUnique.mockResolvedValue({
      id: 'mp1',
      purpose: 'ORDER_COMPLETION',
      status: 'PENDING',
      payerId: 'cust-user',
      orderId: 'order-1',
      amount: 4500,
      tipAmount: 100,
      transactionId: 'CL7A4B2XYZ',
    });
    await expect(service.approve('mp1', ADMIN)).resolves.toEqual({
      id: 'mp1',
      status: 'APPROVED',
    });
    expect(completion.confirmManualOnlinePayment).toHaveBeenCalledWith(
      'order-1',
      100,
    );
  });

  it('puts the payment back on the queue when the settlement fails', async () => {
    const { service, completion, prisma } = build();
    prisma.manualPayment.findUnique.mockResolvedValue({
      id: 'mp1',
      purpose: 'ORDER_COMPLETION',
      status: 'PENDING',
      payerId: 'cust-user',
      orderId: 'order-1',
      amount: 4500,
      tipAmount: 0,
      transactionId: 'T1',
    });
    completion.confirmManualOnlinePayment.mockRejectedValue(new Error('boom'));
    await expect(service.approve('mp1', ADMIN)).rejects.toThrow('boom');
    expect(prisma.manualPayment.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        data: expect.objectContaining({ status: 'PENDING' }),
      }),
    );
  });

  it('answers a payment only once', async () => {
    const { service, prisma } = build();
    prisma.manualPayment.findUnique.mockResolvedValue({
      id: 'mp1',
      purpose: 'PARTNER_DUE',
      status: 'APPROVED',
      payerId: 'p1',
      orderId: null,
      amount: 750,
      tipAmount: 0,
      transactionId: 'T2',
    });
    await expect(service.approve('mp1', ADMIN)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('pays nothing when it is rejected, and tells the payer why', async () => {
    const { service, prisma, wallet, notifications } = build();
    prisma.manualPayment.findUnique.mockResolvedValue({
      id: 'mp1',
      purpose: 'PARTNER_DUE',
      status: 'PENDING',
      payerId: 'p1',
      orderId: null,
      amount: 750,
      tipAmount: 0,
      transactionId: 'T3',
    });
    await service.reject('mp1', 'the money did not arrive', ADMIN);
    expect(wallet.confirmManualDue).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'p1',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest matcher
        body: expect.stringContaining('the money did not arrive'),
      }),
    );
  });

  it('refuses a due payment bigger than the due', async () => {
    const { service } = build();
    await expect(
      service.submit(
        { ...PROOF, purpose: 'PARTNER_DUE', orderId: undefined, amount: 2000 },
        { id: 'p1', role: 'PARTNER' },
      ),
    ).rejects.toThrow('you cannot send more than that');
  });
});

/*
 * Who took the money on this order (owner, 2026-12-12): office information only — the client and the partner
 * never see it.
 */
describe('payment receipts', () => {
  const reviewedAt = new Date('2026-12-12T10:00:00.000Z');
  const decidedAt = new Date('2026-12-12T12:00:00.000Z');

  const withRows = () =>
    build({
      manualPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'mp1',
            amount: 4500,
            tipAmount: 100,
            transactionId: 'CL7A4B2XYZ',
            reviewedAt,
            reviewedById: 'staff-1',
          },
        ]),
      },
      orderStatusRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'sr1',
            toStatus: 'COMPLETED',
            billAmount: 2000,
            tipAmount: 0,
            clientPaidAmount: 2000,
            decidedById: 'staff-2',
            decidedByName: 'old name',
            decidedAt,
          },
        ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'staff-1',
            name: 'Counselor Karim',
            mobileNumber: '01711111111',
            role: 'COUNSELOR',
          },
          {
            id: 'staff-2',
            name: 'Admin Rahim',
            mobileNumber: '01722222222',
            role: 'ADMIN',
          },
        ]),
      },
    });

  it('tells staff who approved each payment, online and cash', async () => {
    const { service } = withRows();
    const rows = await service.receipts('order-1', ADMIN);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      method: 'ONLINE',
      amount: 4500,
      confirmedBy: {
        name: 'Counselor Karim',
        phone: '01711111111',
        role: 'COUNSELOR',
      },
    });
    expect(rows[1]).toMatchObject({
      method: 'CASH',
      amount: 2000,
      confirmedBy: { name: 'Admin Rahim', phone: '01722222222', role: 'ADMIN' },
    });
  });

  it('is refused to the client and to the partner', async () => {
    const { service } = withRows();
    await expect(service.receipts('order-1', CLIENT)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.receipts('order-1', { id: 'p1', role: 'PARTNER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
