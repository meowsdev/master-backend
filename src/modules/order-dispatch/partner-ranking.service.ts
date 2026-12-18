import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  OfferStatus,
  OrderStatus,
  PartnerLevel,
  ReviewSide,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { reassignedAway } from '../order-timing/reassigned-away';
import { followUpMissesSince } from '../order-timing/follow-up-misses';
import {
  LevelMetrics,
  REVIEW_WINDOW_DAYS,
} from '../partner-leveling/level-rules';

/**
 * What the ranking needs from the Level system: one partner's numbers. A token, not the leveling class, so this
 * service (and the dispatcher that uses it) stays unit-testable without the scheduler package.
 */
export const LEVEL_METRICS = Symbol('LEVEL_METRICS');
export interface LevelMetricsSource {
  metricsFor(partner: { id: string; rating: unknown }): Promise<LevelMetrics>;
}
import {
  DEFAULT_WEIGHTS,
  MAX_WEIGHT,
  PartnerRankingStats,
  RANKING_FACTORS,
  RankingWeights,
  behaviourScore,
  rankPartners,
} from './ranking-rules';
import { punctualityStats, TIMING_SELECT } from '../order-timing/timing-rules';
import { DAY_MS } from '../../common/time';
import {
  DISPATCH_SETTING_KEY,
  readSetting,
  writeSetting,
} from '../../common/setting-store';

/** What is saved under the `dispatch` key. A factor missing from the weights keeps its default. */
interface StoredDispatchSetting {
  isEnabled?: boolean;
  weights?: Partial<RankingWeights>;
}

/** How long a partner has to answer an offer (the same setting the dispatcher uses). */
export const offerSeconds = () =>
  Number(process.env.DISPATCH_OFFER_SECONDS) || 90;

export interface DispatchSettings {
  isEnabled: boolean;
  weights: RankingWeights;
}

/**
 * The admin's dispatch ranking: the on/off switch, the weights, and each partner's stored numbers. The numbers
 * are worked out every 15 minutes (and when an admin turns ranking on), so placing an order only reads them.
 */
@Injectable()
export class PartnerRankingService {
  private readonly logger = new Logger(PartnerRankingService.name);
  private isRefreshing = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(LEVEL_METRICS) private readonly leveling: LevelMetricsSource,
  ) {}

  async getSettings(): Promise<DispatchSettings> {
    const saved = await readSetting<StoredDispatchSetting>(
      this.prisma,
      DISPATCH_SETTING_KEY,
    );
    if (!saved) return { isEnabled: false, weights: { ...DEFAULT_WEIGHTS } };
    const weights = Object.fromEntries(
      RANKING_FACTORS.map((factor) => [
        factor,
        saved.value.weights?.[factor] ?? DEFAULT_WEIGHTS[factor],
      ]),
    ) as RankingWeights;
    return { isEnabled: saved.value.isEnabled === true, weights };
  }

  /** Applies to the next wave of every order. Turning it on refreshes the numbers first, so nobody is ranked blind. */
  async updateSettings(
    input: { isEnabled: boolean; weights: Partial<RankingWeights> },
    adminId: string,
  ): Promise<DispatchSettings> {
    const current = await this.getSettings();
    // A factor the page did not send (an older page) keeps its saved weight.
    const weights = Object.fromEntries(
      RANKING_FACTORS.map((factor) => [
        factor,
        Math.min(
          MAX_WEIGHT,
          Math.max(
            0,
            Math.round(input.weights[factor] ?? current.weights[factor]),
          ),
        ),
      ]),
    ) as RankingWeights;
    const wasEnabled = current.isEnabled;
    if (input.isEnabled && !wasEnabled) await this.refreshAllStats();
    await writeSetting(
      this.prisma,
      DISPATCH_SETTING_KEY,
      { isEnabled: input.isEnabled, weights },
      adminId,
    );
    return this.getSettings();
  }

  /** Stored numbers for these partners; a partner not refreshed yet is simply missing (ranked as middling). */
  async statsFor(
    partnerIds: string[],
  ): Promise<Map<string, PartnerRankingStats>> {
    const rows = await this.prisma.partnerDispatchStats.findMany({
      where: { partnerId: { in: partnerIds } },
    });
    return new Map(
      rows.map((row) => [
        row.partnerId,
        {
          responseRate: row.responseRate,
          avgResponseSeconds: row.avgResponseSeconds,
          successScore:
            row.successScore === null ? null : Number(row.successScore),
          rating: row.rating === null ? null : Number(row.rating),
          behaviour: row.behaviour,
          level: row.level,
          completedOrders: row.completedOrders,
          activeOrders: row.activeOrders,
          punctuality: row.punctuality,
        },
      ]),
    );
  }

  /** Candidates best first when ranking is on; null when it is off (the caller keeps its own order). */
  async rank(candidateIds: string[]): Promise<string[] | null> {
    const settings = await this.getSettings();
    if (!settings.isEnabled || candidateIds.length < 2) return null;
    return rankPartners(
      candidateIds,
      await this.statsFor(candidateIds),
      settings.weights,
      offerSeconds(),
    );
  }

  /** Called every 15 minutes by PartnerRankingScheduler. */
  async handleRefreshCron() {
    // Off: nothing reads the numbers, so the database is spared the work.
    if (!(await this.getSettings()).isEnabled) return;
    await this.refreshAllStats();
  }

  /** Works out every active partner's numbers again. One run at a time; one partner failing does not stop the rest. */
  async refreshAllStats(): Promise<{ refreshed: number; failed: number }> {
    if (this.isRefreshing) return { refreshed: 0, failed: 0 };
    this.isRefreshing = true;
    let refreshed = 0;
    let failed = 0;
    try {
      const partners = await this.prisma.partnerProfile.findMany({
        where: { user: { role: UserRole.PARTNER, status: 'ACTIVE' } },
        select: { id: true, rating: true, level: true, walletBalance: true },
      });
      for (const partner of partners) {
        try {
          await this.refreshOne(partner);
          refreshed += 1;
        } catch (error) {
          failed += 1;
          this.logger.warn(
            `Dispatch stats not refreshed for partner ${partner.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      this.isRefreshing = false;
    }
    return { refreshed, failed };
  }

  private async refreshOne(partner: {
    id: string;
    rating: unknown;
    level: PartnerLevel;
    walletBalance: unknown;
  }) {
    const since = new Date(
      Date.now() - REVIEW_WINDOW_DAYS * DAY_MS,
    );
    const [metrics, answered, reminders, activeOrders, reviewCount] =
      await Promise.all([
        this.leveling.metricsFor(partner),
        this.prisma.orderOffer.findMany({
          where: {
            partnerId: partner.id,
            createdAt: { gte: since },
            status: { in: [OfferStatus.ACCEPTED, OfferStatus.DECLINED] },
            respondedAt: { not: null },
          },
          select: { createdAt: true, respondedAt: true },
        }),
        this.prisma.dueReminder.count({
          where: { partnerId: partner.id, createdAt: { gte: since } },
        }),
        this.prisma.order.count({
          where: {
            partnerId: partner.id,
            orderStatus: {
              in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS],
            },
          },
        }),
        this.prisma.orderReview.count({
          // Published reviews only (a blind review counts once both sides reviewed or 72 hours passed).
          where: {
            side: ReviewSide.OF_PARTNER,
            partnerId: partner.id,
            isPublic: true,
            publishedAt: { not: null },
          },
        }),
      ]);
    // Taken orders with deadlines, same window: how often they arrived and finished on time.
    const timedOrders = await this.prisma.order.findMany({
      where: {
        partnerId: partner.id,
        isTimed: true,
        acceptedAt: { gte: since },
        orderStatus: { not: OrderStatus.PENDING },
      },
      select: {
        ...TIMING_SELECT,
        timeExtensions: { select: { status: true } },
      },
    });

    const seconds = answered.map((offer) =>
      Math.max(
        0,
        (offer.respondedAt!.getTime() - offer.createdAt.getTime()) / 1000,
      ),
    );
    const data = {
      responseRate: metrics.responseRate,
      avgResponseSeconds:
        seconds.length > 0
          ? Math.round(
              seconds.reduce((sum, value) => sum + value, 0) / seconds.length,
            )
          : null,
      successScore: metrics.successScore,
      rating: reviewCount > 0 ? metrics.rating : null,
      behaviour: behaviourScore(Number(partner.walletBalance), reminders),
      level: partner.level,
      completedOrders: metrics.orders,
      activeOrders,
      // Orders taken away from them for being late count too (order-timing/reassigned-away.ts), and held orders'
      // follow-ups they missed (orders/hold-follow-up.ts).
      punctuality: punctualityStats(
        timedOrders,
        new Date(),
        (await reassignedAway(this.prisma, since, partner.id)).get(
          partner.id,
        ) ?? [],
        (await followUpMissesSince(this.prisma, since, partner.id)).get(
          partner.id,
        ) ?? 0,
      ).score,
      refreshedAt: new Date(),
    };
    await this.prisma.partnerDispatchStats.upsert({
      where: { partnerId: partner.id },
      create: { partnerId: partner.id, ...data },
      update: data,
    });
  }
}
