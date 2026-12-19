import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PartnerWithdrawalService } from './partner-withdrawal.service';
import {
  clearanceSchedule,
  heldWithdrawalMessage,
  withdrawableFrom,
} from './wallet-ledger';

const bkash = {
  amount: 1000,
  method: 'BKASH' as const,
  accountNumber: ' 01712345678 ',
  accountName: ' Rahim ',
};

/* The row withdrawalRequest reads back. null stands for "no such request of this partner's": the tests for
   cancelling and paying somebody else's request pass it. */
type WithdrawalRow = {
  id: string;
  partnerId: string;
  amount: number;
  status: string;
} | null;

const PENDING_REQUEST: WithdrawalRow = {
  id: 'w1',
  partnerId: 'p1',
  amount: 1000,
  status: 'PENDING',
};

function build({
  balance = 3000,
  clearing = 0,
  credits = [] as Array<{ amount: number; availableAt: Date }>,
  openRequests = 0,
  held = 1,
  request = PENDING_REQUEST,
  claimed = 1,
} = {}) {
  const tx = {
    withdrawalRequest: {
      count: jest.fn().mockResolvedValue(openRequests),
      create: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: 'w1', ...data }),
        ),
      findFirst: jest.fn().mockResolvedValue(request),
      updateMany: jest.fn().mockResolvedValue({ count: claimed }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(request),
    },
    walletCredit: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: clearing } }),
      findMany: jest.fn().mockResolvedValue(credits),
    },
    partnerProfile: {
      updateMany: jest.fn().mockResolvedValue({ count: held }),
      update: jest.fn().mockResolvedValue({ walletBalance: balance + 1000 }),
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'p1', walletBalance: balance }),
    },
  };
  const prisma = {
    ...tx,
    partnerProfile: {
      ...tx.partnerProfile,
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'p1', walletBalance: balance }),
    },
    withdrawalRequest: {
      ...tx.withdrawalRequest,
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  return { service: new PartnerWithdrawalService(prisma as never), tx, prisma };
}

describe('withdrawable balance', () => {
  it('is the balance less what is still clearing, never below zero', () => {
    expect(withdrawableFrom(3000, 0)).toBe(3000);
    expect(withdrawableFrom(3000, 1200)).toBe(1800);
    expect(withdrawableFrom(1000, 1200)).toBe(0);
    expect(withdrawableFrom(-400, 0)).toBe(0);
  });
});

describe('PartnerWithdrawalService', () => {
  it('holds the amount out of the wallet only if the cleared balance covers it, and records the request', async () => {
    const { service, tx } = build({ clearing: 500 });
    const created = await service.request('user-1', bkash);
    // Atomic: the WHERE needs balance ≥ amount + still clearing, so two requests cannot take the same money.
    expect(tx.partnerProfile.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', walletBalance: { gte: 1500 } },
      data: { walletBalance: { decrement: 1000 } },
    });
    expect(created).toMatchObject({
      partnerId: 'p1',
      amount: 1000,
      method: 'BKASH',
      accountNumber: '01712345678',
      accountName: 'Rahim',
      bankName: null,
    });
  });

  it('refuses more than the cleared balance', async () => {
    const { service, tx } = build({ held: 0 });
    await expect(service.request('user-1', bkash)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.withdrawalRequest.create).not.toHaveBeenCalled();
  });

  it('refuses less than the minimum', async () => {
    const { service } = build();
    await expect(
      service.request('user-1', { ...bkash, amount: 100 }),
    ).rejects.toThrow('smallest withdrawal');
  });

  it('allows one waiting request at a time', async () => {
    const { service, tx } = build({ openRequests: 1 });
    await expect(service.request('user-1', bkash)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.partnerProfile.updateMany).not.toHaveBeenCalled();
  });

  it('gives the amount back when the partner cancels', async () => {
    const { service, tx } = build();
    await service.cancel('user-1', 'w1');
    expect(tx.withdrawalRequest.findFirst).toHaveBeenCalledWith({
      where: { id: 'w1', partnerId: 'p1' },
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { walletBalance: { increment: 1000 } } }),
    );
  });

  it("cannot cancel another partner's request", async () => {
    const { service } = build({ request: null });
    await expect(service.cancel('user-1', 'w1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('marks paid without touching the wallet (the amount was held when asked)', async () => {
    const { service, tx } = build();
    await service.markPaid('w1', 'admin-1', ' TRX123 ');
    expect(tx.withdrawalRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'w1', status: 'PENDING' },
      data: expect.objectContaining({
        status: 'PAID',
        transactionRef: 'TRX123',
        reviewedById: 'admin-1',
      }),
    });
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
  });

  it('gives the amount back on rejection', async () => {
    const { service, tx } = build();
    await service.reject('w1', 'admin-1', 'Wrong number');
    expect(tx.withdrawalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'REJECTED',
          reviewNote: 'Wrong number',
        }),
      }),
    );
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { walletBalance: { increment: 1000 } } }),
    );
  });

  it('answers a request once', async () => {
    const { service, tx } = build({ claimed: 0 });
    await expect(service.reject('w1', 'admin-1', 'x')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
  });

  it('shows only what is still in the wallet as clearing', async () => {
    const { service } = build();
    // A due used part of the credit: 800 left in the wallet, 1200 still clearing.
    (
      service as unknown as {
        prisma: { walletCredit: { aggregate: jest.Mock } };
      }
    ).prisma.walletCredit.aggregate.mockResolvedValue({
      _sum: { amount: 1200 },
    });
    await expect(service.balance('p1', 800)).resolves.toMatchObject({
      availableForWithdrawal: 0,
      pendingClearance: 800,
      minWithdrawal: 500,
    });
  });
});

describe('held online money (revision period)', () => {
  const NOW = new Date('2026-12-08T12:00:00Z');
  const inDays = (days: number) =>
    new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);

  it('says when each part of the held money can be withdrawn', async () => {
    const walletCredit = {
      findMany: jest.fn().mockResolvedValue([
        { amount: 1000, availableAt: inDays(3) },
        { amount: 500, availableAt: inDays(5) },
      ]),
    };
    await expect(
      clearanceSchedule({ walletCredit } as never, 'p1', 2000, NOW),
    ).resolves.toEqual([
      { amount: 1000, availableAt: inDays(3) },
      { amount: 500, availableAt: inDays(5) },
    ]);
  });

  it('never promises money a due already used', async () => {
    // 1500 credited but only 800 left in the wallet: the first credit frees nothing, the second the 800.
    const walletCredit = {
      findMany: jest.fn().mockResolvedValue([
        { amount: 1000, availableAt: inDays(3) },
        { amount: 500, availableAt: inDays(5) },
      ]),
    };
    await expect(
      clearanceSchedule({ walletCredit } as never, 'p1', 800, NOW),
    ).resolves.toEqual([
      { amount: 300, availableAt: inDays(3) },
      { amount: 500, availableAt: inDays(5) },
    ]);
  });

  it('explains a refusal: how much now, and the rest after how many days', () => {
    expect(
      heldWithdrawalMessage({
        asked: 2000,
        walletBalance: 2000,
        available: 500,
        schedule: [{ amount: 1500, availableAt: inDays(3) }],
        now: NOW,
      }),
    ).toBe(
      'You can withdraw at most ৳500 now. You can withdraw the remaining ৳1,500 in 3 more days, because the revision period for that money has not ended yet.',
    );
    expect(
      heldWithdrawalMessage({
        asked: 9000,
        walletBalance: 2000,
        available: 500,
        schedule: [],
        now: NOW,
      }),
    ).toBe('Your balance is ৳2,000, you cannot withdraw more than that.');
  });

  it('refuses a withdrawal of held money with that explanation', async () => {
    const { service } = build({
      balance: 2000,
      clearing: 1500,
      held: 0,
      credits: [
        {
          amount: 1500,
          availableAt: new Date(Date.now() + 2.5 * 24 * 60 * 60 * 1000),
        },
      ],
    });
    await expect(
      service.request('u1', { ...bkash, amount: 2000 }),
    ).rejects.toThrow(
      'You can withdraw at most ৳500 now. You can withdraw the remaining ৳1,500 in 3 more days',
    );
  });

  it('shows the whole balance, held money included', async () => {
    const { service } = build({
      clearing: 1500,
      credits: [{ amount: 1500, availableAt: inDays(3) }],
    });
    await expect(service.balance('p1', 2000, NOW)).resolves.toMatchObject({
      totalBalance: 2000,
      availableForWithdrawal: 500,
      pendingClearance: 1500,
      upcomingClearances: [
        { amount: 1500, availableAt: inDays(3).toISOString() },
      ],
    });
  });
});
