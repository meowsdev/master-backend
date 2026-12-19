// @nestjs/schedule is ESM-only and cannot be loaded by ts-jest; the cron decorator is not under test.
jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => undefined,
  CronExpression: { EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT: '0 0 1 * *' },
}));
import { KycStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PartnerLevelingService,
  levelingWhere,
} from './partner-leveling.service';

/** Only partners who may get orders have a level: clients and applicants waiting for approval do not. */
describe('PartnerLevelingService: who has a level', () => {
  const NOW = new Date('2026-12-03T10:00:00Z');

  it('levelingWhere = a partner account AND (KYC approved OR inside the pre-KYC grace period)', () => {
    expect(levelingWhere(NOW)).toEqual({
      AND: [
        {
          OR: [
            { user: { role: 'PARTNER' } },
            {
              user: { role: 'CLIENT' },
              OR: [
                { kyc: { isNot: null } },
                { kycGraceUntil: { not: null } },
                { isAutoVerified: true },
                { partnerStatus: { not: 'ACTIVE' } },
              ],
            },
          ],
        },
        {
          partnerStatus: 'ACTIVE',
          OR: [
            { isAutoVerified: true },
            { kyc: { status: KycStatus.APPROVED } },
            { kycGraceUntil: { gt: NOW } },
          ],
        },
      ],
    });
  });

  const build = () => {
    const prisma = {
      partnerProfile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'p1',
            userId: 'u1',
            companyName: null,
            level: 'LEVEL_0',
            isLevelLocked: false,
            levelLockReason: null,
            rating: '4.5',
            totalCompletedOrders: 3,
            kyc: { status: KycStatus.APPROVED },
            user: {
              name: 'Rahim',
              username: null,
              mobileNumber: '+8801700000001',
              profilePhoto: null,
            },
          },
          {
            id: 'p2',
            userId: 'u2',
            companyName: null,
            level: 'LEVEL_0',
            isLevelLocked: false,
            levelLockReason: null,
            rating: '0',
            totalCompletedOrders: 0,
            kyc: null,
            user: {
              name: 'Karim',
              username: null,
              mobileNumber: '+8801700000009',
              profilePhoto: null,
            },
          },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    return {
      prisma,
      service: new PartnerLevelingService(prisma as unknown as PrismaService),
    };
  };

  it('the Levels list asks only for partners who have a level, and marks those still without KYC', async () => {
    const { prisma, service } = build();
    const rows = await service.listPartners();

    const where = prisma.partnerProfile.findMany.mock.calls[0][0].where;
    expect(where.AND).toHaveLength(2);
    expect(rows.map((row) => [row.userId, row.isKycApproved])).toEqual([
      ['u1', true],
      ['u2', false],
    ]);
  });

  it('"give many a level" leaves out anyone who has no level (a client or applicant ticked by mistake)', async () => {
    const { prisma, service } = build();
    await service.setLevelForMany(['u1', 'u1', 'u3'], {
      level: 'LEVEL_1',
      isLocked: true,
    });

    const where = prisma.partnerProfile.updateMany.mock.calls[0][0].where;
    expect(where.userId).toEqual({ in: ['u1', 'u3'] });
    expect(where.AND).toHaveLength(2);
  });
});

describe('PartnerLevelingService.metricsFor: earnings', () => {
  it('counts net earnings as on the earnings page: approved parts / costs are not income', async () => {
    const completed = [
      // ৳1000 bill, ৳200 parts, ৳400 commission, ৳50 tip: 450.
      {
        clientId: 'c1',
        totalPrice: '1000',
        adminCommission: '400',
        tipAmount: '50',
        expenseClaims: [{ approvedTotal: '150' }, { approvedTotal: '50' }],
      },
      // No parts: 2000 - 200 = 1800.
      {
        clientId: 'c2',
        totalPrice: '2000',
        adminCommission: '200',
        tipAmount: '0',
        expenseClaims: [],
      },
    ];
    const prisma = {
      order: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(completed),
      },
      orderOffer: { groupBy: jest.fn().mockResolvedValue([]) },
      orderReview: {
        aggregate: jest
          .fn()
          .mockResolvedValue({ _avg: { rating: null }, _count: 0 }),
      },
    };
    const service = new PartnerLevelingService(
      prisma as unknown as PrismaService,
    );
    const metrics = await service.metricsFor({ id: 'p1', rating: 0 });
    expect(metrics.earnings).toBe(2250);
    expect(metrics.orders).toBe(2);
  });
});
