import {
  DAY_MS,
  DHAKA_OFFSET_MS,
  dhakaDay,
  dhakaDayStart,
  dhakaMonth,
  dhakaMonthRange,
  HOUR_MS,
  MINUTE_MS,
} from './time';

describe('time', () => {
  it('keeps the unit constants exact', () => {
    expect(MINUTE_MS).toBe(60_000);
    expect(HOUR_MS).toBe(3_600_000);
    expect(DAY_MS).toBe(86_400_000);
    expect(DHAKA_OFFSET_MS).toBe(6 * 60 * 60 * 1000);
  });

  /* The whole reason the offset exists: late UTC evening is already tomorrow in Dhaka. */
  it('reads the Dhaka day, not the UTC day', () => {
    expect(dhakaDay(new Date('2026-12-13T20:00:00.000Z'))).toBe('2026-12-14');
    expect(dhakaDay(new Date('2026-12-13T17:59:00.000Z'))).toBe('2026-12-13');
    expect(dhakaDay(new Date('2026-12-13T18:00:00.000Z'))).toBe('2026-12-14');
  });

  it('reads the Dhaka month across a month boundary', () => {
    expect(dhakaMonth(new Date('2026-11-30T18:30:00.000Z'))).toBe('2026-12');
    expect(dhakaMonth(new Date('2026-11-30T17:30:00.000Z'))).toBe('2026-11');
  });

  it('starts a Dhaka day six hours before UTC midnight', () => {
    expect(dhakaDayStart('2026-12-13').toISOString()).toBe(
      '2026-12-12T18:00:00.000Z',
    );
    expect(dhakaDay(dhakaDayStart('2026-12-13'))).toBe('2026-12-13');
  });

  it('covers exactly one Dhaka month', () => {
    const { gte, lt } = dhakaMonthRange('2026-12');
    expect(gte.toISOString()).toBe('2026-11-30T18:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-12-31T18:00:00.000Z');
    expect(dhakaMonth(gte)).toBe('2026-12');
    expect(dhakaMonth(new Date(lt.getTime() - 1))).toBe('2026-12');
    expect(dhakaMonth(lt)).toBe('2027-01');
  });

  it('handles a year boundary', () => {
    const { gte, lt } = dhakaMonthRange('2027-01');
    expect(gte.toISOString()).toBe('2026-12-31T18:00:00.000Z');
    expect(lt.toISOString()).toBe('2027-01-31T18:00:00.000Z');
  });
});
