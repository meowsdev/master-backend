import { OrderStatus, PriceUnit } from '@prisma/client';

/*
 * On-time service. An order has two deadlines, worked out (not stored) so nothing else has to keep them in step:
 *
 *   arrive by  = end of the booked time slot (or, if it was taken late, ARRIVAL_GRACE_MIN after being taken)
 *                + arrivalShiftMin (accepted extensions, time on hold before arriving)
 *   finish by  = arrivedAt + workMinutes + workShiftMin (accepted extensions, time on hold while working)
 *
 * "Arrived, work started" is pressed by the provider / technician (arrivedAt); the customer may object, and an
 * admin decides. Late = past a deadline. While on hold the clock stops (lateness is measured up to heldAt), and on
 * resume the hold's length is added to the shift, so a hold never makes anyone late.
 * Orders from before this existed have isTimed = false and never show late.
 */

/** The work time when no order line has one (the admin sets one per service, in hours). */
export const DEFAULT_WORK_MIN = 120;
/** A work time is never more than 3 days. */
export const MAX_WORK_MIN = 3 * 24 * 60;
/** Taken after (or close to) the end of its slot: this long after being taken to arrive. */
export const ARRIVAL_GRACE_MIN = 90;
/** "Arrived" can be pressed from this long before the slot starts (coming early by agreement), not days before. */
export const EARLY_ARRIVAL_MIN = 12 * 60;
/** Late this long without arriving: shown to admins as "reassign needed". */
export const REASSIGN_AFTER_LATE_MIN = 120;
/** The customer may say "did not come" up to this long after the provider pressed arrived. */
export const ARRIVAL_DISPUTE_WINDOW_MIN = 24 * 60;

/** Time extensions. */
export const MIN_EXTENSION_MIN = 15;
export const MAX_EXTENSION_MIN = 8 * 60;
export const MAX_EXTENSIONS_PER_KIND = 2;
/** Unanswered by the customer this long: accepted on its own. */
export const EXTENSION_AUTO_ACCEPT_MIN = 30;

const MINUTE = 60_000;
const DHAKA_OFFSET_MIN = 6 * 60;

const RUNNING: OrderStatus[] = [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS];
export const isRunningStatus = (status: OrderStatus) =>
  RUNNING.includes(status);

const minutesBetween = (from: Date, to: Date) =>
  Math.round((to.getTime() - from.getTime()) / MINUTE);
const addMinutes = (date: Date, minutes: number) =>
  new Date(date.getTime() + minutes * MINUTE);

/** "01:00 PM" → minutes after midnight (780); null when it does not read as a time. */
function clockMinutes(text: string): number | null {
  const match = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)\s*$/i.exec(text);
  if (!match) return null;
  const hour = Number(match[1]) % 12;
  const minute = Number(match[2]);
  return (match[3].toUpperCase() === 'PM' ? hour + 12 : hour) * 60 + minute;
}

/**
 * The booked visit window as real moments. scheduledDate is the Dhaka calendar date (stored as UTC midnight);
 * timeSlot is like "11:00 AM - 01:00 PM". Null when the slot cannot be read.
 */
export function slotWindow(
  scheduledDate: Date,
  timeSlot: string,
): { start: Date; end: Date } | null {
  const [startText, endText] = timeSlot.split('-');
  if (!startText || !endText) return null;
  const startMin = clockMinutes(startText);
  const endMin = clockMinutes(endText);
  if (startMin === null || endMin === null) return null;
  const day = scheduledDate.toISOString().slice(0, 10);
  const midnightDhaka =
    new Date(`${day}T00:00:00.000Z`).getTime() - DHAKA_OFFSET_MIN * MINUTE;
  return {
    start: new Date(midnightDhaka + startMin * MINUTE),
    end: new Date(midnightDhaka + endMin * MINUTE),
  };
}

export interface TimedLine {
  durationSnapshot: number | null;
  quantity: number;
  priceUnitSnapshot: PriceUnit;
}

/**
 * How long the job should take: each line's time (counted per unit for "per unit" lines: 2 ACs take twice as long;
 * a per-sq-ft line counts once), or the default when no line has a time.
 */
export function plannedWorkMinutes(lines: TimedLine[]): number {
  const total = lines.reduce((sum, line) => {
    if (!line.durationSnapshot || line.durationSnapshot <= 0) return sum;
    const times =
      line.priceUnitSnapshot === PriceUnit.PER_UNIT
        ? Math.max(1, line.quantity)
        : 1;
    return sum + line.durationSnapshot * times;
  }, 0);
  return Math.min(MAX_WORK_MIN, total > 0 ? total : DEFAULT_WORK_MIN);
}

export interface TimingSource {
  isTimed: boolean;
  orderStatus: OrderStatus;
  acceptedAt: Date | null;
  completedAt: Date | null;
  isOnHold: boolean;
  heldAt: Date | null;
  arrivedAt: Date | null;
  workMinutes: number | null;
  arrivalShiftMin: number;
  workShiftMin: number;
  arrivalDisputedAt: Date | null;
  arrivalDisputeConfirmed: boolean | null;
  bookingDetail: { scheduledDate: Date; timeSlot: string } | null;
  items?: TimedLine[];
}

export type TimingPhase =
  'UPCOMING' | 'ARRIVAL_LATE' | 'WORKING' | 'WORK_LATE' | 'DONE';

export interface OrderTiming {
  slotStart: string;
  slotEnd: string;
  arriveBy: string;
  arrivedAt: string | null;
  finishBy: string | null;
  /** The work time: fixed at arrival, or what it would be now. */
  workMinutes: number;
  /** Minutes late to arrive / to finish: final once arrived / completed, still growing while running. */
  arrivalLateMin: number;
  workLateMin: number;
  isLate: boolean;
  phase: TimingPhase;
  /** Late to arrive by REASSIGN_AFTER_LATE_MIN or more and still not there: an admin should give it to someone else. */
  needsReassign: boolean;
  /** "Arrived" may be pressed now (running, not on hold, not yet arrived, slot close enough). */
  canMarkArrived: boolean;
  arrivalDisputedAt: string | null;
  arrivalDisputeConfirmed: boolean | null;
}

/** The arrival deadline before extensions: the slot's end, or ARRIVAL_GRACE_MIN after a late take. */
function baseArriveBy(slotEnd: Date, acceptedAt: Date | null) {
  if (!acceptedAt) return slotEnd;
  const afterTaking = addMinutes(acceptedAt, ARRIVAL_GRACE_MIN);
  return afterTaking > slotEnd ? afterTaking : slotEnd;
}

/** The order's deadlines and how late it is. Null for untimed orders, orders not taken yet, and unreadable slots. */
export function orderTiming(
  order: TimingSource,
  now = new Date(),
): OrderTiming | null {
  if (!order.isTimed || !order.bookingDetail || !order.acceptedAt) return null;
  const slot = slotWindow(
    order.bookingDetail.scheduledDate,
    order.bookingDetail.timeSlot,
  );
  if (!slot) return null;

  const isRunning = isRunningStatus(order.orderStatus);
  // The clock stops while on hold, and when the order is no longer running (cancelled: nothing more counts).
  const clock = order.isOnHold && order.heldAt ? order.heldAt : now;
  const arriveBy = addMinutes(
    baseArriveBy(slot.end, order.acceptedAt),
    order.arrivalShiftMin,
  );
  const workMinutes =
    order.workMinutes ?? plannedWorkMinutes(order.items ?? []);
  const finishBy = order.arrivedAt
    ? addMinutes(order.arrivedAt, workMinutes + order.workShiftMin)
    : null;

  const arrivalLateMin = order.arrivedAt
    ? Math.max(0, minutesBetween(arriveBy, order.arrivedAt))
    : isRunning
      ? Math.max(0, minutesBetween(arriveBy, clock))
      : 0;
  const workEnd = order.completedAt ?? (isRunning ? clock : null);
  const workLateMin =
    finishBy && workEnd ? Math.max(0, minutesBetween(finishBy, workEnd)) : 0;

  const phase: TimingPhase =
    order.orderStatus === OrderStatus.COMPLETED ||
    order.orderStatus === OrderStatus.CANCELLED ||
    order.completedAt
      ? 'DONE'
      : !order.arrivedAt
        ? arrivalLateMin > 0
          ? 'ARRIVAL_LATE'
          : 'UPCOMING'
        : workLateMin > 0
          ? 'WORK_LATE'
          : 'WORKING';

  return {
    slotStart: slot.start.toISOString(),
    slotEnd: slot.end.toISOString(),
    arriveBy: arriveBy.toISOString(),
    arrivedAt: order.arrivedAt?.toISOString() ?? null,
    finishBy: finishBy?.toISOString() ?? null,
    workMinutes,
    arrivalLateMin,
    workLateMin,
    isLate: phase === 'ARRIVAL_LATE' || phase === 'WORK_LATE',
    phase,
    needsReassign:
      phase === 'ARRIVAL_LATE' &&
      !order.isOnHold &&
      arrivalLateMin >= REASSIGN_AFTER_LATE_MIN,
    canMarkArrived:
      isRunning &&
      !order.isOnHold &&
      !order.arrivedAt &&
      now >= addMinutes(slot.start, -EARLY_ARRIVAL_MIN),
    arrivalDisputedAt: order.arrivalDisputedAt?.toISOString() ?? null,
    arrivalDisputeConfirmed: order.arrivalDisputeConfirmed,
  };
}

/**
 * When a hold is lifted: the hold's length is added to the deadline it was holding back, so a hold never makes
 * anyone late. Before arriving it moves the arrival deadline (only the part after the slot started: a hold days
 * before the visit changes nothing); while working it moves the work deadline. Empty when nothing moves.
 */
export function shiftOnResume(
  order: Pick<
    TimingSource,
    'isTimed' | 'heldAt' | 'arrivedAt' | 'completedAt' | 'bookingDetail'
  >,
  now = new Date(),
): {
  arrivalShiftMin?: { increment: number };
  workShiftMin?: { increment: number };
} {
  if (
    !order.isTimed ||
    !order.heldAt ||
    order.completedAt ||
    !order.bookingDetail
  )
    return {};
  if (order.arrivedAt) {
    const from =
      order.heldAt > order.arrivedAt ? order.heldAt : order.arrivedAt;
    const minutes = minutesBetween(from, now);
    return minutes > 0 ? { workShiftMin: { increment: minutes } } : {};
  }
  const slot = slotWindow(
    order.bookingDetail.scheduledDate,
    order.bookingDetail.timeSlot,
  );
  if (!slot) return {};
  const from = order.heldAt > slot.start ? order.heldAt : slot.start;
  const minutes = minutesBetween(from, now);
  return minutes > 0 ? { arrivalShiftMin: { increment: minutes } } : {};
}

/** The order fields shiftOnResume and orderTiming read, for Prisma selects. */
export const TIMING_SELECT = {
  isTimed: true,
  orderStatus: true,
  acceptedAt: true,
  completedAt: true,
  isOnHold: true,
  heldAt: true,
  arrivedAt: true,
  workMinutes: true,
  arrivalShiftMin: true,
  workShiftMin: true,
  arrivalDisputedAt: true,
  arrivalDisputeConfirmed: true,
  bookingDetail: { select: { scheduledDate: true, timeSlot: true } },
  items: {
    select: { durationSnapshot: true, quantity: true, priceUnitSnapshot: true },
  },
} as const;

/* ---------- Punctuality (dispatch ranking factor and the admin's provider card) ---------- */

export interface PunctualityOrder extends TimingSource {
  timeExtensions?: Array<{ status: string }>;
}

/** An order reassigned away from the provider (OrderReassignment, DONE): how late they were when it left them. */
export interface RemovedOrder {
  arrivalLateMin: number;
  noShowConfirmed: boolean;
}

export interface PunctualityStats {
  /** Timed orders that count (taken in the window and either finished, cancelled after a deadline, or running late). */
  orders: number;
  onTimeArrivals: number;
  arrivalsCounted: number;
  onTimeFinishes: number;
  finishesCounted: number;
  /** Customer said "did not come" and an admin confirmed it. */
  confirmedNoShows: number;
  /** Held orders whose follow-up with the customer the provider let pass (OrderFollowUpMiss). */
  followUpMisses: number;
  avgLateMin: number;
  extensions: number;
  /** 0-100, or null with nothing counted yet. */
  score: number | null;
}

/** Each confirmed no-show takes this much off the score. */
const NO_SHOW_PENALTY = 15;
/** Each missed follow-up of a held order takes this much off (owner, 2026-12-08: ranking only, no fine). */
const FOLLOW_UP_MISS_PENALTY = 5;
/** Each extension beyond one per order takes a little off: asking for time again and again is a bad sign too. */
const EXTRA_EXTENSION_PENALTY = 2;

/**
 * Punctuality over the given orders: the share that arrived on time and the share finished on time (half each),
 * minus confirmed no-shows and repeated extensions. Only finished facts count: an arrival once it happened (or a
 * running order already late to arrive), a finish once completed.
 */
export function punctualityStats(
  orders: PunctualityOrder[],
  now = new Date(),
  removed: RemovedOrder[] = [],
  followUpMisses = 0,
): PunctualityStats {
  let onTimeArrivals = 0;
  let arrivalsCounted = 0;
  let onTimeFinishes = 0;
  let finishesCounted = 0;
  let confirmedNoShows = 0;
  let lateMinutes = 0;
  let lateCount = 0;
  let extensions = 0;
  let extraExtensions = 0;
  let counted = 0;

  // Orders an admin took away from this provider before they arrived (the order is someone else's now, so it is not
  // in `orders`). Late at that moment: a late arrival; a confirmed no-show as well. Not late: nothing counts.
  for (const order of removed) {
    if (order.noShowConfirmed) confirmedNoShows += 1;
    else if (order.arrivalLateMin <= 0) continue;
    arrivalsCounted += 1;
    counted += 1;
    if (order.arrivalLateMin > 0) {
      lateMinutes += order.arrivalLateMin;
      lateCount += 1;
    }
  }

  for (const order of orders) {
    const timing = orderTiming(order, now);
    if (!timing) continue;
    const usedExtensions = (order.timeExtensions ?? []).filter(
      (extension) =>
        extension.status === 'ACCEPTED' || extension.status === 'AUTO_ACCEPTED',
    ).length;
    extensions += usedExtensions;
    extraExtensions += Math.max(0, usedExtensions - 1);

    let didCount = false;
    if (order.arrivalDisputeConfirmed) {
      confirmedNoShows += 1;
      arrivalsCounted += 1;
      didCount = true;
    } else if (order.arrivedAt || timing.phase === 'ARRIVAL_LATE') {
      arrivalsCounted += 1;
      didCount = true;
      if (timing.arrivalLateMin === 0) onTimeArrivals += 1;
      else {
        lateMinutes += timing.arrivalLateMin;
        lateCount += 1;
      }
    }
    if (order.completedAt && timing.finishBy) {
      finishesCounted += 1;
      didCount = true;
      if (timing.workLateMin === 0) onTimeFinishes += 1;
      else {
        lateMinutes += timing.workLateMin;
        lateCount += 1;
      }
    }
    if (didCount) counted += 1;
  }

  const rates = [
    arrivalsCounted > 0 ? onTimeArrivals / arrivalsCounted : null,
    finishesCounted > 0 ? onTimeFinishes / finishesCounted : null,
  ].filter((rate): rate is number => rate !== null);
  // With no timed arrival / finish yet, a missed follow-up still counts: from full marks.
  const base =
    rates.length > 0
      ? (100 * rates.reduce((sum, rate) => sum + rate, 0)) / rates.length
      : followUpMisses > 0
        ? 100
        : null;
  const score =
    base === null
      ? null
      : Math.max(
          0,
          Math.round(
            base -
              confirmedNoShows * NO_SHOW_PENALTY -
              extraExtensions * EXTRA_EXTENSION_PENALTY -
              followUpMisses * FOLLOW_UP_MISS_PENALTY,
          ),
        );

  return {
    orders: counted,
    onTimeArrivals,
    arrivalsCounted,
    onTimeFinishes,
    finishesCounted,
    confirmedNoShows,
    followUpMisses,
    avgLateMin: lateCount > 0 ? Math.round(lateMinutes / lateCount) : 0,
    extensions,
    score,
  };
}

/** Admin watch rule: in the last 30 days, more than this many late orders, or a score under this. */
export const WATCH_LATE_ORDERS = 3;
export const WATCH_SCORE_BELOW = 80;
