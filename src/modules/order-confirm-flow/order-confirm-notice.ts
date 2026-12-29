/*
 * What a client is shown about a placed order (owner, 2026-12-17): the notice they agree to the moment they confirm
 * it, and the offer to pay now that greets them while the order is running.
 *
 * Only three things here are an admin's to change: the notice's `points` and `digitalPoints` and the advance
 * panel's `benefits`. The notice has one list per kind of service (owner, 2026-12-29): `points` is what a Home &
 * Field client agrees to, `digitalPoints` what a Digital client agrees to, written separately in Settings and
 * shown in the same place at the same moment. An older row with only `points` keeps showing them on Home & Field
 * orders and the built-in Digital wording on digital ones. Every heading, first line and button label is fixed, written once below and never editable — they say
 * the same thing on every order, so a screen to retype them was only a way to get them wrong. A value saved for one
 * of them before this rule is ignored, not deleted.
 *
 * It is stored as one JSON value (PlatformSetting.orderConfirmNotice).
 */

export interface OrderConfirmNotice {
  /** Off: the client sees neither the notice nor the offer to pay (the order itself is untouched). An admin's switch. */
  isOn: boolean;
  /** Fixed. The offer to pay now, shown once a visit while the order is running. */
  advanceTitle: string;
  /** Fixed. */
  advanceLead: string;
  /** An admin's: what they get for paying early, one line each. */
  benefits: string[];
  /** Fixed. */
  payLabel: string;
  /** Fixed. */
  skipLabel: string;
  /** Fixed. The notice panel, opened the moment the order is confirmed. */
  noticeTitle: string;
  /** Fixed. */
  noticeLead: string;
  /** An admin's: the points a Home & Field client agrees to, one line each. */
  points: string[];
  /** An admin's: the points a Digital client agrees to, one line each. */
  digitalPoints: string[];
  /** Fixed. */
  agreeLabel: string;
}

export const DEFAULT_ORDER_CONFIRM_NOTICE: OrderConfirmNotice = {
  isOn: true,
  advanceTitle: 'Pay in advance',
  // Every line here is kept to about seven words (owner, 2026-12-18): short reads better and looks better.
  advanceLead: 'Pay online now and get our special support.',
  benefits: [
    'A counselor looks after your order first',
    'Special support until the work is done',
    'What you pay comes off the bill',
  ],
  payLabel: 'Pay now',
  skipLabel: 'Skip for now',
  noticeTitle: 'Before we start',
  noticeLead: 'Your order is confirmed. About the price:',
  points: [
    'The price may change after the visit.',
    'The time and work needed may change too.',
    'Any change needs your yes in the chat.',
  ],
  digitalPoints: [
    'The price may change if the work grows.',
    'Delivery time counts from the advance payment.',
    'Revisions follow what the package allows.',
    'Any change needs your yes in the chat.',
  ],
  agreeLabel: 'I understand and agree',
};

/** A list of points as the admin wrote them: empty lines dropped, at most 12, each at most 300 characters. */
const lines = (value: unknown, fallback: string[]): string[] => {
  if (!Array.isArray(value)) return fallback;
  const items = value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .slice(0, 12)
    .map((item) => item.slice(0, 300));
  return items.length > 0 ? items : fallback;
};

/** A stored value read safely: anything missing or broken falls back to the wording above. */
export function toOrderConfirmNotice(value: unknown): OrderConfirmNotice {
  const stored =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const fallback = DEFAULT_ORDER_CONFIRM_NOTICE;
  return {
    // Only an explicit false switches it off, so a half-written value still shows the panels.
    isOn: stored.isOn !== false,
    // The two an admin writes. Everything else is the fixed wording above, whatever an older row holds.
    benefits: lines(stored.benefits, fallback.benefits),
    points: lines(stored.points, fallback.points),
    digitalPoints: lines(stored.digitalPoints, fallback.digitalPoints),
    advanceTitle: fallback.advanceTitle,
    advanceLead: fallback.advanceLead,
    payLabel: fallback.payLabel,
    skipLabel: fallback.skipLabel,
    noticeTitle: fallback.noticeTitle,
    noticeLead: fallback.noticeLead,
    agreeLabel: fallback.agreeLabel,
  };
}
