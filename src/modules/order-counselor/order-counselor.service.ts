import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ActivityLogType,
  OrderStatus,
  Prisma,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { counselorMay } from '../auth/counselor-permissions';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import type { Actor } from '../../common/actor';
import { logCounselorChange } from '../orders/activity-log';

/** An order still being worked on: it counts toward a counselor's load and keeps a counselor. Hold stays here. */
export const RUNNING_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
  OrderStatus.DISPUTED,
];

/** The socket event a counselor's open tabs hear when an order becomes theirs. */
export const COUNSELOR_ORDER_EVENT = 'counselor:order-assigned';

export type CounselorAssignKind = 'AUTO' | 'OWN' | 'HANDOVER' | 'REBALANCE';

type Assignment = {
  orderId: string;
  referenceCode: string;
  fromCounselorId: string | null;
  toCounselorId: string;
  kind: CounselorAssignKind;
};

/** One sweep handles at most this many orders; the rest wait for the next minute. */
const SWEEP_BATCH = 200;

/** Serialises every pick, so two orders made at the same moment never both go to the same "least busy" counselor. */
const LOCK_KEY = 482_190_331;

/*
 * Counselors on orders (owner, 2026-12-07; docs/counselor-permissions.md):
 * - Every order gets a counselor: the one with the fewest running orders (ties: random). A counselor who made the
 *   order keeps it. A paused counselor ("gets no new orders") keeps theirs and gets no new ones.
 * - Running orders with no counselor (old orders, or a counselor whose account was turned off or moved to another
 *   position) are shared out the same way by the sweeper, one order at a time, so the load stays even.
 * - Admin and manager hand an order to another counselor; a counselor may too while the admin's switch is on.
 * Best effort everywhere: placing an order never waits on or fails because of this; the sweeper catches up.
 */
@Injectable()
export class OrderCounselorService {
  private readonly logger = new Logger(OrderCounselorService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(USER_EVENT_PUBLISHER)
    private readonly events?: UserEventPublisher,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** A new order: to the counselor who made it, else to the least busy one. Never throws. */
  async assignNewOrder(orderId: string, creatorId?: string | null) {
    try {
      const own = creatorId ? await this.activeCounselor(creatorId) : null;
      const done = await this.prisma.$transaction(async (tx) => {
        await this.lock(tx);
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, referenceCode: true, counselorId: true },
        });
        if (!order || order.counselorId) return [];
        if (own) return this.move(tx, order, own.id, 'OWN', own.id);
        const picker = await this.loadPicker(tx);
        const to = picker.next();
        return to ? this.move(tx, order, to, 'AUTO', null) : [];
      });
      this.announce(done);
    } catch (error) {
      this.logger.warn(
        `Could not give order ${orderId} a counselor now; the sweeper will: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Every running order whose counselor is missing or can no longer take it (turned off, banned, not a counselor any
   * more) goes to the least busy counselor, recounted after each one. Oldest first. Returns how many moved.
   */
  async sweep(): Promise<number> {
    const done = await this.prisma.$transaction(
      async (tx) => {
        await this.lock(tx);
        const orders = await tx.order.findMany({
          where: {
            orderStatus: { in: RUNNING_ORDER_STATUSES },
            OR: [
              { counselorId: null },
              {
                counselor: {
                  OR: [
                    { role: { not: UserRole.COUNSELOR } },
                    { status: { not: UserStatus.ACTIVE } },
                  ],
                },
              },
            ],
          },
          orderBy: { createdAt: 'asc' },
          take: SWEEP_BATCH,
          select: { id: true, referenceCode: true, counselorId: true },
        });
        if (orders.length === 0) return [];
        const picker = await this.loadPicker(tx);
        const moved: Assignment[] = [];
        for (const order of orders) {
          const to = picker.next();
          if (!to) break; // no counselor can take orders right now
          moved.push(
            ...(await this.move(
              tx,
              order,
              to,
              order.counselorId ? 'REBALANCE' : 'AUTO',
              null,
            )),
          );
        }
        return moved;
      },
      { timeout: 30_000 },
    );
    this.announce(done);
    return done.length;
  }

  /** Staff moves an order to another counselor. */
  async handover(
    orderId: string,
    toCounselorId: string,
    actor: Actor,
    reason?: string,
  ) {
    if (!this.mayHandover(actor.role))
      throw new ForbiddenException('You cannot hand orders over');
    const target = await this.activeCounselor(toCounselorId);
    if (!target)
      throw new BadRequestException('That person is not an active counselor');
    const done = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: { id: true, referenceCode: true, counselorId: true },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.counselorId === toCounselorId)
        throw new BadRequestException(
          'This order is already with that counselor',
        );
      return this.move(
        tx,
        order,
        toCounselorId,
        'HANDOVER',
        actor.id,
        reason?.trim() || null,
      );
    });
    this.announce(done);
    void this.notifier?.notifyUsers(orderId, [toCounselorId], {
      text: 'This order has been given to you',
      body: reason?.trim()
        ? `Reason: ${reason.trim().slice(0, 200)}`
        : 'You are now the counselor for this order.',
      exceptUserId: actor.id,
    });
    return { orderId, counselorId: toCounselorId };
  }

  /** Admin: stop or restart new orders for one counselor. Their current orders stay with them. */
  async setPaused(counselorId: string, isPaused: boolean) {
    const counselor = await this.prisma.user.findFirst({
      where: { id: counselorId, role: UserRole.COUNSELOR },
      select: { id: true },
    });
    if (!counselor) throw new NotFoundException('Counselor not found');
    await this.prisma.counselorProfile.upsert({
      where: { userId: counselorId },
      update: { isPaused },
      create: { userId: counselorId, isPaused },
    });
    return { id: counselorId, isPaused };
  }

  /** Every counselor with their running order count (staff see this to hand over and to read the tag). */
  async list() {
    const [counselors, counts] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: UserRole.COUNSELOR },
        select: {
          id: true,
          name: true,
          status: true,
          profilePhoto: true,
          counselorProfile: { select: { isPaused: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.runningCounts(this.prisma),
    ]);
    return counselors.map((c) => ({
      id: c.id,
      name: c.name,
      profilePhoto: c.profilePhoto,
      isActive: c.status === UserStatus.ACTIVE,
      isPaused: c.counselorProfile?.isPaused ?? false,
      runningOrders: counts.get(c.id) ?? 0,
    }));
  }

  /** Who held an order, newest first. */
  async history(orderId: string) {
    const rows = await this.prisma.activityLog.findMany({
      where: { type: ActivityLogType.ORDER_COUNSELOR, orderId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const ids = [
      ...new Set(
        rows
          .flatMap((r) => [r.fromUserId, r.toUserId, r.actorId])
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = (id: string | null) =>
      id ? (users.find((u) => u.id === id)?.name ?? null) : null;
    return rows.map((r) => ({
      id: r.id,
      // The response keeps the name the admin page already reads: the column behind it is `detail` now.
      kind: r.detail,
      reason: r.reason,
      createdAt: r.createdAt,
      from: r.fromUserId
        ? { id: r.fromUserId, name: nameOf(r.fromUserId) }
        : null,
      to: r.toUserId ? { id: r.toUserId, name: nameOf(r.toUserId) } : null,
      actor: r.actorId ? { id: r.actorId, name: nameOf(r.actorId) } : null,
    }));
  }

  mayHandover(role: UserRole | string) {
    return (
      role === UserRole.ADMIN ||
      role === UserRole.MANAGER ||
      counselorMay(role, 'canHandoverOrders')
    );
  }

  private activeCounselor(userId: string) {
    return this.prisma.user.findFirst({
      where: {
        id: userId,
        role: UserRole.COUNSELOR,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
  }

  private async lock(tx: Prisma.TransactionClient) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
  }

  private async runningCounts(db: Prisma.TransactionClient | PrismaService) {
    const grouped = await db.order.groupBy({
      by: ['counselorId'],
      where: {
        orderStatus: { in: RUNNING_ORDER_STATUSES },
        counselorId: { not: null },
      },
      _count: { _all: true },
    });
    return new Map(
      grouped.map((g) => [g.counselorId as string, g._count._all]),
    );
  }

  /** Who may get new orders, with their load; next() picks the least busy (random among equals) and counts it. */
  private async loadPicker(tx: Prisma.TransactionClient) {
    const [eligible, counts] = await Promise.all([
      tx.user.findMany({
        where: {
          role: UserRole.COUNSELOR,
          status: UserStatus.ACTIVE,
          NOT: { counselorProfile: { isPaused: true } },
        },
        select: { id: true },
      }),
      this.runningCounts(tx),
    ]);
    const load = new Map(eligible.map((c) => [c.id, counts.get(c.id) ?? 0]));
    return {
      next: (): string | null => {
        if (load.size === 0) return null;
        const least = Math.min(...load.values());
        const tied = [...load.entries()]
          .filter(([, n]) => n === least)
          .map(([id]) => id);
        const id = tied[Math.floor(Math.random() * tied.length)];
        load.set(id, least + 1);
        return id;
      },
    };
  }

  private async move(
    tx: Prisma.TransactionClient,
    order: { id: string; referenceCode: string; counselorId: string | null },
    toCounselorId: string,
    kind: CounselorAssignKind,
    actorId: string | null,
    reason: string | null = null,
  ): Promise<Assignment[]> {
    const from = order.counselorId;
    // Only if nobody moved it meanwhile.
    const changed = await tx.order.updateMany({
      where: { id: order.id, counselorId: from },
      data: { counselorId: toCounselorId },
    });
    if (changed.count !== 1) return [];
    await logCounselorChange(tx, {
      orderId: order.id,
      fromUserId: from,
      toUserId: toCounselorId,
      actorId,
      detail: kind,
      reason,
    });
    return [
      {
        orderId: order.id,
        referenceCode: order.referenceCode,
        fromCounselorId: from,
        toCounselorId,
        kind,
      },
    ];
  }

  private announce(assignments: Assignment[]) {
    if (!this.events) return;
    for (const a of assignments) {
      try {
        this.events.publishToUser(a.toCounselorId, COUNSELOR_ORDER_EVENT, {
          orderId: a.orderId,
          referenceCode: a.referenceCode,
          kind: a.kind,
        });
        // The one who lost it refreshes their list too.
        if (a.fromCounselorId)
          this.events.publishToUser(a.fromCounselorId, COUNSELOR_ORDER_EVENT, {
            orderId: a.orderId,
            referenceCode: a.referenceCode,
            kind: a.kind,
            removed: true,
          });
      } catch {
        // A missed alert only delays the popup; the order list still shows it.
      }
    }
  }
}
