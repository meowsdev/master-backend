import { partnerIncome } from '../partner-wallet/partner-income';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ExpenseClaimStatus,
  KycStatus,
  OfferStatus,
  OrderStatus,
  Prisma,
  PartnerLevel,
  ReviewSide,
} from '@prisma/client';
import {
  kycAllowsOrdersWhere,
  partnerAccountWhere,
} from '../partner-kyc/kyc-rules';
import {
  DEFAULT_LEVEL_TARGETS,
  LEVEL_ORDER,
  LevelMetrics,
  LevelTargetTable,
  METRIC_KEYS,
  MetricKey,
  REVIEW_WINDOW_DAYS,
  TARGET_LEVELS,
  TargetLevel,
  isMetricMet,
  levelFor,
  nextEvaluationDate,
  targetsProblem,
} from './level-rules';
import { DAY_MS } from '../../common/time';

/** A finished order rated below this many stars does not count as a success. */
const SUCCESS_MIN_STARS = 4;

const round = (value: number, digits: number) =>
  Math.round(value * 10 ** digits) / 10 ** digits;

/**
 * Who has a level: a partner account that may get orders (KYC approved, or working from before KYC and still in their
 * grace period). Clients, and applicants not yet approved (or rejected), have none: they are not in the Levels tab,
 * the counts, the monthly evaluation or "give many a level". Their stored level stays and counts once approved.
 */
export const levelingWhere = (
  now = new Date(),
): Prisma.PartnerProfileWhereInput => ({
  AND: [partnerAccountWhere(), kycAllowsOrdersWhere(now)],
});

type PartnerForLevel = {
  id: string;
  level: PartnerLevel;
  rating: unknown;
  isLevelLocked: boolean;
  levelLockReason: string | null;
};
const PARTNER_LEVEL_SELECT = {
  id: true,
  level: true,
  rating: true,
  isLevelLocked: true,
  levelLockReason: true,
} as const;

@Injectable()
export class PartnerLevelingService {
  private readonly logger = new Logger(PartnerLevelingService.name);

  constructor(private readonly prisma: PrismaService) {}

  // Run on the 1st of every month at 00:00 (Midnight)
  @Cron(CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT)
  async handleMonthlyLevelingCron() {
    this.logger.log('Starting monthly partner leveling cron job...');
    const result = await this.runLevelingProcess();
    this.logger.log(
      `Monthly leveling completed: ${JSON.stringify(result.summary)}`,
    );
  }

  /** The targets an admin set (LevelSetting); the starting values for any level not saved yet. */
  async targets(): Promise<LevelTargetTable> {
    const rows = await this.prisma.levelSetting.findMany();
    const table: LevelTargetTable = structuredClone(DEFAULT_LEVEL_TARGETS);
    for (const row of rows) {
      if (row.level === PartnerLevel.LEVEL_0) continue;
      table[row.level] = {
        successScore: Number(row.successScore),
        rating: Number(row.rating),
        responseRate: row.responseRate,
        orders: row.orders,
        uniqueClients: row.uniqueClients,
        earnings: row.earnings,
      };
    }
    return table;
  }

  /** The six numbers of one partner (see level-rules.ts for what each means). */
  async metricsFor(
    partner: { id: string; rating: unknown },
    now = new Date(),
  ): Promise<LevelMetrics> {
    const since = new Date(now.getTime() - REVIEW_WINDOW_DAYS * DAY_MS);

    const [ended, offers, reviews, completed] = await Promise.all([
      // Orders that ended with this partner inside the window: completed, cancelled after they took it, or legally
      // escalated (this used to be the DISPUTED status).
      this.prisma.order.findMany({
        where: {
          partnerId: partner.id,
          OR: [
            { orderStatus: OrderStatus.COMPLETED, completedAt: { gte: since } },
            {
              orderStatus: OrderStatus.COMPLETED,
              completedAt: null,
              updatedAt: { gte: since },
            },
            {
              orderStatus: OrderStatus.CANCELLED,
              acceptedAt: { not: null },
              updatedAt: { gte: since },
            },
            { legalEscalatedAt: { gte: since } },
          ],
        },
        select: {
          orderStatus: true,
          legalEscalatedAt: true,
          revisions: { where: { wasQualityIssue: true }, select: { id: true } },
          reviews: {
            where: { side: ReviewSide.OF_PARTNER },
            select: { rating: true, publishedAt: true },
          },
        },
      }),
      // Answered or missed offers; withdrawn ones (someone else took the order first) and live ones do not count.
      this.prisma.orderOffer.groupBy({
        by: ['status'],
        where: {
          partnerId: partner.id,
          createdAt: { gte: since },
          status: {
            in: [
              OfferStatus.ACCEPTED,
              OfferStatus.DECLINED,
              OfferStatus.EXPIRED,
            ],
          },
        },
        _count: true,
      }),
      this.prisma.orderReview.aggregate({
        where: {
          side: ReviewSide.OF_PARTNER,
          partnerId: partner.id,
          isPublic: true,
          publishedAt: { not: null },
        },
        _avg: { rating: true },
        _count: true,
      }),
      this.prisma.order.findMany({
        where: { partnerId: partner.id, orderStatus: OrderStatus.COMPLETED },
        select: {
          clientId: true,
          totalPrice: true,
          adminCommission: true,
          tipAmount: true,
          expenseClaims: {
            where: { status: ExpenseClaimStatus.APPROVED },
            select: { approvedTotal: true },
          },
        },
      }),
    ]);

    const successes = ended.filter(
      (order) =>
        order.orderStatus === OrderStatus.COMPLETED &&
        // An escalated order counts against the partner even if it was later completed.
        !order.legalEscalatedAt &&
        order.revisions.length === 0 &&
        // An unpublished (blind) review does not count yet, like no review.
        ((order.reviews[0] ?? null) === null ||
          order.reviews[0].publishedAt === null ||
          order.reviews[0].rating >= SUCCESS_MIN_STARS),
    ).length;

    const offerCount = offers.reduce((sum, row) => sum + row._count, 0);
    const answered = offers
      .filter((row) => row.status !== OfferStatus.EXPIRED)
      .reduce((sum, row) => sum + row._count, 0);

    // Public reviews, or the stored rating before the first one.
    const rating =
      reviews._count > 0
        ? Number(reviews._avg.rating ?? 0)
        : Number(partner.rating ?? 0);

    return {
      successScore:
        ended.length > 0 ? round((successes / ended.length) * 10, 1) : null,
      rating: round(rating, 2),
      responseRate:
        offerCount > 0 ? Math.round((answered / offerCount) * 100) : null,
      orders: completed.length,
      uniqueClients: new Set(completed.map((order) => order.clientId)).size,
      earnings: Math.round(
        // Net earnings as on the earnings page (partner-income.ts): parts / costs are not income.
        completed.reduce(
          (sum, order) =>
            sum +
            partnerIncome({
              billed: Number(order.totalPrice),
              costs: (order.expenseClaims ?? []).reduce(
                (total, claim) => total + Number(claim.approvedTotal ?? 0),
                0,
              ),
              commission: Number(order.adminCommission),
              tip: Number(order.tipAmount ?? 0),
            }),
          0,
        ),
      ),
    };
  }

  /** Works out every partner's level from their numbers. A level an admin locked is left as it is. */
  async runLevelingProcess() {
    const [partners, table] = await Promise.all([
      this.prisma.partnerProfile.findMany({
        where: levelingWhere(),
        select: PARTNER_LEVEL_SELECT,
      }),
      this.targets(),
    ]);

    const summary: Record<string, number> = {
      totalEvaluated: partners.length,
      locked: 0,
    };
    LEVEL_ORDER.forEach((level) => (summary[level] = 0));

    let updatedCount = 0;
    for (const partner of partners) {
      if (partner.isLevelLocked) {
        summary.locked++;
        summary[partner.level]++;
        continue;
      }
      const newLevel = levelFor(await this.metricsFor(partner), table);
      summary[newLevel]++;
      if (partner.level !== newLevel) {
        await this.prisma.partnerProfile.update({
          where: { id: partner.id },
          data: { level: newLevel },
        });
        updatedCount++;
      }
    }

    return {
      message: `Successfully evaluated ${partners.length} partners. Updated ${updatedCount} levels.`,
      updatedCount,
      summary,
    };
  }

  /**
   * One partner's Level page, for the partner and for staff: the level they hold, each of the six numbers against
   * the next level's target (their own level's at Top Rated), and every level's targets. The level itself only
   * changes at the monthly evaluation (or by an admin), so "would reach" can differ from the level they hold.
   */
  private async levelPage(partner: PartnerForLevel) {
    const [metrics, table] = await Promise.all([
      this.metricsFor(partner),
      this.targets(),
    ]);
    const currentIndex = LEVEL_ORDER.indexOf(partner.level);
    const nextLevel = LEVEL_ORDER[currentIndex + 1] ?? null;
    // At Top Rated the targets to keep are their own.
    const goal = table[(nextLevel ?? partner.level) as TargetLevel];

    return {
      level: partner.level,
      nextLevel,
      projectedLevel: levelFor(metrics, table),
      isLevelLocked: partner.isLevelLocked,
      levelLockReason: partner.levelLockReason,
      nextEvaluationAt: nextEvaluationDate(),
      windowDays: REVIEW_WINDOW_DAYS,
      levels: LEVEL_ORDER.map((level) => ({
        level,
        isReached: LEVEL_ORDER.indexOf(level) <= currentIndex,
      })),
      metrics: METRIC_KEYS.map((key) => ({
        key,
        value: metrics[key],
        target: goal[key],
        isMet: isMetricMet(key, metrics, goal),
        // Every level's target, for the "Level 1 / Level 2 / Top Rated target" rows.
        targets: {
          LEVEL_1: table.LEVEL_1[key],
          LEVEL_2: table.LEVEL_2[key],
          TOP_RATED: table.TOP_RATED[key],
        },
      })),
    };
  }

  private async partnerByUser(userId: string): Promise<PartnerForLevel> {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: PARTNER_LEVEL_SELECT,
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }

  /** The signed-in partner's own Level page. */
  async getMyLevel(userId: string) {
    return this.levelPage(await this.partnerByUser(userId));
  }

  /** Staff: the same Level page for any partner (by their user id). */
  async getPartnerLevel(userId: string) {
    return this.levelPage(await this.partnerByUser(userId));
  }

  /**
   * Admin: give a partner a level by hand. Locked, the monthly evaluation leaves it alone; unlocked, it only stands
   * until the next evaluation. Returns their Level page.
   */
  async setPartnerLevel(
    userId: string,
    input: { level: PartnerLevel; isLocked: boolean; reason?: string },
  ) {
    const partner = await this.partnerByUser(userId);
    const reason = input.reason?.trim() || null;
    const updated = await this.prisma.partnerProfile.update({
      where: { id: partner.id },
      data: {
        level: input.level,
        isLevelLocked: input.isLocked,
        levelLockReason: input.isLocked ? reason : null,
      },
      select: PARTNER_LEVEL_SELECT,
    });
    return this.levelPage(updated);
  }

  /**
   * Admin: give many partners the same level at once (the Levels tab). Locked, the monthly evaluation leaves them
   * alone; unlocked, the level only stands until the next evaluation. Returns how many changed.
   */
  async setLevelForMany(
    userIds: string[],
    input: { level: PartnerLevel; isLocked: boolean; reason?: string },
  ) {
    const reason = input.reason?.trim() || null;
    const updated = await this.prisma.partnerProfile.updateMany({
      // Only partners who have a level: a client or an applicant ticked by mistake is left out.
      where: { userId: { in: [...new Set(userIds)] }, ...levelingWhere() },
      data: {
        level: input.level,
        isLevelLocked: input.isLocked,
        levelLockReason: input.isLocked ? reason : null,
      },
    });
    return { updatedCount: updated.count };
  }

  /**
   * Staff: every partner who has a level (see levelingWhere), with the level they hold, for the Levels tab.
   * isKycApproved false = working from before KYC, inside the grace period ("KYC pending").
   */
  async listPartners() {
    const partners = await this.prisma.partnerProfile.findMany({
      where: levelingWhere(),
      select: {
        kyc: { select: { status: true } },
        id: true,
        userId: true,
        companyName: true,
        level: true,
        isLevelLocked: true,
        levelLockReason: true,
        rating: true,
        totalCompletedOrders: true,
        user: {
          select: {
            name: true,
            username: true,
            mobileNumber: true,
            profilePhoto: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return partners.map((partner) => ({
      partnerId: partner.id,
      userId: partner.userId,
      name:
        partner.companyName ||
        partner.user.name ||
        partner.user.username ||
        partner.user.mobileNumber,
      mobileNumber: partner.user.mobileNumber,
      profilePhoto: partner.user.profilePhoto,
      level: partner.level,
      isLevelLocked: partner.isLevelLocked,
      levelLockReason: partner.levelLockReason,
      rating: Number(partner.rating),
      totalCompletedOrders: partner.totalCompletedOrders,
      isKycApproved: partner.kyc?.status === KycStatus.APPROVED,
    }));
  }

  /** Admin: change what one number needs at Level 1, Level 2 and Top Rated. Returns the whole table. */
  async setMetricTargets(
    key: MetricKey,
    values: Record<TargetLevel, number>,
    adminId: string,
  ) {
    const problem = targetsProblem(key, values);
    if (problem) throw new BadRequestException(problem);

    const table = await this.targets();
    await this.prisma.$transaction(
      TARGET_LEVELS.map((level) => {
        // A level never saved before is written whole, from its current (default) targets.
        const row = { ...table[level], [key]: values[level] };
        return this.prisma.levelSetting.upsert({
          where: { level },
          update: { [key]: values[level], updatedById: adminId },
          create: { level, ...row, updatedById: adminId },
        });
      }),
    );
    return this.targets();
  }

  async getLevelDistribution() {
    const partners = await this.prisma.partnerProfile.findMany({
      where: levelingWhere(),
      select: {
        id: true,
        level: true,
        isLevelLocked: true,
        rating: true,
        walletBalance: true,
        user: { select: { name: true, mobileNumber: true } },
      },
    });

    const counts: Record<string, number> = {};
    LEVEL_ORDER.forEach((level) => (counts[level] = 0));
    for (const p of partners) counts[p.level] = (counts[p.level] || 0) + 1;

    return { totalPartners: partners.length, distribution: counts, partners };
  }
}
