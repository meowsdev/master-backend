import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  OrderStatusRequestState,
  Prisma,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { isOrderStaff } from '../auth/role-policy';
import {
  assertValidSchedule,
  HOUR_SLOTS,
} from '../order-placement/order-schedule';
import { slotWindow } from '../order-timing/timing-rules';
import { RequestScheduleChangeDto } from './dto/schedule-change.dto';

interface Actor {
  id: string;
  role: UserRole;
  name?: string | null;
}

/** Nobody answered: the new time stands (owner, 2026-12-10: three hours). */
export const SCHEDULE_AUTO_APPROVE_MS = 3 * 60 * 60 * 1000;

/**
 * A digital order moves its delivery deadline, not a visit hour, and the customer is given longer to think about
 * it: three days, then the new deadline stands (owner, 2026-12-12). Staff can approve it at any time.
 */
export const DEADLINE_AUTO_APPROVE_MS = 3 * 24 * 60 * 60 * 1000;

/** Whose approval a change waits for. */
export type ApproverSide = 'CUSTOMER' | 'PROVIDER';

/** The visit time can still be moved while the order runs and nobody has arrived yet. */
const CHANGEABLE_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];

const ORDER_SELECT = {
  id: true,
  orderStatus: true,
  serviceKind: true,
  arrivedAt: true,
  providerId: true,
  counselorId: true,
  customer: { select: { userId: true } },
  provider: { select: { userId: true } },
  technician: { select: { userId: true } },
  bookingDetail: { select: { scheduledDate: true, timeSlot: true } },
} as const;

type LoadedOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const dayOf = (date: string) => new Date(`${date}T00:00:00.000Z`);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** "2026-12-14" + "03:00 PM - 04:00 PM" → "14 ডিসেম্বর, 03:00 PM - 04:00 PM", for a notification line. */
const scheduleText = (date: string, slot: string) =>
  `${new Date(`${date}T00:00:00.000Z`).toLocaleDateString('bn-BD-u-nu-latn', { day: 'numeric', month: 'long', timeZone: 'UTC' })}${slot ? `, ${slot}` : ''}`;

/** A digital deadline runs out at the end of its day, 11:59:59 PM Dhaka time. */
const endOfDeadlineDay = (date: string) => new Date(`${date}T23:59:59+06:00`);

/**
 * Changing an order's visit day / time (owner, 2026-12-10). Everyone on the order may ask from the chat's + menu:
 *
 * - the customer asks → the provider approves;
 * - the provider or technician asks → the customer approves;
 * - staff (admin, manager, support, HR, counselor) change it straight away, and may answer either side's request;
 * - nobody answered in three hours → the new time stands.
 *
 * The order's own schedule (OrderBookingDetail) moves only when the change is approved, so the arrival deadline
 * (timing-rules.ts, worked out from the slot) follows it with nothing else to keep in step.
 */
@Injectable()
export class OrderScheduleChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: OrderNotifierService,
  ) {}

  /** The hour windows the picker offers (served, so no app hard-codes them). */
  options() {
    return { hourSlots: HOUR_SLOTS };
  }

  /** One order's schedule changes, newest first: for its customer, provider, technician and staff. */
  async list(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    this.assertOnOrder(order, actor);
    const rows = await this.prisma.orderScheduleChange.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      // No account ids go out: isMine says whose it is, as the status history does.
      select: {
        id: true,
        requestedById: true,
        requestedByRole: true,
        requestedByName: true,
        fromDate: true,
        fromSlot: true,
        toDate: true,
        toSlot: true,
        reason: true,
        approverSide: true,
        state: true,
        autoApproveAt: true,
        isAutoApproved: true,
        decidedByName: true,
        decisionNote: true,
        decidedAt: true,
        createdAt: true,
      },
    });
    return rows.map(({ requestedById, ...row }) => ({
      ...row,
      fromDate: isoDay(row.fromDate),
      toDate: isoDay(row.toDate),
      isMine: requestedById === actor.id,
      // Whether this viewer is the one it waits for: the chat shows them হ্যাঁ / না, everyone else just the line.
      canAnswer:
        row.state === OrderStatusRequestState.PENDING &&
        this.mayAnswer(order, actor, row.approverSide as ApproverSide | null),
    }));
  }

  /**
   * Ask for a new day / time, or (staff, and a customer's order nobody has taken yet) set it at once.
   * One request waits at a time, so two people cannot move the same visit twice.
   */
  async request(orderId: string, dto: RequestScheduleChangeDto, actor: Actor) {
    const order = await this.loadOrder(orderId);
    const side = this.sideOf(order, actor);
    if (!side) throw new ForbiddenException('You are not part of this order');
    if (!CHANGEABLE_STATUSES.includes(order.orderStatus)) {
      throw new BadRequestException(
        'Only an order that is still running can have its visit time changed',
      );
    }
    if (order.arrivedAt)
      throw new BadRequestException(
        'The work has already started: the visit time cannot be changed now',
      );
    if (!order.bookingDetail)
      throw new BadRequestException('This order has no visit time to change');

    // A digital order has no visit hour: only the delivery deadline day moves, and it runs out at 11:59:59 PM.
    const isDigital = order.serviceKind === ServiceKind.DIGITAL;
    const timeSlot = isDigital ? '' : dto.timeSlot?.trim() ?? '';
    assertValidSchedule(dto.scheduledDate, timeSlot, new Date(), {
      requireSlot: !isDigital,
    });
    if (isDigital) {
      if (endOfDeadlineDay(dto.scheduledDate) <= new Date())
        throw new BadRequestException(
          'This deadline has already passed: choose a later one',
        );
    } else {
      const window = slotWindow(dayOf(dto.scheduledDate), timeSlot);
      if (!window)
        throw new BadRequestException(
          'Please choose one of the available times',
        );
      if (window.end <= new Date())
        throw new BadRequestException(
          'This time has already passed: choose a later one',
        );
    }
    const from = {
      date: isoDay(order.bookingDetail.scheduledDate),
      slot: order.bookingDetail.timeSlot,
    };
    if (from.date === dto.scheduledDate && from.slot === timeSlot) {
      throw new BadRequestException(
        isDigital
          ? 'This is already the order’s deadline'
          : 'This is already the order’s visit time',
      );
    }

    const waiting = await this.prisma.orderScheduleChange.findFirst({
      where: { orderId, state: OrderStatusRequestState.PENDING },
      select: { id: true },
    });
    if (waiting)
      throw new ConflictException(
        'A schedule change on this order is still waiting to be answered',
      );

    // Staff decide for the company, so their change is the order's new time at once; so is a customer's own change
    // while no provider has the order (nobody to approve it yet).
    const isAtOnce = side === 'STAFF' || !order.providerId;
    const approverSide: ApproverSide | null = isAtOnce
      ? null
      : side === 'CUSTOMER'
        ? 'PROVIDER'
        : 'CUSTOMER';

    const created = await this.prisma.orderScheduleChange.create({
      data: {
        orderId,
        requestedById: actor.id,
        requestedByRole: actor.role,
        requestedByName: actor.name ?? null,
        fromDate: dayOf(from.date),
        fromSlot: from.slot,
        toDate: dayOf(dto.scheduledDate),
        toSlot: timeSlot,
        reason: dto.reason?.trim() || null,
        approverSide,
        state: isAtOnce
          ? OrderStatusRequestState.APPROVED
          : OrderStatusRequestState.PENDING,
        autoApproveAt: isAtOnce
          ? null
          : new Date(
              Date.now() +
                (isDigital
                  ? DEADLINE_AUTO_APPROVE_MS
                  : SCHEDULE_AUTO_APPROVE_MS),
            ),
        ...(isAtOnce
          ? {
              decidedById: actor.id,
              decidedByName: actor.name ?? null,
              decidedAt: new Date(),
            }
          : {}),
      },
    });

    if (isAtOnce) {
      await this.applySchedule(orderId, dto.scheduledDate, timeSlot);
      void this.notifier.notifyOrder(orderId, {
        to: ['CUSTOMER', 'PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
        text: `${isDigital ? 'ডেডলাইন' : 'শিডিউল'} বদলানো হয়েছে: ${scheduleText(dto.scheduledDate, timeSlot)}`,
        body: dto.reason?.trim() ? `কারণ: ${dto.reason.trim()}` : null,
        exceptUserId: actor.id,
      });
      return created;
    }

    void this.notifier.notifyOrder(orderId, {
      to:
        approverSide === 'PROVIDER'
          ? ['PROVIDER', 'TECHNICIAN', 'COUNSELOR']
          : ['CUSTOMER', 'COUNSELOR'],
      text: `${isDigital ? 'ডেডলাইন' : 'শিডিউল'} বদলের অনুরোধ: ${scheduleText(dto.scheduledDate, timeSlot)}`,
      body: `${dto.reason?.trim() ? `কারণ: ${dto.reason.trim()}। ` : ''}${isDigital ? '৩ দিনের' : '৩ ঘণ্টার'} মধ্যে উত্তর না দিলে নতুন ${isDigital ? 'ডেডলাইনটিই' : 'সময়টিই'} চালু হয়ে যাবে।`,
      exceptUserId: actor.id,
    });
    return created;
  }

  /** Approve or turn down a waiting change: the other side, or any staff. */
  async respond(
    changeId: string,
    approve: boolean,
    note: string | undefined,
    actor: Actor,
  ) {
    const change = await this.prisma.orderScheduleChange.findUnique({
      where: { id: changeId },
    });
    if (!change) throw new NotFoundException('Schedule change not found');
    const order = await this.loadOrder(change.orderId);
    if (
      !this.mayAnswer(order, actor, change.approverSide as ApproverSide | null)
    ) {
      throw new ForbiddenException(
        'Only the other side of this order (or staff) can answer this change',
      );
    }
    return this.decide(change.id, approve, {
      decidedById: actor.id,
      decidedByName: actor.name ?? null,
      note: note?.trim() || null,
      actorId: actor.id,
    });
  }

  /**
   * The clock: changes nobody answered in three hours are approved as asked. One that cannot be applied any more
   * (the order finished, the provider arrived) is turned down instead, so nothing waits forever.
   */
  async autoApproveDue(now = new Date()): Promise<number> {
    const due = await this.prisma.orderScheduleChange.findMany({
      where: {
        state: OrderStatusRequestState.PENDING,
        autoApproveAt: { lte: now },
      },
      select: { id: true },
      take: 50,
    });
    let approved = 0;
    for (const { id } of due) {
      const done = await this.decide(id, true, { isAuto: true });
      if (done) approved += 1;
    }
    return approved;
  }

  /**
   * Writes the answer and, when approved, moves the order's visit time. Claimed first (PENDING → answered), so a
   * double tap, two people and the clock together answer it once.
   */
  private async decide(
    changeId: string,
    approve: boolean,
    by: {
      decidedById?: string | null;
      decidedByName?: string | null;
      note?: string | null;
      isAuto?: boolean;
      actorId?: string | null;
    },
  ) {
    const change = await this.prisma.orderScheduleChange.findUnique({
      where: { id: changeId },
    });
    if (!change) return null;
    const order = await this.loadOrder(change.orderId);
    // Approving a change on an order that has moved on would rewrite a finished visit: turn it down instead.
    const canApply =
      CHANGEABLE_STATUSES.includes(order.orderStatus) && !order.arrivedAt;
    const isApproved = approve && canApply;

    const claimed = await this.prisma.orderScheduleChange.updateMany({
      where: { id: changeId, state: OrderStatusRequestState.PENDING },
      data: {
        state: isApproved
          ? OrderStatusRequestState.APPROVED
          : OrderStatusRequestState.REJECTED,
        isAutoApproved: Boolean(by.isAuto) && isApproved,
        decidedById: by.decidedById ?? null,
        decidedByName: by.decidedByName ?? (by.isAuto ? 'নিজে থেকেই' : null),
        decisionNote:
          by.note ??
          (approve && !canApply ? 'অর্ডারটি আর এই সময়ে বদলানো যায় না' : null),
        decidedAt: new Date(),
      },
    });
    if (claimed.count === 0) {
      if (by.isAuto) return null;
      throw new ConflictException('This schedule change was already answered');
    }

    const newDate = isoDay(change.toDate);
    if (isApproved)
      await this.applySchedule(change.orderId, newDate, change.toSlot);
    void this.notifier.notifyOrder(change.orderId, {
      to: ['CUSTOMER', 'PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
      text: isApproved
        ? `নতুন শিডিউল ঠিক হয়েছে: ${scheduleText(newDate, change.toSlot)}`
        : 'শিডিউল বদলের অনুরোধ গ্রহণ করা হয়নি',
      body: isApproved
        ? by.isAuto
          ? `কেউ উত্তর না দেওয়ায় ${order.serviceKind === ServiceKind.DIGITAL ? '৩ দিন' : '৩ ঘণ্টা'} পরে নিজে থেকেই চালু হয়েছে।`
          : null
        : by.note || 'আগের সময়টিই থাকছে।',
      exceptUserId: by.actorId ?? null,
    });
    return this.prisma.orderScheduleChange.findUnique({
      where: { id: changeId },
    });
  }

  /** The order's visit day and time. Nothing else moves: the deadlines are worked out from the slot. */
  private applySchedule(orderId: string, date: string, timeSlot: string) {
    return this.prisma.orderBookingDetail.updateMany({
      where: { orderId },
      data: { scheduledDate: dayOf(date), timeSlot },
    });
  }

  private async loadOrder(orderId: string): Promise<LoadedOrder> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: ORDER_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  /** Which side of the order this person is on, or null when they are not part of it. */
  private sideOf(
    order: LoadedOrder,
    actor: Actor,
  ): 'CUSTOMER' | 'PROVIDER' | 'STAFF' | null {
    if (isOrderStaff(actor.role)) return 'STAFF';
    if (order.customer?.userId === actor.id) return 'CUSTOMER';
    if (
      order.provider?.userId === actor.id ||
      order.technician?.userId === actor.id
    )
      return 'PROVIDER';
    return null;
  }

  private assertOnOrder(order: LoadedOrder, actor: Actor) {
    if (!this.sideOf(order, actor))
      throw new ForbiddenException('You are not part of this order');
  }

  /** The side whose approval it waits for, or any staff. */
  private mayAnswer(
    order: LoadedOrder,
    actor: Actor,
    approverSide: ApproverSide | null,
  ) {
    const side = this.sideOf(order, actor);
    if (!side) return false;
    if (side === 'STAFF') return true;
    return approverSide !== null && side === approverSide;
  }
}
