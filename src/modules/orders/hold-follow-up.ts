import { BadRequestException } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { assertValidSchedule } from '../order-placement/order-schedule';
import { slotWindow } from '../order-timing/timing-rules';
import { logFollowUpMiss } from './activity-log';

/*
 * A running order's hold carries a follow-up with the client (owner, 2026-12-08): the day and slot the partner (or
 * staff) will talk to them. It is due within its slot (2 hours from the slot's start). A partner's follow-up that
 * passes with the order still held and the time not moved is a miss: it is recorded once (OrderFollowUpMiss), counts
 * against their punctuality in the dispatch ranking, and from then on the follow-up is the counselor's to handle.
 */

/** How long after its start a follow-up is still on time: one visit slot. */
export const FOLLOW_UP_WINDOW_MS = 2 * 60 * 60 * 1000;

export const followUpDeadline = (followUpAt: Date) =>
  new Date(followUpAt.getTime() + FOLLOW_UP_WINDOW_MS);

/** The follow-up's start from a day and slot, which must still be ahead (its slot not over yet). */
export function followUpStartOf(
  followUp: { date: string; slot: string },
  now = new Date(),
): Date {
  assertValidSchedule(followUp.date, followUp.slot, now);
  const window = slotWindow(
    new Date(`${followUp.date}T00:00:00.000Z`),
    followUp.slot,
  );
  if (!window)
    throw new BadRequestException(
      'Please choose one of the available time slots',
    );
  if (window.end <= now)
    throw new BadRequestException(
      'This time has already passed: choose a later follow-up time',
    );
  return window.start;
}

export const RUNNING_STATUSES = [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS];

/**
 * Records the order's follow-up as missed when it was the partner's and its time is over (once per follow-up time).
 * Called before the follow-up is moved or the order resumed, so a late action still counts as missed.
 */
export async function recordMissIfDue(
  client: Parameters<typeof logFollowUpMiss>[0],
  order: {
    id: string;
    partnerId: string | null;
    isOnHold?: boolean | null;
    followUpAt?: Date | null;
    followUpByWorker?: boolean | null;
    orderStatus: OrderStatus;
  },
  now = new Date(),
): Promise<boolean> {
  if (
    !order.isOnHold ||
    !order.followUpAt ||
    !order.followUpByWorker ||
    !order.partnerId
  )
    return false;
  if (
    !RUNNING_STATUSES.includes(
      order.orderStatus as (typeof RUNNING_STATUSES)[number],
    )
  )
    return false;
  if (followUpDeadline(order.followUpAt) > now) return false;
  await logFollowUpMiss(client, {
    orderId: order.id,
    partnerId: order.partnerId,
    at: order.followUpAt,
  });
  return true;
}
