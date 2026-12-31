import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { DAY_MS } from '../../common/time';
import { createSweep } from '../../common/sweep';
import { VISIT_RETENTION_DAYS } from './profile-visit-stats.service';

/**
 * Keeps the profile-visit log from growing without end (owner, 2026-12-31): every night yesterday's visits
 * are added up into `ProfileVisitDaily`, and rows older than {@link VISIT_RETENTION_DAYS} days are deleted.
 *
 * The order of the two matters: the rollup runs first, so a day's totals are safe in the archive long before
 * the day's raw rows are swept. Nothing here reads or writes an order, a payment or a ranking.
 */
@Injectable()
export class ProfileVisitScheduler {
  private readonly logger = new Logger(ProfileVisitScheduler.name);
  private readonly rollUp = createSweep(
    this.logger,
    'Profile visit day(s) totalled',
  );
  private readonly sweep = createSweep(
    this.logger,
    'Old profile visit(s) deleted',
  );

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async totalYesterday(): Promise<number> {
    return this.rollUp(async () => {
      const day = startOfDay(new Date(Date.now() - DAY_MS));
      const next = new Date(day.getTime() + DAY_MS);

      const visits = await this.prisma.profileVisit.findMany({
        where: { createdAt: { gte: day, lt: next } },
        select: {
          partnerId: true,
          visitorKey: true,
          clickedAt: true,
          arrivedAt: true,
          viewedAt: true,
        },
      });

      const totals = new Map<
        string,
        {
          clicks: number;
          arrivals: number;
          views: number;
          visitors: Set<string>;
        }
      >();
      for (const visit of visits) {
        const row = totals.get(visit.partnerId) ?? {
          clicks: 0,
          arrivals: 0,
          views: 0,
          visitors: new Set<string>(),
        };
        if (visit.clickedAt) row.clicks += 1;
        if (visit.arrivedAt) {
          row.arrivals += 1;
          row.visitors.add(visit.visitorKey);
        }
        if (visit.viewedAt) row.views += 1;
        totals.set(visit.partnerId, row);
      }

      for (const [partnerId, row] of totals) {
        const counts = {
          clicks: row.clicks,
          arrivals: row.arrivals,
          views: row.views,
          visitors: row.visitors.size,
        };
        await this.prisma.profileVisitDaily.upsert({
          where: { partnerId_day: { partnerId, day } },
          update: counts,
          create: { partnerId, day, ...counts },
        });
      }

      return totals.size;
    });
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async deleteOldVisits(): Promise<number> {
    return this.sweep(async () => {
      const { count } = await this.prisma.profileVisit.deleteMany({
        where: {
          createdAt: {
            lt: new Date(Date.now() - VISIT_RETENTION_DAYS * DAY_MS),
          },
        },
      });
      return count;
    });
  }
}

/** Midnight UTC of that date: the same boundary `ProfileVisitDaily.day` is stored on. */
const startOfDay = (at: Date): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
