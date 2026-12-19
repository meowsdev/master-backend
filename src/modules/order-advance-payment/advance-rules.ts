import { OrderStatus } from '@prisma/client';

/**
 * When a client may pay something in advance on an order, and the most they may pay — one rule for both ways the
 * money can come in (an online payment and a bKash send money the office checks), so neither can let through what
 * the other refuses.
 *
 * - An order waiting for a partner (PENDING) is payable from the moment the client confirms it (owner, 2026-12-17):
 *   paying early is what gets it looked after first.
 * - An order nobody has been found for is never payable: staff's Unassigned order and one placed where no partner
 *   works (Unserved) are both PENDING + on hold. Nothing may be taken for a job we have not promised yet.
 * - An order whose price is not set yet (a custom job the partner prices after the visit) has no bill to measure
 *   against, so the admin's own limit applies instead.
 * - Otherwise the most they may pay is what is still due.
 */
export interface AdvanceOrderState {
  orderStatus: OrderStatus;
  isOnHold?: boolean | null;
  /** The partner prices this one after seeing the work: there is no bill yet. */
  isPricePending?: boolean | null;
  /** What is still owed on the order, in taka. */
  dueAmount: number;
}

export interface AdvanceLimits {
  /** Admin setting: the most that may be paid while the order has no price. */
  pricePendingMax: number;
}

const PAYABLE_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
  OrderStatus.COMPLETED,
];

export const UNASSIGNED_MESSAGE =
  'This order is still waiting for a partner to be arranged, so no payment can be taken on it yet';

/** The most that may be paid right now, in taka; 0 means nothing can be paid. */
export function maxAdvance(
  order: AdvanceOrderState,
  limits: AdvanceLimits,
): number {
  if (order.isOnHold) return 0;
  if (!PAYABLE_STATUSES.includes(order.orderStatus)) return 0;
  if (order.isPricePending)
    return Math.max(0, Math.floor(limits.pricePendingMax));
  return Math.max(0, order.dueAmount);
}

/** Why this amount cannot be paid, or null when it can. */
export function advanceProblem(
  order: AdvanceOrderState,
  amount: number,
  limits: AdvanceLimits,
): string | null {
  if (order.isOnHold) return UNASSIGNED_MESSAGE;
  if (!PAYABLE_STATUSES.includes(order.orderStatus))
    return 'This order cannot be paid for right now: it is payable from the moment it is confirmed until the bill is settled';
  const most = maxAdvance(order, limits);
  if (most <= 0) return 'There is nothing left to pay on this order';
  if (amount > most)
    return order.isPricePending
      ? `This order has no price yet, so ৳${most.toLocaleString('en-GB')} is the most that can be paid now`
      : `The amount cannot be more than what is due (${most})`;
  return null;
}
