import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ActivityLogType,
  OfferStatus,
  OrderStatus,
  Prisma,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { USER_EVENT_PUBLISHER } from './user-events';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { isCustomServiceId } from '../order-placement/custom-service';
import {
  commissionFor,
  partnerCommissionPercent,
} from '../orders/orders.helpers';
import type { UserEventPublisher } from './user-events';
import { PartnerRankingService, offerSeconds } from './partner-ranking.service';
import { RankingWeights, dispatchScore, rankPartners } from './ranking-rules';
import { kycAllowsOrdersWhere } from '../partner-kyc/kyc-rules';
import { acceptanceStamp } from '../orders/order-view';
import { logAssignments } from '../orders/activity-log';

/** How many partners hear about a new order at once. */
const partnersPerWave = () =>
  Number(process.env.DISPATCH_PARTNERS_PER_WAVE) || 5;
/** The assignment log's mode for the partners of a staff-started round's first wave (see dispatchNextWave). */
export const WAVE_ROUND_MODE = 'WAVES';
/** With ranking on, at most this many eligible partners are scored to pick each wave. */
const RANKING_POOL = 200;

type Tx = Prisma.TransactionClient;

/** Where the work will be done: the district and upazila the client picked on the order. */
export interface ServiceLocation {
  districtId: number;
  upazilaId: number;
}

@Injectable()
export class OrderDispatchService {
  private readonly logger = new Logger(OrderDispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_EVENT_PUBLISHER) private readonly events: UserEventPublisher,
    private readonly ranking: PartnerRankingService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /**
   * Admin preview: who would be asked first for this service and place, and how each score is made, with the
   * weights being tried (not saved yet). The same eligibility as a real order: area, skill, active, available.
   */
  async previewRanking(input: {
    serviceId: string;
    location?: ServiceLocation | null;
    weights: RankingWeights;
  }) {
    const order = { serviceId: input.serviceId };
    let ids: string[];
    let area: 'UPAZILA' | 'DISTRICT' | 'ANY' = 'ANY';
    if (!input.location)
      ids = await this.eligibleIds(order, [], this.prisma, RANKING_POOL, {});
    else {
      ids = await this.eligibleIds(order, [], this.prisma, RANKING_POOL, {
        serviceAreas: { some: { upazilaId: input.location.upazilaId } },
      });
      area = 'UPAZILA';
      if (ids.length === 0) {
        ids = await this.eligibleIds(order, [], this.prisma, RANKING_POOL, {
          serviceAreas: { some: { districtId: input.location.districtId } },
        });
        area = 'DISTRICT';
      }
    }

    const [stats, profiles] = await Promise.all([
      this.ranking.statsFor(ids),
      this.prisma.partnerProfile.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          companyName: true,
          user: { select: { name: true, username: true } },
        },
      }),
    ]);
    const names = new Map(
      profiles.map((profile) => [
        profile.id,
        profile.companyName?.trim() ||
          profile.user.name ||
          profile.user.username ||
          'Partner',
      ]),
    );
    const ranked = rankPartners(ids, stats, input.weights, offerSeconds());
    const perWave = partnersPerWave();

    return {
      area,
      partnersPerWave: perWave,
      partners: ranked.map((id, index) => {
        const partnerStats = stats.get(id) ?? null;
        const result = partnerStats
          ? dispatchScore(partnerStats, input.weights, offerSeconds())
          : null;
        return {
          partnerId: id,
          name: names.get(id) ?? 'Partner',
          position: index + 1,
          wave: Math.floor(index / perWave) + 1,
          score: result?.score ?? null,
          parts: result?.parts ?? null,
          stats: partnerStats,
        };
      }),
    };
  }

  /**
   * Partners who may be offered this order: they enabled the service as a skill, are active and available
   * (a negative wallet does not count against them: they are offered it but must clear the due before
   * accepting), are not the client themselves, and were not offered it before.
   * Better rated and more experienced partners are asked first. A partner with no skills never appears.
   *
   * Where the work is done decides who is asked: partners who cover the order's upazila first and, once
   * none of those is left, partners who cover its district. A partner with no service area is never
   * asked. An order without a location (an admin-made custom order) skips the area check.
   */
  async findEligiblePartnerIds(
    order: {
      serviceId: string;
      serviceIds?: string[];
      clientUserId?: string;
      location?: ServiceLocation | null;
      /**
       * Which of the two kinds the order is (docs/digital-service.md). Given, only partners of that kind are
       * asked; a digital order also skips the area check, because a digital partner works everywhere. Left out
       * (an older caller), nothing changes: every kind is asked, exactly as before.
       */
      serviceKind?: ServiceKind;
    },
    alreadyOfferedIds: string[] = [],
    client: Tx | PrismaService = this.prisma,
    take = partnersPerWave(),
  ) {
    const kindFilter: Prisma.PartnerProfileWhereInput = order.serviceKind
      ? { kind: order.serviceKind }
      : {};
    if (!order.location || order.serviceKind === ServiceKind.DIGITAL)
      return this.queryPartners(
        order,
        alreadyOfferedIds,
        client,
        take,
        kindFilter,
      );

    const inUpazila = await this.queryPartners(
      order,
      alreadyOfferedIds,
      client,
      take,
      {
        ...kindFilter,
        serviceAreas: { some: { upazilaId: order.location.upazilaId } },
      },
    );
    if (inUpazila.length > 0) return inUpazila;
    return this.queryPartners(order, alreadyOfferedIds, client, take, {
      ...kindFilter,
      serviceAreas: { some: { districtId: order.location.districtId } },
    });
  }

  /**
   * With the admin's dispatch ranking on, the eligible partners (up to RANKING_POOL) are ordered by their dispatch
   * score and the best `take` are asked. Off (the default), or if ranking fails for any reason, the old order
   * (rating, then completed orders) stands: a ranking problem never stops an order from going out.
   */
  private async queryPartners(
    order: {
      serviceId: string;
      serviceIds?: string[];
      clientUserId?: string;
      serviceKind?: ServiceKind;
    },
    alreadyOfferedIds: string[],
    client: Tx | PrismaService,
    take: number,
    areaFilter: Prisma.PartnerProfileWhereInput,
  ) {
    const settings = await this.ranking.getSettings().catch(() => null);
    if (!settings?.isEnabled)
      return this.eligibleIds(
        order,
        alreadyOfferedIds,
        client,
        take,
        areaFilter,
      );

    const pool = await this.eligibleIds(
      order,
      alreadyOfferedIds,
      client,
      RANKING_POOL,
      areaFilter,
    );
    try {
      return rankPartners(
        pool,
        await this.ranking.statsFor(pool),
        settings.weights,
        offerSeconds(),
      ).slice(0, take);
    } catch (error) {
      this.logger.warn(
        `Dispatch ranking skipped, using rating order: ${error instanceof Error ? error.message : String(error)}`,
      );
      return pool.slice(0, take);
    }
  }

  /** Every partner who may be offered this order, in the old order (rating, then completed orders). */
  private async eligibleIds(
    order: {
      serviceId: string;
      serviceIds?: string[];
      clientUserId?: string;
      serviceKind?: ServiceKind;
    },
    alreadyOfferedIds: string[],
    client: Tx | PrismaService,
    take: number,
    areaFilter: Prisma.PartnerProfileWhereInput,
  ) {
    // An admin's custom order (a service not in the catalog) goes to every available partner in the area:
    // nobody has that service switched on, so the skill filter would leave no one.
    const isCustom = await isCustomServiceId(client, order.serviceId);
    const skillFilter = isCustom
      ? {}
      : await this.skillFilter(
          client,
          order.serviceIds?.length ? order.serviceIds : [order.serviceId],
        );
    const partners = await client.partnerProfile.findMany({
      where: {
        ...areaFilter,
        // A company employee (Permanent) is never offered an order: theirs are given to them straight away, and only
        // in their own upazilas (pickCompanyEmployee; owner, 2026-12-09).
        isCompanyEmployee: false,
        // A negative wallet still gets the offer (and its notification); accepting waits until the due is
        // cleared (assertPartner). Such a partner is marked unavailable only because of the wallet.
        OR: [{ isAvailable: true }, { isBlockedForNegative: true }],
        /*
         * The partner's own find-me switch, turned off (owner, 2026-12-31: off means no new work either, the
         * way Fiverr's Out of Office does). It keeps a NEW offer away and nothing more: an offer they already
         * have, an order already theirs, and an order an admin hands them by name are all untouched, and so
         * is a company employee's own upazila work below -- an employee's assignments are the company's to
         * make, not theirs to switch off.
         */
        isDiscoverable: true,
        ...(alreadyOfferedIds.length > 0
          ? { id: { notIn: alreadyOfferedIds } }
          : {}),
        // Verified (KYC approved), or a partner from before KYC was required who is still in their grace period.
        AND: [kycAllowsOrdersWhere()],
        user: {
          /*
           * Home & Field: only accounts on the partner side right now, as always. Digital: an approved partner
           * sitting on their client side counts too (owner, 2026-12-12) — kycAllowsOrdersWhere above already
           * makes sure the partner side is verified.
           */
          role:
            order.serviceKind === ServiceKind.DIGITAL
              ? { in: [UserRole.PARTNER, UserRole.CLIENT] }
              : UserRole.PARTNER,
          status: 'ACTIVE',
          isRestricted: false,
          ...(order.clientUserId ? { id: { not: order.clientUserId } } : {}),
          ...skillFilter,
        },
      },
      orderBy: [{ rating: 'desc' }, { totalCompletedOrders: 'desc' }],
      take,
      select: { id: true },
    });
    return partners.map((partner) => partner.id);
  }

  /**
   * The company employee (Permanent partner) who gets this order straight away, if any (owner, 2026-12-09): one who
   * works in the order's upazila (never outside it) and offers its service, active, verified and taking orders. With
   * several, the one with the fewest running orders, then the best rated. Null: none, the order is offered as usual.
   */
  async pickCompanyEmployee(
    order: {
      serviceId: string;
      serviceIds?: string[];
      clientUserId?: string;
      location?: ServiceLocation | null;
      /** Given, only an employee of that kind is picked (docs/digital-service.md). */
      serviceKind?: ServiceKind;
    },
    client: Tx | PrismaService = this.prisma,
  ): Promise<string | null> {
    if (!order.location?.upazilaId) return null;
    const isCustom = await isCustomServiceId(client, order.serviceId);
    const skillFilter = isCustom
      ? {}
      : await this.skillFilter(
          client,
          order.serviceIds?.length ? order.serviceIds : [order.serviceId],
        );
    const employees = await client.partnerProfile.findMany({
      where: {
        ...(order.serviceKind ? { kind: order.serviceKind } : {}),
        isCompanyEmployee: true,
        serviceAreas: { some: { upazilaId: order.location.upazilaId } },
        // A due never stops an employee (their cash goes to a counselor), so a negative wallet does not count here.
        OR: [{ isAvailable: true }, { isBlockedForNegative: true }],
        AND: [kycAllowsOrdersWhere()],
        user: {
          role: UserRole.PARTNER,
          status: 'ACTIVE',
          isRestricted: false,
          ...(order.clientUserId ? { id: { not: order.clientUserId } } : {}),
          ...skillFilter,
        },
      },
      orderBy: [{ rating: 'desc' }, { totalCompletedOrders: 'desc' }],
      take: 50,
      select: {
        id: true,
        _count: {
          select: {
            orders: {
              where: {
                orderStatus: {
                  in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS],
                },
              },
            },
          },
        },
      },
    });
    if (employees.length === 0) return null;
    // Stable sort: equal counts keep the rating order.
    return [...employees].sort((a, b) => a._count.orders - b._count.orders)[0]
      .id;
  }

  /**
   * Offers the order to the next group of partners, unless a group is still deciding or the order has
   * been taken. Runs under a lock on the order row, so the first wave and the timed follow-up waves can
   * never overlap. Returns how many partners were offered the order.
   */
  /**
   * Which skills a partner needs. A cart order needs every sub-service in it switched on. A client's custom
   * order (the main service's hidden "Custom" sub-service) goes to anyone offering any sub-service of that main service.
   */
  private async skillFilter(
    client: Tx | PrismaService,
    serviceIds: string[],
  ): Promise<Prisma.UserWhereInput> {
    const ids = [...new Set(serviceIds)];
    if (ids.length === 1) {
      const service = await client.service.findUnique({
        where: { id: ids[0] },
        select: { isCustom: true, categoryId: true },
      });
      if (service?.isCustom)
        return {
          serviceAssignments: {
            some: {
              isActive: true,
              service: { categoryId: service.categoryId, isCustom: false },
            },
          },
        };
      return {
        serviceAssignments: { some: { serviceId: ids[0], isActive: true } },
      };
    }
    // A custom order is always a single item, so several ids are a cart: every one is needed.
    return {
      AND: ids.map((serviceId) => ({
        serviceAssignments: { some: { serviceId, isActive: true } },
      })),
    };
  }

  /**
   * Offers a pending order to the next group of partners. `freshRoundBy` (staff's "Send to a partner" → Offer, owner
   * 2026-12-08): the open offers are withdrawn and a new round starts from the top of the ranking, everyone eligible
   * again (an earlier answer is replaced by the new one), and a staff Hold order's hold is lifted once someone is
   * asked. The round is remembered by its first wave's 'WAVES' rows in the assignment log, so later waves of the same
   * round (the sweep, a decline) skip only those asked in this round.
   */
  async dispatchNextWave(
    orderId: string,
    knownLocation?: ServiceLocation,
    knownServiceIds?: string[],
    options: { freshRoundBy?: string } = {},
  ): Promise<number> {
    const isFreshRound = Boolean(options.freshRoundBy);
    const offered = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          orderStatus: true,
          isOnHold: true,
          serviceId: true,
          // Which of the two kinds it is (docs/digital-service.md): only partners of that kind are asked, and a
          // digital order is not narrowed by area.
          serviceKind: true,
          items: { select: { subServiceId: true } },
          client: { select: { userId: true } },
          bookingDetail: { select: { districtId: true, upazilaId: true } },
          offers: {
            select: {
              partnerId: true,
              wave: true,
              status: true,
              expiresAt: true,
              createdAt: true,
            },
          },
        },
      });
      // Staff's Hold order is never offered by itself: only staff send it on (order-assignment), with a fresh round.
      if (
        !order ||
        order.orderStatus !== OrderStatus.PENDING ||
        (order.isOnHold && !isFreshRound)
      )
        return null;

      const now = new Date();
      const isWaveStillOpen = order.offers.some(
        (offer) =>
          offer.status === OfferStatus.OFFERED && offer.expiresAt > now,
      );
      if (isWaveStillOpen && !isFreshRound) return null;

      // A Permanent partner (company employee) of this upazila gets it straight away: no offer, no Accept. It runs
      // at once (IN_PROGRESS), exactly as when a partner accepts or staff assign it; all open offers are withdrawn.
      const employeeId = await this.pickCompanyEmployee(
        {
          serviceId: order.serviceId,
          serviceIds:
            knownServiceIds ??
            (order.items?.length
              ? order.items.map((item) => item.subServiceId)
              : undefined),
          clientUserId: order.client.userId,
          location: knownLocation ?? order.bookingDetail,
          serviceKind: order.serviceKind,
        },
        tx,
      );
      if (employeeId) {
        await tx.order.update({
          where: { id: orderId },
          data: {
            partnerId: employeeId,
            orderStatus: OrderStatus.IN_PROGRESS,
            ...acceptanceStamp(OrderStatus.PENDING, OrderStatus.IN_PROGRESS),
            isOnHold: false,
            holdReason: null,
            heldAt: null,
            followUpAt: null,
          },
        });
        await this.closeOffersAfterAcceptance(tx, orderId, employeeId);
        return { assignedTo: employeeId };
      }

      // Who this round has asked already. Without a staff round, everyone ever asked (as before).
      const roundStart = isFreshRound
        ? now
        : (
            await tx.activityLog.findFirst({
              where: {
                type: ActivityLogType.ORDER_ASSIGNMENT,
                orderId,
                detail: WAVE_ROUND_MODE,
              },
              orderBy: { createdAt: 'desc' },
              select: { createdAt: true },
            })
          )?.createdAt;
      const askedThisRound = order.offers.filter(
        (offer) => !roundStart || offer.createdAt >= roundStart,
      );

      const partnerIds = await this.findEligiblePartnerIds(
        // The first wave runs before the booking details are saved, so the caller hands the location over.
        {
          serviceId: order.serviceId,
          // Like the location, the first wave runs before the order's items are saved.
          serviceIds:
            knownServiceIds ??
            (order.items?.length
              ? order.items.map((item) => item.subServiceId)
              : undefined),
          clientUserId: order.client.userId,
          location: knownLocation ?? order.bookingDetail,
          serviceKind: order.serviceKind,
        },
        askedThisRound.map((offer) => offer.partnerId),
        tx,
      );
      if (partnerIds.length === 0) return null;

      if (isFreshRound) {
        // Start from the top: whoever holds an open offer now loses it (they may be asked again in this round).
        await tx.orderOffer.updateMany({
          where: { orderId, status: OfferStatus.OFFERED },
          data: { status: OfferStatus.WITHDRAWN, respondedAt: now },
        });
        // Someone is being asked, so a staff Hold order now runs like any pending order (its follow-up is done).
        if (order.isOnHold)
          await tx.order.update({
            where: { id: orderId },
            data: {
              isOnHold: false,
              holdReason: null,
              heldAt: null,
              followUpAt: null,
            },
          });
        await logAssignments(
          tx,
          partnerIds.map((partnerId) => ({
            orderId,
            actorId: options.freshRoundBy!,
            partnerId,
            detail: WAVE_ROUND_MODE,
            createdAt: now,
          })),
        );
      }

      const wave = Math.max(0, ...order.offers.map((offer) => offer.wave)) + 1;
      const expiresAt = new Date(now.getTime() + offerSeconds() * 1000);
      // An offer row is one per partner and order: one asked in an earlier round gets theirs renewed. createdAt is
      // when this offer was made (the round check above reads it).
      const hasRow = new Set(order.offers.map((offer) => offer.partnerId));
      const renewed = partnerIds.filter((partnerId) => hasRow.has(partnerId));
      const fresh = partnerIds.filter((partnerId) => !hasRow.has(partnerId));
      if (fresh.length > 0)
        await tx.orderOffer.createMany({
          data: fresh.map((partnerId) => ({
            orderId,
            partnerId,
            wave,
            expiresAt,
            createdAt: now,
          })),
        });
      if (renewed.length > 0) {
        await tx.orderOffer.updateMany({
          where: { orderId, partnerId: { in: renewed } },
          data: {
            status: OfferStatus.OFFERED,
            wave,
            expiresAt,
            respondedAt: null,
            createdAt: now,
          },
        });
      }
      return { partnerIds, expiresAt };
    });

    if (!offered) return 0;
    if ('assignedTo' in offered && offered.assignedTo) {
      await this.notifyAssigned(orderId, offered.assignedTo);
      return 1;
    }
    if (!offered.partnerIds || !offered.expiresAt) return 0;
    await this.notifyOffered(orderId, offered.partnerIds, offered.expiresAt);
    return offered.partnerIds.length;
  }

  /**
   * Tells each offered partner's open app about the new order, right after the offers are saved. A failure
   * here must never undo the dispatch: the partner's list still picks the offer up on its next refresh.
   */
  private async notifyOffered(
    orderId: string,
    partnerIds: string[],
    expiresAt: Date,
  ) {
    try {
      const [order, partners] = await Promise.all([
        this.prisma.order.findUnique({
          where: { id: orderId },
          select: { referenceCode: true, service: { select: { name: true } } },
        }),
        this.prisma.partnerProfile.findMany({
          where: { id: { in: partnerIds } },
          select: { userId: true },
        }),
      ]);
      void this.notifier?.notifyUsers(
        orderId,
        partners.map(({ userId }) => userId),
        {
          text: 'New order offer',
          body: 'Accept it before the time runs out.',
        },
      );
      for (const { userId } of partners) {
        this.events.publishToUser(userId, 'orderOffer', {
          orderId,
          referenceCode: order?.referenceCode ?? null,
          serviceName: order?.service.name ?? null,
          expiresAt: expiresAt.toISOString(),
        });
      }
    } catch (error) {
      this.logger.warn(
        `Could not notify partners about order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Tells the Permanent partner's open app that an order was given to them (the same event as staff's Assign). */
  private async notifyAssigned(orderId: string, partnerId: string) {
    try {
      const [order, partner] = await Promise.all([
        this.prisma.order.findUnique({
          where: { id: orderId },
          select: { referenceCode: true, service: { select: { name: true } } },
        }),
        this.prisma.partnerProfile.findUnique({
          where: { id: partnerId },
          select: { userId: true },
        }),
      ]);
      if (partner) {
        void this.notifier?.notifyUsers(orderId, [partner.userId], {
          text: 'A new order has been given to you',
          body: 'Start the work at the scheduled time.',
        });
        void this.notifier?.notifyOrder(orderId, {
          to: ['CLIENT', 'COUNSELOR'],
          text: 'A partner has been arranged',
          body: 'Work starts at the scheduled time.',
        });
      }
      if (partner)
        this.events.publishToUser(partner.userId, 'orderAssigned', {
          orderId,
          referenceCode: order?.referenceCode ?? null,
          serviceName: order?.service.name ?? null,
        });
    } catch (error) {
      this.logger.warn(
        `Could not notify the partner about order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Close offers whose time ran out, then offer those orders to the next group. The scheduler calls this every 10 seconds. */
  async advanceExpiredWaves(): Promise<number> {
    const now = new Date();
    await this.prisma.orderOffer.updateMany({
      where: { status: OfferStatus.OFFERED, expiresAt: { lte: now } },
      data: { status: OfferStatus.EXPIRED },
    });

    // Pending orders that were offered at least once and have nobody deciding right now.
    const waiting = await this.prisma.order.findMany({
      // Held ones (staff's Hold order) wait for staff, so they are left out here rather than skipped one by one.
      where: {
        orderStatus: OrderStatus.PENDING,
        isOnHold: false,
        offers: { some: {}, none: { status: OfferStatus.OFFERED } },
      },
      select: { id: true },
      take: 100,
    });

    let offered = 0;
    for (const { id } of waiting) {
      try {
        offered += await this.dispatchNextWave(id);
      } catch (error) {
        this.logger.warn(
          `Could not offer order ${id} to the next group: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return offered;
  }

  /** The partner must hold a live offer for the order to take it. Returns that offer's id. */
  async assertLiveOffer(
    orderId: string,
    partnerId: string,
    client: Tx | PrismaService = this.prisma,
  ): Promise<string> {
    const offer = await client.orderOffer.findUnique({
      where: { orderId_partnerId: { orderId, partnerId } },
    });
    if (
      !offer ||
      offer.status !== OfferStatus.OFFERED ||
      offer.expiresAt <= new Date()
    ) {
      throw new BadRequestException('This order is no longer offered to you');
    }
    return offer.id;
  }

  /**
   * Settles the offers once a partner has taken the order: theirs is accepted, everyone else's is withdrawn.
   * Call it in the same transaction that gave the order to this partner.
   */
  async closeOffersAfterAcceptance(
    tx: Tx,
    orderId: string,
    acceptedPartnerId: string,
  ): Promise<void> {
    const now = new Date();
    // The order now runs on the accepting partner's own commission percent (it was the stand-in's until now).
    const [percent, order] = await Promise.all([
      partnerCommissionPercent(tx, acceptedPartnerId),
      tx.order.findUnique({
        where: { id: orderId },
        select: { totalPrice: true },
      }),
    ]);
    if (order) {
      await tx.order.update({
        where: { id: orderId },
        data: {
          commissionRate: percent,
          adminCommission: commissionFor(Number(order.totalPrice), percent),
        },
      });
    }
    await tx.orderOffer.updateMany({
      where: { orderId, partnerId: acceptedPartnerId },
      data: { status: OfferStatus.ACCEPTED, respondedAt: now },
    });
    await tx.orderOffer.updateMany({
      where: {
        orderId,
        partnerId: { not: acceptedPartnerId },
        status: OfferStatus.OFFERED,
      },
      data: { status: OfferStatus.WITHDRAWN, respondedAt: now },
    });
  }

  /** A partner turns down their offer. The order stays for the others; if that was the last open offer, the next group is asked at once. */
  async declineOffer(
    orderId: string,
    actor: { id: string; role: UserRole },
  ): Promise<{ declined: true }> {
    if (actor.role !== UserRole.PARTNER)
      throw new ForbiddenException('Only a partner can decline an offer');
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId: actor.id },
      select: { id: true },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');

    const declined = await this.prisma.orderOffer.updateMany({
      where: { orderId, partnerId: partner.id, status: OfferStatus.OFFERED },
      data: { status: OfferStatus.DECLINED, respondedAt: new Date() },
    });
    if (declined.count === 0)
      throw new ConflictException(
        'There is no open offer for you on this order',
      );
    // An admin's reassignment offer on a running order ends here too (the order stays with its partner).
    try {
      await this.prisma.orderReassignment.updateMany({
        where: { orderId, toPartnerId: partner.id, state: 'OFFERED' },
        data: { state: 'CLOSED' },
      });
    } catch (error) {
      this.logger.warn(
        `Could not close the reassignment offer on order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const stillOpen = await this.prisma.orderOffer.count({
      where: {
        orderId,
        status: OfferStatus.OFFERED,
        expiresAt: { gt: new Date() },
      },
    });
    if (stillOpen === 0) await this.dispatchNextWave(orderId);
    return { declined: true };
  }
}
