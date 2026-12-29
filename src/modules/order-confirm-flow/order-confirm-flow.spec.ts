import {
  advanceProblem,
  maxAdvance,
} from '../order-advance-payment/advance-rules';
import {
  DEFAULT_ORDER_CONFIRM_NOTICE,
  toOrderConfirmNotice,
} from './order-confirm-notice';
import { OrderConfirmFlowService } from './order-confirm-flow.service';
import type { PrismaService } from '../../prisma/prisma.service';

const limits = { pricePendingMax: 3000 };

describe('what may be paid in advance', () => {
  it('lets a confirmed order be paid up to its due, and nothing more', () => {
    const order = { orderStatus: 'PENDING' as const, dueAmount: 2500 };
    expect(maxAdvance(order, limits)).toBe(2500);
    expect(advanceProblem(order, 2500, limits)).toBeNull();
    expect(advanceProblem(order, 2501, limits)).toMatch(
      /more than what is due/,
    );
  });

  it('never takes money on an order waiting for a partner to be arranged (Unassigned or Unserved)', () => {
    const order = {
      orderStatus: 'PENDING' as const,
      isOnHold: true,
      dueAmount: 2500,
    };
    expect(maxAdvance(order, limits)).toBe(0);
    expect(advanceProblem(order, 1, limits)).toMatch(/waiting for a partner/);
  });

  it("uses the admin's limit while the order has no price, not the (empty) bill", () => {
    const order = {
      orderStatus: 'PENDING' as const,
      isPricePending: true,
      dueAmount: 0,
    };
    expect(maxAdvance(order, limits)).toBe(3000);
    expect(advanceProblem(order, 300, limits)).toBeNull();
    expect(advanceProblem(order, 3001, limits)).toMatch(/no price yet/);
  });

  it('refuses an order that is cancelled, and one that owes nothing', () => {
    expect(
      advanceProblem(
        { orderStatus: 'CANCELLED' as const, dueAmount: 100 },
        50,
        limits,
      ),
    ).toMatch(/cannot be paid/);
    expect(
      advanceProblem(
        { orderStatus: 'COMPLETED' as const, dueAmount: 0 },
        50,
        limits,
      ),
    ).toMatch(/nothing left to pay/);
  });
});

describe("the admin's wording", () => {
  it('falls back to the built-in words, field by field', () => {
    expect(toOrderConfirmNotice(null)).toEqual(DEFAULT_ORDER_CONFIRM_NOTICE);
    expect(toOrderConfirmNotice({ points: [] }).points).toEqual(
      DEFAULT_ORDER_CONFIRM_NOTICE.points,
    );
    expect(toOrderConfirmNotice({ benefits: [] }).benefits).toEqual(
      DEFAULT_ORDER_CONFIRM_NOTICE.benefits,
    );
  });

  it('keeps the points and benefits an admin wrote, dropping empty lines', () => {
    const saved = toOrderConfirmNotice({
      points: ['One', '  ', 'Two'],
      benefits: ['First', '', 'Second'],
    });
    expect(saved.points).toEqual(['One', 'Two']);
    expect(saved.benefits).toEqual(['First', 'Second']);
  });

  /*
   * One list per kind of service (owner, 2026-12-29). An older row holding only `points` still shows them on a
   * Home & Field order, and a digital order falls back to the built-in digital wording rather than to nothing.
   */
  it('keeps a separate list of points for digital orders', () => {
    const saved = toOrderConfirmNotice({
      points: ['Home one'],
      digitalPoints: ['Digital one', ' ', 'Digital two'],
    });
    expect(saved.points).toEqual(['Home one']);
    expect(saved.digitalPoints).toEqual(['Digital one', 'Digital two']);
    expect(toOrderConfirmNotice({ points: ['Home one'] }).digitalPoints).toEqual(
      DEFAULT_ORDER_CONFIRM_NOTICE.digitalPoints,
    );
  });

  it('stays switched on unless it is turned off', () => {
    expect(toOrderConfirmNotice({ isOn: false }).isOn).toBe(false);
    expect(toOrderConfirmNotice({ isOn: 'yes' }).isOn).toBe(true);
  });

  /*
   * Headings, first lines and button labels are fixed (owner, 2026-12-18): a value saved for one of them, whether
   * written before the rule or sent by an older client, is ignored rather than shown.
   */
  it('ignores anything saved for the fixed wording', () => {
    const saved = toOrderConfirmNotice({
      noticeTitle: ' Read this ',
      noticeLead: 'Something else',
      agreeLabel: 'OK',
      advanceTitle: 'Pay up',
      advanceLead: 'Pay now please',
      payLabel: 'Go',
      skipLabel: 'No',
    });
    expect(saved.noticeTitle).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.noticeTitle);
    expect(saved.noticeLead).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.noticeLead);
    expect(saved.agreeLabel).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.agreeLabel);
    expect(saved.advanceTitle).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.advanceTitle);
    expect(saved.advanceLead).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.advanceLead);
    expect(saved.payLabel).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.payLabel);
    expect(saved.skipLabel).toBe(DEFAULT_ORDER_CONFIRM_NOTICE.skipLabel);
  });
});

describe('which order the payment reminder asks about', () => {
  const serviceWith = (found: { id: string; referenceCode: string } | null) => {
    const findFirst = jest.fn().mockResolvedValue(found);
    const service = new OrderConfirmFlowService({
      order: { findFirst },
    } as unknown as PrismaService);
    return { service, findFirst };
  };

  it('asks only about a running order of theirs that still owes something', async () => {
    const { service, findFirst } = serviceWith({
      id: 'order-1',
      referenceCode: 'AB12CD',
    });
    await expect(service.runningOrderToRemind('client-user')).resolves.toEqual({
      orderId: 'order-1',
      referenceCode: 'AB12CD',
    });
    const where = (
      findFirst.mock.calls[0] as [{ where: Record<string, unknown> }]
    )[0].where;
    expect(where.client).toEqual({ userId: 'client-user' });
    expect(where.orderStatus).toEqual({ in: ['ACCEPTED', 'IN_PROGRESS'] });
    expect(where.isOnHold).toBe(false);
    expect(where.unservedAt).toBeNull();
    expect(where.OR).toEqual([
      { dueAmount: { gt: 0 } },
      { isPricePending: true },
    ]);
  });

  it('asks about nothing when no order of theirs is running', async () => {
    const { service } = serviceWith(null);
    await expect(
      service.runningOrderToRemind('client-user'),
    ).resolves.toBeNull();
  });
});
