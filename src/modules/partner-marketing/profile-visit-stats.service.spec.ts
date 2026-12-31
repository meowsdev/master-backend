import { ProfileVisitStatsService } from './profile-visit-stats.service';

const at = (day: string) => new Date(`${day}T10:00:00.000Z`);

describe('ProfileVisitStatsService', () => {
  const prisma = { profileVisit: { findMany: jest.fn() } };
  const stats = new ProfileVisitStatsService(prisma as never);

  beforeEach(() => jest.resetAllMocks());

  it('counts clicks, arrivals, views and different people apart', async () => {
    prisma.profileVisit.findMany.mockResolvedValue([
      // Clicked and arrived and read it.
      {
        visitorKey: 'a',
        source: 'facebook',
        clickedAt: at('2026-12-30'),
        arrivedAt: at('2026-12-30'),
        viewedAt: at('2026-12-30'),
        createdAt: at('2026-12-30'),
      },
      // The same person again: one more arrival, still one visitor.
      {
        visitorKey: 'a',
        source: 'facebook',
        clickedAt: null,
        arrivedAt: at('2026-12-30'),
        viewedAt: null,
        createdAt: at('2026-12-30'),
      },
      // Clicked and never got there.
      {
        visitorKey: 'b',
        source: 'whatsapp',
        clickedAt: at('2026-12-31'),
        arrivedAt: null,
        viewedAt: null,
        createdAt: at('2026-12-31'),
      },
    ]);

    const result = await stats.forPartner('p1', 30);

    expect(result.clicks).toBe(2);
    expect(result.arrivals).toBe(2);
    expect(result.views).toBe(1);
    expect(result.visitors).toBe(1);
    // Arrived but gone before fifteen seconds.
    expect(result.leftQuickly).toBe(1);
    expect(result.bySource).toEqual([{ source: 'facebook', arrivals: 2 }]);
    expect(result.byDay).toEqual([
      { day: '2026-12-30', clicks: 1, arrivals: 2, views: 1 },
      { day: '2026-12-31', clicks: 1, arrivals: 0, views: 0 },
    ]);
  });

  it('never looks further back than the visits are kept', async () => {
    prisma.profileVisit.findMany.mockResolvedValue([]);
    const result = await stats.forPartner('p1', 9999);
    expect(result.days).toBe(90);
  });

  it('answers with zeros for a partner nobody has visited', async () => {
    prisma.profileVisit.findMany.mockResolvedValue([]);
    const result = await stats.forPartner('p1', 7);
    expect(result).toMatchObject({
      clicks: 0,
      arrivals: 0,
      visitors: 0,
      byDay: [],
    });
  });
});
