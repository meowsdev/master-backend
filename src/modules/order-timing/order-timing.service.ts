import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  TimeExtensionKind,
  TimeExtensionStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { assertNoPhoneNumber } from '../../common/contact-privacy';
import {
  isHoldStaff as isHoldStaffRole,
  isOrderStaff,
} from '../auth/role-policy';
import { RequestTimeExtensionDto } from './dto/order-timing.dto';
import { reassignedAway } from './reassigned-away';
import { followUpMissesSince } from './follow-up-misses';
import {
  ARRIVAL_DISPUTE_WINDOW_MIN,
  EXTENSION_AUTO_ACCEPT_MIN,
  isRunningStatus,
  MAX_EXTENSIONS_PER_KIND,
  orderTiming,
  plannedWorkMinutes,
  punctualityStats,
  TIMING_SELECT,
  WATCH_LATE_ORDERS,
  WATCH_SCORE_BELOW,
} from './timing-rules';
import { isWorkingPartner } from '../../common/order-party';
import { DAY_MS } from '../../common/time';
import { loadOrderOrThrow } from '../../common/load-order';

interface Actor {
  id: string;
  role: UserRole;
}

/** The punctuality score and the admin's partner card look at this many days (same as the Level system). */
export const PUNCTUALITY_WINDOW_DAYS = 60;
/** The admin watch list looks at this many days. */
const WATCH_WINDOW_DAYS = 30;

const ORDER_SELECT = {
  id: true,
  referenceCode: true,
  partnerId: true,
  ...TIMING_SELECT,
  partner: { select: { userId: true } },
  specialist: { select: { userId: true } },
  client: { select: { userId: true } },
} as const;

type LoadedOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const isWorker = (order: LoadedOrder, actor: Actor) =>
  isWorkingPartner(order, actor);
const isHoldStaff = (actor: Actor) => isHoldStaffRole(actor.role);

/**
 * On-time service (rules in timing-rules.ts): "arrived, work started", the client's "did not come" and an admin's
 * decision on it, time extensions, and punctuality numbers for admins and the dispatch ranking.
 * Nothing here changes an order's status, price or payment.
 */
@Injectable()
export class OrderTimingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: OrderNotifierService,
  ) {}

  private loadOrder(orderId: string) {
    return loadOrderOrThrow(this.prisma, orderId, ORDER_SELECT);
  }

  private async actorName(actor: Actor) {
    const user = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: { name: true, username: true },
    });
    return user?.name ?? user?.username ?? null;
  }

  /** The partner or specialist presses "arrived, work started": the work deadline starts counting. */
  async markArrived(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    if (!isWorker(order, actor))
      throw new ForbiddenException(
        'Only the partner or specialist of this order can mark arrival',
      );
    const now = new Date();
    const timing = orderTiming(order, now);
    if (!timing)
      throw new BadRequestException(
        'This order has no visit time to arrive for',
      );
    if (order.arrivedAt)
      throw new BadRequestException('Arrival is already marked');
    if (order.isOnHold)
      throw new BadRequestException('The order is on hold: resume it first');
    if (!isRunningStatus(order.orderStatus))
      throw new BadRequestException('Only a running order can be started');
    if (!timing.canMarkArrived)
      throw new BadRequestException(
        'It is too early: mark arrival on the day of the visit',
      );

    const workMinutes = plannedWorkMinutes(order.items);
    const name = await this.actorName(actor);
    await this.prisma.$transaction(async (tx) => {
      // The null guard makes a double tap mark it once.
      const marked = await tx.order.updateMany({
        where: { id: order.id, arrivedAt: null },
        data: { arrivedAt: now, workMinutes },
      });
      if (marked.count === 0)
        throw new ConflictException('Arrival is already marked');
      await tx.orderStatusLog.create({
        data: {
          orderId: order.id,
          changedById: actor.id,
          changedByRole: actor.role,
          changedByName: name,
          fromStatus: order.orderStatus,
          toStatus: order.orderStatus,
          wasOnHold: false,
          isOnHold: false,
          reason:
            timing.arrivalLateMin > 0
              ? `Arrived, work started (${timing.arrivalLateMin} minutes late)`
              : 'Arrived, work started',
        },
      });
    });
    // The client is waiting for them, and the counselor watches the clock.
    await this.notifier.notifyOrder(order.id, {
      to: ['CLIENT', 'COUNSELOR'],
      text:
        timing.arrivalLateMin > 0
          ? `${name} arrived, work started (${timing.arrivalLateMin} minutes late)`
          : `${name} arrived, work started`,
      exceptUserId: actor.id,
    });
    return orderTiming({ ...order, arrivedAt: now, workMinutes }, now);
  }

  /** The client says the partner did not actually come. An admin looks into it (resolveArrivalDispute). */
  async disputeArrival(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    if (order.client.userId !== actor.id)
      throw new ForbiddenException(
        'Only the client of this order can say this',
      );
    if (!order.arrivedAt)
      throw new BadRequestException('Arrival has not been marked');
    if (order.arrivalDisputedAt)
      throw new BadRequestException('You have already reported this');
    if (
      Date.now() - order.arrivedAt.getTime() >
      ARRIVAL_DISPUTE_WINDOW_MIN * 60_000
    ) {
      throw new BadRequestException(
        'This can be reported only within 24 hours of the arrival',
      );
    }
    await this.prisma.order.update({
      where: { id: order.id },
      data: { arrivalDisputedAt: new Date(), arrivalDisputeConfirmed: null },
    });
    await this.notifier.notifyOrder(order.id, {
      to: ['COUNSELOR', 'PARTNER', 'SPECIALIST'],
      text: 'The client says the partner did not come',
      exceptUserId: actor.id,
    });
    return { ok: true };
  }

  /** An admin decides a "did not come" report. Confirmed counts heavily against the partner's punctuality. */
  async resolveArrivalDispute(
    orderId: string,
    confirmed: boolean,
    actor: Actor,
  ) {
    if (!isHoldStaff(actor))
      throw new ForbiddenException('Only an admin can decide this');
    const order = await this.loadOrder(orderId);
    if (!order.arrivalDisputedAt)
      throw new BadRequestException('The client has not reported this order');
    await this.prisma.order.update({
      where: { id: order.id },
      data: { arrivalDisputeConfirmed: confirmed },
    });
    await this.notifier.notifyOrder(order.id, {
      to: ['CLIENT', 'PARTNER', 'SPECIALIST', 'COUNSELOR'],
      text: confirmed
        ? 'The admin agreed: the partner did not come'
        : 'The admin did not accept the report',
      exceptUserId: actor.id,
    });
    return { ok: true };
  }

  /** The partner / specialist asks for more time, before the deadline passes. The client answers. */
  async requestExtension(
    orderId: string,
    dto: RequestTimeExtensionDto,
    actor: Actor,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3)
      throw new BadRequestException('Write why more time is needed');
    // The client reads it.
    assertNoPhoneNumber(reason);

    const order = await this.loadOrder(orderId);
    if (!isWorker(order, actor))
      throw new ForbiddenException(
        'Only the partner or specialist of this order can ask for more time',
      );
    if (!isRunningStatus(order.orderStatus) || order.completedAt)
      throw new BadRequestException('Only a running order can get more time');
    if (order.isOnHold)
      throw new BadRequestException(
        'The order is on hold: the clock is already stopped',
      );
    const now = new Date();
    const timing = orderTiming(order, now);
    if (!timing)
      throw new BadRequestException('This order has no deadline to extend');

    const isArrival = dto.kind === TimeExtensionKind.ARRIVAL;
    if (isArrival && order.arrivedAt)
      throw new BadRequestException(
        'You have already arrived: ask for more time to finish instead',
      );
    if (!isArrival && !order.arrivedAt)
      throw new BadRequestException(
        'Mark arrival first: the work time starts then',
      );
    // Like Fiverr: more time is asked for before the deadline, not after being late.
    const deadline = new Date(isArrival ? timing.arriveBy : timing.finishBy!);
    if (now >= deadline)
      throw new BadRequestException(
        'The deadline has already passed: more time had to be asked for before it',
      );

    const earlier = await this.prisma.orderTimeExtension.findMany({
      where: { orderId: order.id, kind: dto.kind },
      select: { status: true },
    });
    if (
      earlier.some(
        (extension) => extension.status === TimeExtensionStatus.PENDING,
      )
    ) {
      throw new BadRequestException(
        'The client has not answered your last request yet',
      );
    }
    if (earlier.length >= MAX_EXTENSIONS_PER_KIND)
      throw new BadRequestException(
        `More time can be asked for at most ${MAX_EXTENSIONS_PER_KIND} times`,
      );

    const created = await this.prisma.orderTimeExtension.create({
      data: {
        orderId: order.id,
        kind: dto.kind,
        minutes: dto.minutes,
        reason,
        requestedById: actor.id,
        requestedByName: await this.actorName(actor),
        autoAcceptAt: new Date(
          now.getTime() + EXTENSION_AUTO_ACCEPT_MIN * 60_000,
        ),
      },
    });
    await this.notifier.notifyOrder(order.id, {
      to: ['CLIENT', 'COUNSELOR'],
      text: `${dto.minutes} more minutes asked for ${isArrival ? 'arriving' : 'finishing the work'}`,
      body: reason,
      exceptUserId: actor.id,
    });
    return created;
  }

  /** The order's extension requests, newest first: for its client, partner, specialist and staff. */
  async listExtensions(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    if (
      !isWorker(order, actor) &&
      order.client.userId !== actor.id &&
      !isOrderStaff(actor.role)
    ) {
      throw new ForbiddenException('You cannot see this order');
    }
    return this.prisma.orderTimeExtension.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** The client (or an admin) answers. Accepting moves the deadline by the asked minutes. */
  async respondExtension(extensionId: string, accept: boolean, actor: Actor) {
    const extension = await this.prisma.orderTimeExtension.findUnique({
      where: { id: extensionId },
    });
    if (!extension) throw new NotFoundException('Request not found');
    const order = await this.loadOrder(extension.orderId);
    if (order.client.userId !== actor.id && !isHoldStaff(actor))
      throw new ForbiddenException(
        'Only the client of this order can answer',
      );
    if (!isRunningStatus(order.orderStatus))
      throw new BadRequestException('This order is no longer running');

    const status = accept
      ? TimeExtensionStatus.ACCEPTED
      : TimeExtensionStatus.DECLINED;
    const answered = await this.prisma.$transaction(async (tx) => {
      // The PENDING guard makes a double tap (or the auto-accept at the same moment) apply once.
      const claimed = await tx.orderTimeExtension.updateMany({
        where: { id: extensionId, status: TimeExtensionStatus.PENDING },
        data: { status, respondedById: actor.id, respondedAt: new Date() },
      });
      if (claimed.count === 0)
        throw new ConflictException('This request was already answered');
      if (accept)
        await tx.order.update({
          where: { id: order.id },
          data: shiftFor(extension.kind, extension.minutes),
        });
      return tx.orderTimeExtension.findUniqueOrThrow({
        where: { id: extensionId },
      });
    });
    await this.notifier.notifyOrder(order.id, {
      to: ['PARTNER', 'SPECIALIST'],
      text: accept
        ? `${extension.minutes} extra minutes given`
        : 'The request for extra time was not accepted',
      exceptUserId: actor.id,
    });
    return answered;
  }

  /** Called every few minutes: requests the client left unanswered are accepted. Returns how many. */
  async autoAcceptDue(now = new Date()): Promise<number> {
    const due = await this.prisma.orderTimeExtension.findMany({
      where: {
        status: TimeExtensionStatus.PENDING,
        autoAcceptAt: { lte: now },
      },
      select: { id: true, orderId: true, kind: true, minutes: true },
      take: 200,
    });
    let accepted = 0;
    for (const extension of due) {
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.orderTimeExtension.updateMany({
          where: { id: extension.id, status: TimeExtensionStatus.PENDING },
          data: { status: TimeExtensionStatus.AUTO_ACCEPTED, respondedAt: now },
        });
        if (claimed.count === 0) return;
        await tx.order.update({
          where: { id: extension.orderId },
          data: shiftFor(extension.kind, extension.minutes),
        });
        accepted += 1;
      });
    }
    return accepted;
  }

  /** Timed orders a partner took since `since`, with what punctuality needs. */
  private timedOrders(where: Prisma.OrderWhereInput) {
    return this.prisma.order.findMany({
      where: {
        isTimed: true,
        acceptedAt: { not: null },
        orderStatus: { not: OrderStatus.PENDING },
        ...where,
      },
      select: {
        id: true,
        referenceCode: true,
        partnerId: true,
        ...TIMING_SELECT,
        timeExtensions: { select: { status: true } },
      },
      orderBy: { acceptedAt: 'desc' },
    });
  }

  /** One partner's punctuality score (0-100) over the window, or null with nothing counted. For the dispatch ranking. */
  async scoreFor(partnerId: string): Promise<number | null> {
    const since = new Date(Date.now() - PUNCTUALITY_WINDOW_DAYS * DAY_MS);
    const [orders, removed, misses] = await Promise.all([
      this.timedOrders({ partnerId, acceptedAt: { gte: since } }),
      reassignedAway(this.prisma, since, partnerId),
      followUpMissesSince(this.prisma, since, partnerId),
    ]);
    return punctualityStats(
      orders,
      new Date(),
      removed.get(partnerId) ?? [],
      misses.get(partnerId) ?? 0,
    ).score;
  }

  /** The admin's card on a partner (found by their account id): numbers over the window and the recent late orders. */
  async partnerReport(partnerUserId: string) {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId: partnerUserId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('Partner not found');
    const partnerId = profile.id;
    const now = new Date();
    const since = new Date(now.getTime() - PUNCTUALITY_WINDOW_DAYS * DAY_MS);
    const [orders, removed, misses] = await Promise.all([
      this.timedOrders({ partnerId, acceptedAt: { gte: since } }),
      reassignedAway(this.prisma, since, partnerId),
      followUpMissesSince(this.prisma, since, partnerId),
    ]);
    const late = orders
      .map((order) => ({ order, timing: orderTiming(order, now) }))
      .filter(
        ({ order, timing }) =>
          timing &&
          (timing.arrivalLateMin > 0 ||
            timing.workLateMin > 0 ||
            order.arrivalDisputedAt),
      )
      .slice(0, 20)
      .map(({ order, timing }) => ({
        orderId: order.id,
        referenceCode: order.referenceCode,
        slotStart: timing!.slotStart,
        arrivalLateMin: timing!.arrivalLateMin,
        workLateMin: timing!.workLateMin,
        arrivalDisputedAt: timing!.arrivalDisputedAt,
        arrivalDisputeConfirmed: timing!.arrivalDisputeConfirmed,
        phase: timing!.phase,
      }));
    const removedOrders = removed.get(partnerId) ?? [];
    return {
      windowDays: PUNCTUALITY_WINDOW_DAYS,
      ...punctualityStats(
        orders,
        now,
        removedOrders,
        misses.get(partnerId) ?? 0,
      ),
      lateOrders: late,
      // Orders an admin gave to someone else before this partner arrived (and how many of those were late).
      reassignedAway: removedOrders.length,
    };
  }

  /**
   * Partners an admin should look at: in the last WATCH_WINDOW_DAYS, more than WATCH_LATE_ORDERS late orders, or a
   * punctuality score under WATCH_SCORE_BELOW. Worst first. What to do (warn, give fewer orders, suspend) is the
   * admin's call.
   */
  async watchList() {
    const now = new Date();
    const since = new Date(now.getTime() - WATCH_WINDOW_DAYS * DAY_MS);
    const [orders, removed, misses] = await Promise.all([
      this.timedOrders({ acceptedAt: { gte: since } }),
      reassignedAway(this.prisma, since),
      followUpMissesSince(this.prisma, since),
    ]);
    const byPartner = new Map<string, typeof orders>();
    for (const order of orders)
      byPartner.set(order.partnerId, [
        ...(byPartner.get(order.partnerId) ?? []),
        order,
      ]);
    // A partner whose only orders in the window were taken away for being late is on the list too.
    for (const partnerId of removed.keys())
      if (!byPartner.has(partnerId)) byPartner.set(partnerId, []);
    // So is one who only missed follow-ups.
    for (const partnerId of misses.keys())
      if (!byPartner.has(partnerId)) byPartner.set(partnerId, []);

    const flagged = [...byPartner.entries()]
      .map(([partnerId, list]) => {
        const removedOrders = removed.get(partnerId) ?? [];
        const stats = punctualityStats(
          list,
          now,
          removedOrders,
          misses.get(partnerId) ?? 0,
        );
        const lateOrders =
          list.filter((order) => {
            const timing = orderTiming(order, now);
            return (
              order.arrivalDisputeConfirmed ||
              (timing && (timing.arrivalLateMin > 0 || timing.workLateMin > 0))
            );
          }).length +
          removedOrders.filter(
            (order) => order.arrivalLateMin > 0 || order.noShowConfirmed,
          ).length;
        return { partnerId, lateOrders, ...stats };
      })
      .filter(
        (row) =>
          row.lateOrders > WATCH_LATE_ORDERS ||
          (row.score !== null && row.score < WATCH_SCORE_BELOW),
      );
    if (flagged.length === 0) return [];

    const partners = await this.prisma.partnerProfile.findMany({
      where: { id: { in: flagged.map((row) => row.partnerId) } },
      select: {
        id: true,
        companyName: true,
        user: { select: { id: true, name: true, username: true } },
      },
    });
    const byId = new Map(partners.map((partner) => [partner.id, partner]));
    return flagged
      .map((row) => {
        const partner = byId.get(row.partnerId);
        return {
          ...row,
          userId: partner?.user.id ?? null,
          name:
            partner?.companyName?.trim() ||
            partner?.user.name ||
            (partner?.user.username ? `@${partner.user.username}` : null),
        };
      })
      .sort(
        (a, b) =>
          (a.score ?? 100) - (b.score ?? 100) || b.lateOrders - a.lateOrders,
      );
  }
}

/** The order update that moves a deadline by an accepted extension. */
function shiftFor(
  kind: TimeExtensionKind,
  minutes: number,
): Prisma.OrderUpdateInput {
  return kind === TimeExtensionKind.ARRIVAL
    ? { arrivalShiftMin: { increment: minutes } }
    : { workShiftMin: { increment: minutes } };
}
