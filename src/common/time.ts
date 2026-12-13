/**
 * Clock and calendar constants, and the Dhaka-day arithmetic the whole backend shares.
 *
 * The offset was written out three times in three different units — `DHAKA_OFFSET_MS = 6*60*60*1000`
 * in the counselor report, the same again in order scheduling, and `DHAKA_OFFSET_MIN = 6*60` in the
 * timing rules — and `DAY_MS` four more times. Spread like that, "today" in a report and "today" in a
 * booking could drift apart, and nobody would see it until the numbers disagreed.
 *
 * Business durations (how long a quotation lives, when a schedule change auto-approves) deliberately
 * stay in their own modules: those are decisions, not units.
 */

export const SECOND_MS = 1_000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Bangladesh Standard Time is UTC+6 all year: no daylight saving, so a fixed offset is correct. */
export const DHAKA_OFFSET_MINUTES = 6 * 60;
export const DHAKA_OFFSET_MS = DHAKA_OFFSET_MINUTES * MINUTE_MS;

/** A moment shifted so that reading its UTC fields gives Dhaka wall-clock fields. */
const asDhakaClock = (at: Date) => new Date(at.getTime() + DHAKA_OFFSET_MS);

/** The calendar date in Dhaka, as `YYYY-MM-DD`, whatever the server's own timezone is. */
export const dhakaDay = (at: Date = new Date()): string =>
  asDhakaClock(at).toISOString().slice(0, 10);

/** The calendar month in Dhaka, as `YYYY-MM`. */
export const dhakaMonth = (at: Date = new Date()): string =>
  asDhakaClock(at).toISOString().slice(0, 7);

/** The instant a Dhaka calendar day begins, in UTC. `day` is `YYYY-MM-DD`. */
export const dhakaDayStart = (day: string): Date =>
  new Date(new Date(`${day}T00:00:00.000Z`).getTime() - DHAKA_OFFSET_MS);

/** The half-open range `[gte, lt)` covering one Dhaka calendar month. `month` is `YYYY-MM`. */
export function dhakaMonthRange(month: string): { gte: Date; lt: Date } {
  const [year, monthNumber] = month.split('-').map(Number);
  return {
    gte: new Date(Date.UTC(year, monthNumber - 1, 1) - DHAKA_OFFSET_MS),
    lt: new Date(Date.UTC(year, monthNumber, 1) - DHAKA_OFFSET_MS),
  };
}
