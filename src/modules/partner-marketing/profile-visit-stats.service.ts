import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DAY_MS } from '../../common/time';

/** How far back the raw visits are kept, and so the longest window the numbers can be asked for. */
export const VISIT_RETENTION_DAYS = 90;

export interface ProfileVisitStats {
  days: number;
  /** The share link was pressed. */
  clicks: number;
  /** The page was really served. */
  arrivals: number;
  /** Stayed past 15 seconds. */
  views: number;
  /** Different people, by visitorKey. */
  visitors: number;
  /** Arrived and left inside 15 seconds. */
  leftQuickly: number;
  /** Where they came from, biggest first. */
  bySource: { source: string; arrivals: number }[];
  /** One row a day, oldest first, for the small chart. */
  byDay: { day: string; clicks: number; arrivals: number; views: number }[];
}

/**
 * The partner's own marketing numbers, read straight from the raw visits (which are kept
 * {@link VISIT_RETENTION_DAYS} days, so any window the partner can ask for is covered exactly, today
 * included). `ProfileVisitDaily` is the archive the nightly rollup writes so the totals outlive the sweep;
 * it is deliberately not what these numbers come from.
 */
@Injectable()
export class ProfileVisitStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async forPartner(
    partnerId: string,
    days: number,
  ): Promise<ProfileVisitStats> {
    const window = Math.min(Math.max(days, 1), VISIT_RETENTION_DAYS);
    const since = new Date(Date.now() - window * DAY_MS);

    const visits = await this.prisma.profileVisit.findMany({
      where: { partnerId, createdAt: { gte: since } },
      select: {
        visitorKey: true,
        source: true,
        clickedAt: true,
        arrivedAt: true,
        viewedAt: true,
        createdAt: true,
      },
    });

    const bySource = new Map<string, number>();
    const byDay = new Map<
      string,
      { clicks: number; arrivals: number; views: number }
    >();
    const visitors = new Set<string>();
    let clicks = 0;
    let arrivals = 0;
    let views = 0;

    for (const visit of visits) {
      const day = visit.createdAt.toISOString().slice(0, 10);
      const row = byDay.get(day) ?? { clicks: 0, arrivals: 0, views: 0 };

      if (visit.clickedAt) {
        clicks += 1;
        row.clicks += 1;
      }
      if (visit.arrivedAt) {
        arrivals += 1;
        row.arrivals += 1;
        visitors.add(visit.visitorKey);
        bySource.set(visit.source, (bySource.get(visit.source) ?? 0) + 1);
      }
      if (visit.viewedAt) {
        views += 1;
        row.views += 1;
      }

      byDay.set(day, row);
    }

    return {
      days: window,
      clicks,
      arrivals,
      views,
      visitors: visitors.size,
      leftQuickly: arrivals - views,
      bySource: [...bySource.entries()]
        .map(([source, count]) => ({ source, arrivals: count }))
        .sort((a, b) => b.arrivals - a.arrivals),
      byDay: [...byDay.entries()]
        .map(([day, row]) => ({ day, ...row }))
        .sort((a, b) => a.day.localeCompare(b.day)),
    };
  }
}
