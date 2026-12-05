import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ProviderWithdrawalService } from './provider-withdrawal.service';
import { clearanceSchedule, heldWithdrawalMessage, withdrawableFrom } from './wallet-ledger';

const bkash = { amount: 1000, method: 'BKASH' as const, accountNumber: ' 01712345678 ', accountName: ' Rahim ' };

function build({ balance = 3000, clearing = 0, credits = [] as Array<{ amount: number; availableAt: Date }>, openRequests = 0, held = 1, request = { id: 'w1', providerId: 'p1', amount: 1000, status: 'PENDING' } as Record<string, unknown> | null, claimed = 1 } = {}) {
  const tx = {
    withdrawalRequest: {
      count: jest.fn().mockResolvedValue(openRequests),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'w1', ...data })),
      findFirst: jest.fn().mockResolvedValue(request),
      updateMany: jest.fn().mockResolvedValue({ count: claimed }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(request),
    },
    walletCredit: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: clearing } }), findMany: jest.fn().mockResolvedValue(credits) },
    providerProfile: {
      updateMany: jest.fn().mockResolvedValue({ count: held }),
      update: jest.fn().mockResolvedValue({ walletBalance: balance + 1000 }),
      findUnique: jest.fn().mockResolvedValue({ id: 'p1', walletBalance: balance }),
    },
  };
  const prisma = {
    ...tx,
    providerProfile: { ...tx.providerProfile, findUnique: jest.fn().mockResolvedValue({ id: 'p1', walletBalance: balance }) },
    withdrawalRequest: { ...tx.withdrawalRequest, aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  return { service: new ProviderWithdrawalService(prisma as never), tx, prisma };
}

describe('withdrawable balance', () => {
  it('is the balance less what is still clearing, never below zero', () => {
    expect(withdrawableFrom(3000, 0)).toBe(3000);
    expect(withdrawableFrom(3000, 1200)).toBe(1800);
    expect(withdrawableFrom(1000, 1200)).toBe(0);
    expect(withdrawableFrom(-400, 0)).toBe(0);
  });
});

describe('ProviderWithdrawalService', () => {
  it('holds the amount out of the wallet only if the cleared balance covers it, and records the request', async () => {
    const { service, tx } = build({ clearing: 500 });
    const created = await service.request('user-1', bkash);
    // Atomic: the WHERE needs balance ≥ amount + still clearing, so two requests cannot take the same money.
    expect(tx.providerProfile.updateMany).toHaveBeenCalledWith({ where: { id: 'p1', walletBalance: { gte: 1500 } }, data: { walletBalance: { decrement: 1000 } } });
    expect(created).toMatchObject({ providerId: 'p1', amount: 1000, method: 'BKASH', accountNumber: '01712345678', accountName: 'Rahim', bankName: null });
  });

  it('refuses more than the cleared balance', async () => {
    const { service, tx } = build({ held: 0 });
    await expect(service.request('user-1', bkash)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.withdrawalRequest.create).not.toHaveBeenCalled();
  });

  it('refuses less than the minimum', async () => {
    const { service } = build();
    await expect(service.request('user-1', { ...bkash, amount: 100 })).rejects.toThrow('smallest withdrawal');
  });

  it('allows one waiting request at a time', async () => {
    const { service, tx } = build({ openRequests: 1 });
    await expect(service.request('user-1', bkash)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.providerProfile.updateMany).not.toHaveBeenCalled();
  });

  it('gives the amount back when the provider cancels', async () => {
    const { service, tx } = build();
    await service.cancel('user-1', 'w1');
    expect(tx.withdrawalRequest.findFirst).toHaveBeenCalledWith({ where: { id: 'w1', providerId: 'p1' } });
    expect(tx.providerProfile.update).toHaveBeenCalledWith(expect.objectContaining({ data: { walletBalance: { increment: 1000 } } }));
  });

  it("cannot cancel another provider's request", async () => {
    const { service } = build({ request: null });
    await expect(service.cancel('user-1', 'w1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('marks paid without touching the wallet (the amount was held when asked)', async () => {
    const { service, tx } = build();
    await service.markPaid('w1', 'admin-1', ' TRX123 ');
    expect(tx.withdrawalRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'w1', status: 'PENDING' },
      data: expect.objectContaining({ status: 'PAID', transactionRef: 'TRX123', reviewedById: 'admin-1' }),
    });
    expect(tx.providerProfile.update).not.toHaveBeenCalled();
  });

  it('gives the amount back on rejection', async () => {
    const { service, tx } = build();
    await service.reject('w1', 'admin-1', 'Wrong number');
    expect(tx.withdrawalRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REJECTED', reviewNote: 'Wrong number' }) }));
    expect(tx.providerProfile.update).toHaveBeenCalledWith(expect.objectContaining({ data: { walletBalance: { increment: 1000 } } }));
  });

  it('answers a request once', async () => {
    const { service, tx } = build({ claimed: 0 });
    await expect(service.reject('w1', 'admin-1', 'x')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.providerProfile.update).not.toHaveBeenCalled();
  });

  it('shows only what is still in the wallet as clearing', async () => {
    const { service } = build();
    // A due used part of the credit: 800 left in the wallet, 1200 still clearing.
    (service as unknown as { prisma: { walletCredit: { aggregate: jest.Mock } } }).prisma.walletCredit.aggregate.mockResolvedValue({ _sum: { amount: 1200 } });
    await expect(service.balance('p1', 800)).resolves.toMatchObject({ availableForWithdrawal: 0, pendingClearance: 800, minWithdrawal: 500 });
  });
});

describe('held online money (revision period)', () => {
  const NOW = new Date('2026-12-08T12:00:00Z');
  const inDays = (days: number) => new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);

  it('says when each part of the held money can be withdrawn', async () => {
    const walletCredit = { findMany: jest.fn().mockResolvedValue([{ amount: 1000, availableAt: inDays(3) }, { amount: 500, availableAt: inDays(5) }]) };
    await expect(clearanceSchedule({ walletCredit } as never, 'p1', 2000, NOW)).resolves.toEqual([
      { amount: 1000, availableAt: inDays(3) },
      { amount: 500, availableAt: inDays(5) },
    ]);
  });

  it('never promises money a due already used', async () => {
    // 1500 credited but only 800 left in the wallet: the first credit frees nothing, the second the 800.
    const walletCredit = { findMany: jest.fn().mockResolvedValue([{ amount: 1000, availableAt: inDays(3) }, { amount: 500, availableAt: inDays(5) }]) };
    await expect(clearanceSchedule({ walletCredit } as never, 'p1', 800, NOW)).resolves.toEqual([
      { amount: 300, availableAt: inDays(3) },
      { amount: 500, availableAt: inDays(5) },
    ]);
  });

  it('explains a refusal: how much now, and the rest after how many days', () => {
    expect(heldWithdrawalMessage({ asked: 2000, walletBalance: 2000, available: 500, schedule: [{ amount: 1500, availableAt: inDays(3) }], now: NOW })).toBe(
      'এখন সর্বোচ্চ ৳500 তুলতে পারবেন। বাকি ৳1,500 আরও ৩ দিন পর তুলতে পারবেন, কারণ ওই টাকার কাজের রিভিশন পিরিয়ড এখনো শেষ হয়নি।',
    );
    expect(heldWithdrawalMessage({ asked: 9000, walletBalance: 2000, available: 500, schedule: [], now: NOW })).toBe('আপনার ব্যালেন্স ৳2,000, এর বেশি তোলা যাবে না।');
  });

  it('refuses a withdrawal of held money with that explanation', async () => {
    const { service } = build({ balance: 2000, clearing: 1500, held: 0, credits: [{ amount: 1500, availableAt: new Date(Date.now() + 2.5 * 24 * 60 * 60 * 1000) }] });
    await expect(service.request('u1', { ...bkash, amount: 2000 })).rejects.toThrow('এখন সর্বোচ্চ ৳500 তুলতে পারবেন। বাকি ৳1,500 আরও ৩ দিন পর');
  });

  it('shows the whole balance, held money included', async () => {
    const { service } = build({ clearing: 1500, credits: [{ amount: 1500, availableAt: inDays(3) }] });
    await expect(service.balance('p1', 2000, NOW)).resolves.toMatchObject({
      totalBalance: 2000,
      availableForWithdrawal: 500,
      pendingClearance: 1500,
      upcomingClearances: [{ amount: 1500, availableAt: inDays(3).toISOString() }],
    });
  });
});
