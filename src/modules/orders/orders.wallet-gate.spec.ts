import { BadRequestException } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { assertPartner, handleCommissionBalance } from './orders.helpers';

const prismaWith = (
  walletBalance: number | null,
  partner: { isCompanyEmployee?: boolean; dueLimit?: number | null } = {},
  globalDueLimit = 2400,
) => ({
  partnerProfile: {
    findUnique: jest.fn().mockResolvedValue(
      walletBalance === null
        ? null
        : {
            id: 'p1',
            walletBalance,
            isCompanyEmployee: false,
            dueLimit: null,
            ...partner,
          },
    ),
  },
  platformSetting: {
    findUnique: jest
      .fn()
      .mockResolvedValue({ partnerDueLimit: globalDueLimit }),
  },
});

describe('accepting an order while a due is owed', () => {
  it('is allowed below the limit and refused at it, naming the due and the limit', async () => {
    // ৳2399 owed: still inside the ৳2400 limit, so the order can be taken.
    await expect(
      assertPartner(prismaWith(-2399), 'p1'),
    ).resolves.toBeUndefined();
    await expect(assertPartner(prismaWith(-2400), 'p1')).rejects.toThrow(
      BadRequestException,
    );
    await expect(assertPartner(prismaWith(-2400), 'p1')).rejects.toThrow(
      'Your due is ৳2400, which has reached your ৳2400 limit',
    );
    await expect(assertPartner(prismaWith(-5000), 'p1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('is allowed once the wallet is zero or positive', async () => {
    await expect(assertPartner(prismaWith(0), 'p1')).resolves.toBeUndefined();
    await expect(assertPartner(prismaWith(120), 'p1')).resolves.toBeUndefined();
  });

  it("uses this partner's own limit when an admin set one", async () => {
    await expect(
      assertPartner(prismaWith(-3000, { dueLimit: 5000 }), 'p1'),
    ).resolves.toBeUndefined();
    await expect(
      assertPartner(prismaWith(-600, { dueLimit: 500 }), 'p1'),
    ).rejects.toThrow('your ৳500 limit');
  });

  it('follows the global limit an admin changed', async () => {
    await expect(
      assertPartner(prismaWith(-2400, {}, 10000), 'p1'),
    ).resolves.toBeUndefined();
    await expect(
      assertPartner(prismaWith(-1000, {}, 1000), 'p1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('never stops a company employee, however much they owe', async () => {
    await expect(
      assertPartner(prismaWith(-90000, { isCompanyEmployee: true }), 'p1'),
    ).resolves.toBeUndefined();
  });
});

describe('commission when an order is completed again after a revision', () => {
  it('is not taken a second time', async () => {
    const tx = { partnerProfile: { findUnique: jest.fn(), update: jest.fn() } };
    await handleCommissionBalance(
      tx,
      {
        orderStatus: 'IN_PROGRESS',
        adminCommission: 290,
        partnerId: 'p1',
        completedAt: new Date(),
      },
      'COMPLETED',
    );
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
  });
});

describe('placing an order while the only matching partner owes a due', () => {
  it('still creates the order and offers it (the due only blocks accepting)', async () => {
    const created = { id: 'o1' };
    const prisma = {
      service: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 's1', isActive: true, isDeleted: false }),
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 's1', isActive: true, isDeleted: false }),
      },
      clientProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'c1',
          userId: 'u-c',
          user: { isRestricted: false },
        }),
      },
      partnerProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'p1',
          walletBalance: -150,
          isCompanyEmployee: false,
          dueLimit: null,
        }),
      },
      platformSetting: {
        findUnique: jest.fn().mockResolvedValue({ partnerDueLimit: 2400 }),
      },
      order: {
        create: jest.fn().mockResolvedValue(created),
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    const dispatch = {
      findEligiblePartnerIds: jest.fn().mockResolvedValue(['p1']),
      dispatchNextWave: jest.fn().mockResolvedValue(1),
    };
    const service = new OrdersService(prisma as never, dispatch as never);
    await expect(
      service.create(
        { serviceId: 's1', clientId: 'c1', originalPrice: 1500 },
        { id: 'u-admin', role: 'ADMIN' as never },
      ),
    ).resolves.toBe(created);
    expect(dispatch.dispatchNextWave).toHaveBeenCalledWith(
      'o1',
      undefined,
      undefined,
    );
  });
});
