/*
 * What a client is shown about a placed order (owner, 2026-12-17): the notice they agree to the moment they confirm
 * it, and the offer to pay now that greets them while the order is running. Every word of both is an
 * admin's to change (Settings > After an order is confirmed), so nothing here is written into a screen.
 *
 * It is stored as one JSON value (PlatformSetting.orderConfirmNotice). An empty or half-written value falls back to
 * the wording below, field by field, so the screens are never blank and an older row keeps working.
 */

export interface OrderConfirmNotice {
  /** Off: the client sees neither the notice nor the offer to pay (the order itself is untouched). */
  isOn: boolean;
  /** The offer to pay now, shown once a visit while the order is running. */
  advanceTitle: string;
  advanceLead: string;
  /** What they get for paying early, one line each. */
  benefits: string[];
  payLabel: string;
  skipLabel: string;
  /** The notice panel, opened the moment the order is confirmed. */
  noticeTitle: string;
  noticeLead: string;
  /** The points they are agreeing to, one line each. */
  points: string[];
  agreeLabel: string;
}

export const DEFAULT_ORDER_CONFIRM_NOTICE: OrderConfirmNotice = {
  isOn: true,
  advanceTitle: 'Pay a little in advance',
  advanceLead:
    'Your order is running. Paying for it online now, before the work is done, gets you our special support while it goes on.',
  benefits: [
    'A counselor looks after your order first',
    'Special support for as long as the work goes on',
    'Whatever you pay now is taken off the final bill',
  ],
  payLabel: 'Pay now',
  skipLabel: 'Skip for now',
  noticeTitle: 'Please read this before we start',
  noticeLead:
    'Your order is confirmed. One thing to know about how the work is priced:',
  points: [
    'The price may go up or down once our partner has seen the work at your place.',
    'How long the work takes, and how much of it is needed, may change as well.',
    'Any change is shown to you in the order chat, and the work goes on only after you accept it.',
  ],
  agreeLabel: 'I understand and agree',
};

/** One line of the admin's text, cleaned: never longer than the column allows, never only spaces. */
const line = (value: unknown, fallback: string, max = 300): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text.slice(0, max) : fallback;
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
    advanceTitle: line(stored.advanceTitle, fallback.advanceTitle, 80),
    advanceLead: line(stored.advanceLead, fallback.advanceLead),
    benefits: lines(stored.benefits, fallback.benefits),
    payLabel: line(stored.payLabel, fallback.payLabel, 40),
    skipLabel: line(stored.skipLabel, fallback.skipLabel, 40),
    noticeTitle: line(stored.noticeTitle, fallback.noticeTitle, 80),
    noticeLead: line(stored.noticeLead, fallback.noticeLead),
    points: lines(stored.points, fallback.points),
    agreeLabel: line(stored.agreeLabel, fallback.agreeLabel, 40),
  };
}
