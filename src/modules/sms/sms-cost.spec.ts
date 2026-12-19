import {
  affordableMessages,
  affordableSms,
  planSmsCost,
  toPaisa,
} from './sms-cost';

const RATE = 0.35;

describe('SMS cost', () => {
  it('charges one SMS each for a short English message', () => {
    const plan = planSmsCost(
      'Offer: 20% off this week. Open the app.',
      100,
      RATE,
    );
    expect(plan.segmentsPerMessage).toBe(1);
    expect(plan.totalSms).toBe(100);
    expect(plan.totalCost).toBe(35);
  });

  it('charges three SMS each for the same length in Bangla', () => {
    // Unicode counts 70 characters a part, so Bangla is the real cost driver an admin has to see.
    const plan = planSmsCost('ক'.repeat(150), 100, RATE);
    expect(plan.isUnicode).toBe(true);
    expect(plan.segmentsPerMessage).toBe(3);
    expect(plan.totalSms).toBe(300);
    expect(plan.totalCost).toBe(105);
  });

  it('rounds money to the paisa', () => {
    expect(planSmsCost('hi', 3, RATE).totalCost).toBe(1.05);
    expect(toPaisa(1.0499999999999998)).toBe(1.05);
  });

  it('costs nothing when nobody would get it', () => {
    const plan = planSmsCost('hi', 0, RATE);
    expect(plan.totalSms).toBe(0);
    expect(plan.totalCost).toBe(0);
  });

  it('says how many SMS a balance still pays for', () => {
    expect(affordableSms(100, RATE)).toBe(285);
    expect(affordableSms(0, RATE)).toBe(0);
  });

  it('says how many whole messages a balance pays for, parts included', () => {
    // 285 SMS buys 285 one-part messages but only 95 three-part ones.
    expect(affordableMessages(100, RATE, 1)).toBe(285);
    expect(affordableMessages(100, RATE, 3)).toBe(95);
  });
});
