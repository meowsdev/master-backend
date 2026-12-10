import { OrderStatus, PriceUnit } from '@prisma/client';
import {
  ARRIVAL_GRACE_MIN,
  DEFAULT_WORK_MIN,
  orderTiming,
  plannedWorkMinutes,
  punctualityStats,
  REASSIGN_AFTER_LATE_MIN,
  shiftOnResume,
  slotWindow,
  TimingSource,
} from './timing-rules';

// 3 June, slot 11 AM - 1 PM Dhaka = 05:00 - 07:00 UTC.
const scheduledDate = new Date('2026-06-03T00:00:00.000Z');
const timeSlot = '11:00 AM - 01:00 PM';
const at = (utc: string) => new Date(`2026-06-03T${utc}:00.000Z`);

const order = (over: Partial<TimingSource> = {}): TimingSource => ({
  isTimed: true,
  orderStatus: OrderStatus.IN_PROGRESS,
  // Taken two days before.
  acceptedAt: new Date('2026-06-01T06:00:00.000Z'),
  completedAt: null,
  isOnHold: false,
  heldAt: null,
  arrivedAt: null,
  workMinutes: null,
  arrivalShiftMin: 0,
  workShiftMin: 0,
  arrivalDisputedAt: null,
  arrivalDisputeConfirmed: null,
  bookingDetail: { scheduledDate, timeSlot },
  items: [
    { durationSnapshot: 180, quantity: 1, priceUnitSnapshot: PriceUnit.FIXED },
  ],
  ...over,
});

describe('slotWindow', () => {
  it('reads the slot in Dhaka time', () => {
    expect(slotWindow(scheduledDate, timeSlot)).toEqual({
      start: at('05:00'),
      end: at('07:00'),
    });
    expect(slotWindow(scheduledDate, '09:00 AM - 11:00 AM')!.start).toEqual(
      at('03:00'),
    );
    // 7 PM Dhaka = 1 PM UTC.
    expect(
      slotWindow(new Date('2026-06-03T00:00:00.000Z'), '05:00 PM - 07:00 PM')!
        .end,
    ).toEqual(at('13:00'));
  });

  it('gives null for a slot it cannot read', () => {
    expect(slotWindow(scheduledDate, 'morning')).toBeNull();
  });
});

describe('plannedWorkMinutes', () => {
  it('adds the lines, per unit lines once per unit', () => {
    expect(
      plannedWorkMinutes([
        {
          durationSnapshot: 60,
          quantity: 2,
          priceUnitSnapshot: PriceUnit.PER_UNIT,
        },
        {
          durationSnapshot: 30,
          quantity: 500,
          priceUnitSnapshot: PriceUnit.PER_SQFT,
        },
      ]),
    ).toBe(150);
  });

  it('uses the default when no line has a time', () => {
    expect(
      plannedWorkMinutes([
        {
          durationSnapshot: null,
          quantity: 1,
          priceUnitSnapshot: PriceUnit.FIXED,
        },
      ]),
    ).toBe(DEFAULT_WORK_MIN);
  });
});

describe('orderTiming', () => {
  it('is on time before the slot ends', () => {
    const timing = orderTiming(order(), at('06:30'))!;
    expect(timing.arriveBy).toBe(at('07:00').toISOString());
    expect(timing.phase).toBe('UPCOMING');
    expect(timing.isLate).toBe(false);
    expect(timing.canMarkArrived).toBe(true);
  });

  it('is late to arrive once the slot is over, and asks for a reassign after a while', () => {
    const timing = orderTiming(order(), at('08:00'))!;
    expect(timing.phase).toBe('ARRIVAL_LATE');
    expect(timing.arrivalLateMin).toBe(60);
    expect(timing.needsReassign).toBe(false);
    expect(
      orderTiming(
        order(),
        new Date(at('07:00').getTime() + REASSIGN_AFTER_LATE_MIN * 60_000),
      )!.needsReassign,
    ).toBe(true);
  });

  it('gives a late take time to get there', () => {
    const taken = at('06:50');
    const timing = orderTiming(order({ acceptedAt: taken }), at('07:30'))!;
    expect(timing.arriveBy).toBe(
      new Date(taken.getTime() + ARRIVAL_GRACE_MIN * 60_000).toISOString(),
    );
    expect(timing.isLate).toBe(false);
  });

  it('counts the work time from the arrival, and an extension moves the deadline', () => {
    const arrived = order({ arrivedAt: at('06:00'), workMinutes: 180 });
    expect(orderTiming(arrived, at('08:30'))!.finishBy).toBe(
      at('09:00').toISOString(),
    );
    expect(orderTiming(arrived, at('09:30'))!.workLateMin).toBe(30);
    expect(
      orderTiming({ ...arrived, workShiftMin: 120 }, at('09:30'))!.phase,
    ).toBe('WORKING');
  });

  it('stops the clock while on hold', () => {
    const held = order({ isOnHold: true, heldAt: at('06:30') });
    expect(orderTiming(held, at('12:00'))!.isLate).toBe(false);
    expect(orderTiming(held, at('12:00'))!.canMarkArrived).toBe(false);
  });

  it('keeps the final lateness once done', () => {
    const done = order({
      orderStatus: OrderStatus.COMPLETED,
      arrivedAt: at('07:30'),
      workMinutes: 60,
      completedAt: at('09:00'),
    });
    const timing = orderTiming(done, at('20:00'))!;
    expect(timing.phase).toBe('DONE');
    expect(timing.arrivalLateMin).toBe(30);
    expect(timing.workLateMin).toBe(30);
    expect(timing.isLate).toBe(false);
  });

  it('is null for orders from before timing, and orders not taken yet', () => {
    expect(orderTiming(order({ isTimed: false }), at('10:00'))).toBeNull();
    expect(
      orderTiming(
        order({ acceptedAt: null, orderStatus: OrderStatus.PENDING }),
        at('10:00'),
      ),
    ).toBeNull();
  });

  it('does not let "arrived" be pressed days early', () => {
    expect(
      orderTiming(order(), new Date('2026-06-01T08:00:00.000Z'))!
        .canMarkArrived,
    ).toBe(false);
  });
});

describe('shiftOnResume', () => {
  it('moves the arrival deadline by the hold, counted from the slot start', () => {
    const held = order({
      isOnHold: true,
      heldAt: new Date('2026-06-02T10:00:00.000Z'),
    });
    expect(shiftOnResume(held, at('06:00'))).toEqual({
      arrivalShiftMin: { increment: 60 },
    });
  });

  it('does not move anything for a hold days before the visit', () => {
    const held = order({
      isOnHold: true,
      heldAt: new Date('2026-06-01T10:00:00.000Z'),
    });
    expect(shiftOnResume(held, new Date('2026-06-02T10:00:00.000Z'))).toEqual(
      {},
    );
  });

  it('moves the work deadline by a hold while working', () => {
    const held = order({
      arrivedAt: at('05:30'),
      isOnHold: true,
      heldAt: at('06:00'),
    });
    expect(shiftOnResume(held, at('07:15'))).toEqual({
      workShiftMin: { increment: 75 },
    });
  });

  it('leaves untimed orders alone', () => {
    expect(
      shiftOnResume(
        order({ isTimed: false, heldAt: at('06:00') }),
        at('07:00'),
      ),
    ).toEqual({});
  });
});

describe('punctualityStats', () => {
  const now = at('23:00');

  it('is null with nothing counted yet', () => {
    expect(
      punctualityStats(
        [order({ orderStatus: OrderStatus.IN_PROGRESS })],
        at('06:00'),
      ).score,
    ).toBeNull();
  });

  it('averages on-time arrivals and finishes', () => {
    const onTime = order({
      orderStatus: OrderStatus.COMPLETED,
      arrivedAt: at('06:00'),
      workMinutes: 60,
      completedAt: at('06:50'),
    });
    const lateArrival = order({
      orderStatus: OrderStatus.COMPLETED,
      arrivedAt: at('08:00'),
      workMinutes: 60,
      completedAt: at('08:30'),
    });
    const stats = punctualityStats([onTime, lateArrival], now);
    expect(stats.arrivalsCounted).toBe(2);
    expect(stats.onTimeArrivals).toBe(1);
    expect(stats.onTimeFinishes).toBe(2);
    // (50% + 100%) / 2
    expect(stats.score).toBe(75);
  });

  it('takes a lot off for a confirmed no-show, and a little for repeated extensions', () => {
    const onTime = order({
      orderStatus: OrderStatus.COMPLETED,
      arrivedAt: at('06:00'),
      workMinutes: 60,
      completedAt: at('06:50'),
    });
    expect(
      punctualityStats(
        [onTime, { ...onTime, arrivalDisputeConfirmed: true }],
        now,
      ).score,
    ).toBe(60);
    const extended = {
      ...onTime,
      timeExtensions: [{ status: 'ACCEPTED' }, { status: 'AUTO_ACCEPTED' }],
    };
    expect(punctualityStats([extended], now).score).toBe(98);
  });

  it('takes 5 off for each missed follow-up of a held order, even with nothing else counted', () => {
    const onTime = order({
      orderStatus: OrderStatus.COMPLETED,
      arrivedAt: at('06:00'),
      workMinutes: 60,
      completedAt: at('06:50'),
    });
    expect(punctualityStats([onTime], now, [], 2).score).toBe(90);
    expect(punctualityStats([], now, [], 1)).toMatchObject({
      score: 95,
      followUpMisses: 1,
    });
    expect(punctualityStats([], now).score).toBeNull();
  });
});
