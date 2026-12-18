import { PartnerRankingService } from './partner-ranking.service';
import { DEFAULT_WEIGHTS } from './ranking-rules';

function build(saved: Record<string, unknown> | null = null) {
  const prisma = {
    setting: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          saved && { key: 'dispatch', value: saved, updatedAt: new Date() },
        ),
      upsert: jest.fn().mockResolvedValue({ value: {} }),
    },
    partnerProfile: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'p1', rating: 4, level: 'LEVEL_1', walletBalance: -100 },
        { id: 'p2', rating: 0, level: 'LEVEL_0', walletBalance: 0 },
      ]),
    },
    orderOffer: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { createdAt: new Date(0), respondedAt: new Date(30_000) },
        ]),
    },
    dueReminder: { count: jest.fn().mockResolvedValue(1) },
    // No timed order yet: punctuality has no data (null).
    order: {
      count: jest.fn().mockResolvedValue(2),
      findMany: jest.fn().mockResolvedValue([]),
    },
    orderReview: { count: jest.fn().mockResolvedValue(3) },
    partnerDispatchStats: {
      upsert: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const leveling = {
    metricsFor: jest.fn().mockResolvedValue({
      successScore: 8,
      rating: 4.5,
      responseRate: 90,
      orders: 12,
      uniqueClients: 5,
      earnings: 0,
    }),
  };
  return {
    service: new PartnerRankingService(prisma as never, leveling),
    prisma,
    leveling,
  };
}

describe('dispatch settings', () => {
  it('is off with the balanced weights before an admin saves anything', async () => {
    await expect(build().service.getSettings()).resolves.toEqual({
      isEnabled: false,
      weights: DEFAULT_WEIGHTS,
    });
  });

  it('keeps every weight within 0-10', async () => {
    const { service, prisma } = build();
    await service.updateSettings(
      {
        isEnabled: false,
        weights: { ...DEFAULT_WEIGHTS, responseRate: 40, workload: -3 },
      },
      'admin',
    );
    const [[upsert]] = prisma.setting.upsert.mock.calls as [
      [{ update: unknown }],
    ];
    expect(upsert.update).toEqual(
      expect.objectContaining({
        value: expect.objectContaining({
          weights: expect.objectContaining({ responseRate: 10, workload: 0 }),
        }),
        updatedById: 'admin',
      }),
    );
  });

  it('works out the numbers first when ranking is turned on, so nobody is ranked blind', async () => {
    const { service, prisma } = build();
    await service.updateSettings(
      { isEnabled: true, weights: DEFAULT_WEIGHTS },
      'admin',
    );
    expect(prisma.partnerDispatchStats.upsert).toHaveBeenCalledTimes(2);
  });
});

describe("refreshing partners' numbers", () => {
  it('stores response, speed, quality, behaviour and workload for each partner', async () => {
    const { service, prisma } = build();
    await service.refreshAllStats();
    const [[upsert]] = prisma.partnerDispatchStats.upsert.mock.calls as [
      [{ create: unknown }],
    ];
    expect(upsert.create).toEqual(
      expect.objectContaining({
        partnerId: 'p1',
        responseRate: 90,
        avgResponseSeconds: 30,
        successScore: 8,
        rating: 4.5,
        behaviour: 60,
        completedOrders: 12,
        activeOrders: 2,
        punctuality: null,
      }),
    );
  });

  it('keeps the saved weight of a factor an older admin page did not send', async () => {
    const { service, prisma } = build({
      isEnabled: false,
      weights: { ...DEFAULT_WEIGHTS, punctuality: 9 },
    });
    const { punctuality: _left, ...withoutPunctuality } = DEFAULT_WEIGHTS;
    await service.updateSettings(
      { isEnabled: false, weights: withoutPunctuality },
      'admin',
    );
    const [[upsert]] = prisma.setting.upsert.mock.calls as [
      [{ update: unknown }],
    ];
    expect(upsert.update).toEqual(
      expect.objectContaining({
        value: expect.objectContaining({
          weights: expect.objectContaining({ punctuality: 9 }),
        }),
      }),
    );
  });

  it('carries on with the others when one partner fails', async () => {
    const { service, leveling } = build();
    leveling.metricsFor.mockRejectedValueOnce(new Error('boom'));
    await expect(service.refreshAllStats()).resolves.toEqual({
      refreshed: 1,
      failed: 1,
    });
  });

  it('skips the work while ranking is off', async () => {
    const { service, prisma } = build({ isEnabled: false, ...DEFAULT_WEIGHTS });
    await service.handleRefreshCron();
    expect(prisma.partnerProfile.findMany).not.toHaveBeenCalled();
  });
});
