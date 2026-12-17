import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  OrderExpenseClaimService,
  commissionAfterExpenses,
} from './order-expense-claim.service';
import type { Actor } from '../../common/actor';

const PARTNER: Actor = { id: 'partner-user', role: 'PARTNER' };
const SPECIALIST: Actor = { id: 'tech-user', role: 'SPECIALIST' };
const ADMIN: Actor = { id: 'admin-user', role: 'ADMIN' };

interface Setup {
  /** Claims waiting for review. */
  pending?: number;
  /** The latest approved claim, if any. */
  lastApproved?: { reviewedAt: Date; createdAt: Date } | null;
  /** Costs approved by earlier claims, added up. */
  approvedSoFar?: number;
  /** Extra charges approved after the latest approved claim (a revision billed more work). */
  extrasSince?: number;
  /** An online job settled since online money reaches the wallet has a credit; an older one has none. */
  walletCredits?: number;
}

function build(
  orderOverrides: Record<string, unknown> = {},
  {
    pending = 0,
    lastApproved = null,
    approvedSoFar = 0,
    extrasSince = 0,
    walletCredits = 0,
  }: Setup = {},
) {
  const order = {
    id: 'o1',
    totalPrice: 5000,
    adminCommission: 500,
    commissionRate: 10,
    completedAt: new Date('2026-11-21T10:00:00Z'),
    partnerId: 'pp1',
    partner: { userId: PARTNER.id },
    specialist: { userId: SPECIALIST.id },
    paymentAndTip: { paymentMode: 'CASH' },
    revisions: [],
    ...orderOverrides,
  };
  const tx = {
    orderExpenseClaim: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'c1' }),
    },
    order: { update: jest.fn() },
    partnerProfile: {
      update: jest.fn().mockResolvedValue({ walletBalance: 200 }),
    },
    // An online job's credit still in its clearance period (none for a cash job).
    walletCredit: {
      findFirst: jest
        .fn()
        .mockResolvedValue(walletCredits > 0 ? { id: 'credit1' } : null),
      update: jest.fn(),
    },
  };
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    walletCredit: { count: jest.fn().mockResolvedValue(walletCredits) },
    extraChargeRequest: { count: jest.fn().mockResolvedValue(extrasSince) },
    orderExpenseClaim: {
      count: jest.fn().mockResolvedValue(pending),
      findFirst: jest.fn().mockResolvedValue(lastApproved),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { approvedTotal: approvedSoFar } }),
      findUnique: jest.fn().mockResolvedValue({ id: 'c1', orderId: 'o1' }),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)),
      delete: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  return { service: new OrderExpenseClaimService(prisma as never), tx, prisma };
}

const parts = {
  items: [
    { label: '  Capacitor  ', amount: 1200 },
    { label: 'Gas', amount: 800 },
  ],
};

describe('commission after costs', () => {
  it('takes the order rate (10%) of total minus costs', () => {
    expect(
      commissionAfterExpenses({ totalPrice: 5000, commissionRate: 10 }, 2000),
    ).toBe(300);
  });

  it("uses the partner's own percent: ৳5000 job, ৳2000 parts, 30% → ৳900", () => {
    expect(
      commissionAfterExpenses({ totalPrice: 5000, commissionRate: 30 }, 2000),
    ).toBe(900);
  });

  it('never goes below zero', () => {
    expect(
      commissionAfterExpenses({ totalPrice: 5000, commissionRate: 30 }, 5000),
    ).toBe(0);
  });
});

describe('costs after the order is closed', () => {
  // Costs are written in the Work Complete / Revision Done / Cancel form (order-expense-claim.at-close.spec.ts).
  it('cannot be sent by the partner or the specialist themselves: they ask an admin', async () => {
    for (const actor of [PARTNER, SPECIALIST]) {
      const { service, prisma } = build();
      await expect(service.submit('o1', parts, actor)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.orderExpenseClaim.create).not.toHaveBeenCalled();
    }
  });

  it('an admin cannot add them to a completed order: they close with the work', async () => {
    const { service, prisma } = build();
    await expect(service.submit('o1', parts, ADMIN)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.orderExpenseClaim.create).not.toHaveBeenCalled();
  });

  it('on a cancelled order that took cash an admin still adds them, approved in the same step', async () => {
    const { service, prisma, tx } = build({
      orderStatus: 'CANCELLED',
      completedAt: null,
      cancelPaidAmount: 5000,
      paymentAndTip: null,
    });
    await service.submit('o1', parts, ADMIN);
    expect(prisma.orderExpenseClaim.create.mock.calls[0][0].data).toMatchObject(
      { submittedById: ADMIN.id, status: 'PENDING', claimedTotal: 2000 },
    );
    expect(tx.orderExpenseClaim.updateMany.mock.calls[0][0].data).toMatchObject(
      { status: 'APPROVED', approvedTotal: 2000, commissionAfter: 300 },
    );
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { adminCommission: 300 },
    });
  });

  it('a counselor cannot add them: they write the costs while completing the work', async () => {
    const { service, prisma } = build();
    await expect(
      service.submit('o1', parts, { id: 'counselor-user', role: 'COUNSELOR' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.orderExpenseClaim.create).not.toHaveBeenCalled();
  });

  it('an admin cannot add them to an order that is neither complete nor a paid cancel', async () => {
    await expect(
      build({ completedAt: null }).service.submit('o1', parts, ADMIN),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('on a cancelled order an admin adds them against the cash paid', async () => {
    const cancelled = {
      orderStatus: 'CANCELLED',
      completedAt: null,
      cancelPaidAmount: 1000,
      paymentAndTip: null,
    };
    const { service, prisma } = build(cancelled);
    // ৳2000 of costs on ৳1000 paid: refused, and the claim it made is removed again.
    await expect(service.submit('o1', parts, ADMIN)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.orderExpenseClaim.delete).toHaveBeenCalled();
  });

  it('tells the partner and the specialist they cannot send costs now', async () => {
    const { service } = build();
    await expect(service.status('o1', PARTNER)).resolves.toMatchObject({
      canSubmit: false,
    });
  });
});

describe('admin approval', () => {
  const reviewed = {
    items: [
      { label: 'Capacitor', amount: 1000 },
      { label: 'Gas', amount: 1000 },
    ],
    note: 'checked',
  };

  it("takes a revision's parts out of its extra work the same way, at the partner's percent", async () => {
    // ৳5000 job at 30% with ৳2000 parts approved: commission 30% of 3000 = 900. The revision billed ৳2000
    // extra (+600 commission → 1500 on a ৳7000 bill) and used ৳500 of parts.
    const { service, tx } = build(
      { totalPrice: 7000, adminCommission: 1500, commissionRate: 30 },
      { approvedSoFar: 2000 },
    );
    await service.approve(
      'c1',
      { items: [{ label: 'Valve', amount: 500 }] },
      ADMIN,
    );
    // 30% of (7000 − 2000 − 500) = 1350: the extra work is commissioned on its profit too (2000 − 500 = 1500 → 450).
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { adminCommission: 1350 },
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { walletBalance: { increment: 150 } } }),
    );
  });

  it('refuses approved costs that with the earlier ones exceed the bill', async () => {
    const { service } = build({}, { approvedSoFar: 4500 });
    await expect(service.approve('c1', reviewed, ADMIN)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('lowers the commission to the rate of (total - approved costs) and gives a cash job the difference back', async () => {
    const { service, tx } = build();
    await service.approve('c1', reviewed, ADMIN);
    expect(tx.orderExpenseClaim.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'APPROVED',
          approvedTotal: 2000,
          commissionBefore: 500,
          commissionAfter: 300,
          reviewedById: ADMIN.id,
        }),
      }),
    );
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { adminCommission: 300 },
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { walletBalance: { increment: 200 } } }),
    );
  });

  it('only changes the commission of an online job settled before wallet credits (the platform kept it)', async () => {
    const { service, tx } = build({ paymentAndTip: { paymentMode: 'BKASH' } });
    await service.approve('c1', reviewed, ADMIN);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { adminCommission: 300 },
    });
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
  });

  it('refunds the commission difference to the wallet of an online job whose commission left the wallet', async () => {
    const { service, tx } = build(
      { paymentAndTip: { paymentMode: 'BKASH' } },
      { walletCredits: 1 },
    );
    await service.approve('c1', reviewed, ADMIN);
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { walletBalance: { increment: 200 } } }),
    );
  });

  it('holds the refunded commission of an online job with the rest of its money until clearance', async () => {
    // ৳6000 job paid by bKash: credit 6400 clearing. ৳2000 of parts approved → ৳200 back, which must clear with it.
    const { service, tx } = build(
      { paymentAndTip: { paymentMode: 'BKASH' } },
      { walletCredits: 1 },
    );
    await service.approve('c1', reviewed, ADMIN);
    expect(tx.walletCredit.update).toHaveBeenCalledWith({
      where: { id: 'credit1' },
      data: { amount: { increment: 200 } },
    });
  });

  it('adds nothing to clearance for a cash job: the refund only lowers its due', async () => {
    const { service, tx } = build();
    await service.approve('c1', reviewed, ADMIN);
    expect(tx.walletCredit.update).not.toHaveBeenCalled();
  });

  it('refuses costs above the order total', async () => {
    const { service } = build();
    await expect(
      service.approve(
        'c1',
        { items: [{ label: 'Parts', amount: 6000 }] },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('applies a claim once even on a double click', async () => {
    const { service, tx } = build();
    tx.orderExpenseClaim.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.approve('c1', reviewed, ADMIN)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});
