import { BadRequestException } from '@nestjs/common';
import { dhakaDay } from '../../common/time';

/**
 * Visit windows a customer can pick: two hours each, 8 AM to 8 PM (owner, 2026-12-10). Served by the form endpoint
 * so the app hard-codes none.
 */
export const TIME_SLOTS = [
  '08:00 AM - 10:00 AM',
  '10:00 AM - 12:00 PM',
  '12:00 PM - 02:00 PM',
  '02:00 PM - 04:00 PM',
  '04:00 PM - 06:00 PM',
  '06:00 PM - 08:00 PM',
] as const;

/**
 * The windows served before the day became 8 AM - 8 PM. Still accepted, never offered: an app or a browser tab
 * that has not refreshed yet keeps placing orders, and an old order's slot can still be sent back unchanged.
 */
export const LEGACY_TIME_SLOTS = [
  '09:00 AM - 11:00 AM',
  '11:00 AM - 01:00 PM',
  '01:00 PM - 03:00 PM',
  '03:00 PM - 05:00 PM',
  '05:00 PM - 07:00 PM',
] as const;

/**
 * Changing an order's schedule is clock-wise (owner, 2026-12-10): one hour at a time, 8 AM to 8 PM, instead of the
 * two-hour windows the order was booked with.
 */
export const HOUR_SLOTS = Array.from({ length: 12 }, (_, index) => {
  const hour = 8 + index;
  const clock = (value: number) =>
    `${String(value > 12 ? value - 12 : value).padStart(2, '0')}:00 ${value >= 12 ? 'PM' : 'AM'}`;
  return `${clock(hour)} - ${clock(hour + 1)}`;
});

/** Every slot the backend accepts: what is offered now, the hour windows, and the old two-hour windows. */
export const ACCEPTED_SLOTS: readonly string[] = [
  ...TIME_SLOTS,
  ...HOUR_SLOTS,
  ...LEGACY_TIME_SLOTS,
];

const MAX_DAYS_AHEAD = 30;
/**
 * A digital order has a delivery deadline, not a visit, and that can be months away (owner, 2026-12-12: 50, 60,
 * 70 days). Only the deadline path (requireSlot: false) uses it; a Home & Field booking still opens 30 days ahead.
 */
const MAX_DEADLINE_DAYS_AHEAD = 365;

/**
 * Today's calendar date in Dhaka (UTC+6), as YYYY-MM-DD, whatever the server's timezone.
 * Re-exported under its original name because `order-placement.service` imports it from here.
 */
export const dhakaToday = dhakaDay;

/**
 * A booking's day, and for a Home & Field order its visit window too.
 *
 * `requireSlot: false` is only for a digital order (docs/digital-service.md): nobody visits, so the customer picks
 * a delivery deadline, one date and no window. Everything else, including every HOME path, keeps the slot check.
 */
export function assertValidSchedule(
  date: string,
  timeSlot: string,
  now = new Date(),
  { requireSlot = true }: { requireSlot?: boolean } = {},
) {
  if (requireSlot && !ACCEPTED_SLOTS.includes(timeSlot)) {
    throw new BadRequestException(
      'Please choose one of the available time slots',
    );
  }
  const today = dhakaToday(now);
  const daysAhead = requireSlot ? MAX_DAYS_AHEAD : MAX_DEADLINE_DAYS_AHEAD;
  const limit = dhakaToday(new Date(now.getTime() + daysAhead * 86_400_000));
  // ISO dates compare correctly as plain strings.
  if (date < today)
    throw new BadRequestException('Booking date cannot be in the past');
  if (date > limit) {
    throw new BadRequestException(`Bookings open only ${daysAhead} days ahead`);
  }
}
