import { BadRequestException } from '@nestjs/common';
import { OrderStatus, ServiceKind } from '@prisma/client';

/*
 * The one place that says which way an order may move. Orders only go forward:
 *
 *   Pending -> Active -> Complete -> Revision -> Complete
 *      |         | ^                    | ^
 *      v         v |                    v |
 *   Cancel <-   Hold                   Hold
 *
 * - Nothing ever goes back to Pending, not even by an admin.
 * - Cancel and Complete are final. A completed order reopens only as a revision (the 7-day warranty).
 * - A held order is resumed before it is completed; it may be cancelled.
 * - A revision is not cancelled (the work was already paid); it is finished with Revision Done.
 * Who may make a move (client, partner, specialist, admin) is checked by each endpoint; this only checks the move.
 * Revision and Hold are not statuses: a revision is an open ServiceRevision on an IN_PROGRESS order, a hold the
 * isOnHold flag on a running order.
 */

export interface OrderMoveContext {
  /** The order is on hold now. */
  isOnHold?: boolean;
  /** A revision is open on the order. */
  isInRevision?: boolean;
  /** The move is a revision reopening a completed order (service-revision). */
  isRevisionReopen?: boolean;
  /** A custom order whose price the client has not accepted yet: nothing to bill, so it cannot be completed. */
  isPricePending?: boolean;
}

/** Old orders said ACCEPTED for Active and DISPUTED for a held one. */
const asCurrent = (status: OrderStatus) =>
  status === OrderStatus.ACCEPTED || status === OrderStatus.DISPUTED
    ? OrderStatus.IN_PROGRESS
    : status;

/** Why the move is not allowed, or null when it is. Staying on the same status is always fine. */
export function orderMoveProblem(
  from: OrderStatus,
  to: OrderStatus,
  context: OrderMoveContext = {},
): string | null {
  const current = asCurrent(from);
  const next = asCurrent(to);
  if (current === next) return null;

  if (next === OrderStatus.PENDING)
    return 'An order never goes back to Pending';
  if (current === OrderStatus.CANCELLED)
    return 'A cancelled order cannot change any more';
  if (current === OrderStatus.COMPLETED) {
    return next === OrderStatus.IN_PROGRESS && context.isRevisionReopen
      ? null
      : 'A completed order is final; only a revision (within the 7-day warranty) can reopen it';
  }
  if (current === OrderStatus.PENDING && next === OrderStatus.COMPLETED)
    return 'A pending order has to be accepted before it is completed';
  if (current === OrderStatus.IN_PROGRESS) {
    if (next === OrderStatus.COMPLETED && context.isOnHold)
      return 'The order is on hold: resume it before completing it';
    if (next === OrderStatus.COMPLETED && context.isPricePending)
      return 'The client has not accepted a price for this order yet, so it cannot be completed';
    if (next === OrderStatus.CANCELLED && context.isInRevision)
      return 'A revision cannot be cancelled; finish it with Revision Done';
  }
  return null;
}

export function assertOrderMove(
  from: OrderStatus,
  to: OrderStatus,
  context: OrderMoveContext = {},
) {
  const problem = orderMoveProblem(from, to, context);
  if (problem) throw new BadRequestException(problem);
}

/** The move context of an order as the orders service loads it (with its revisions). */
export function orderMoveContext(order: {
  orderStatus: OrderStatus;
  isOnHold?: boolean | null;
  isPricePending?: boolean | null;
  revisions?: Array<{ revisionStatus: string }> | null;
}): OrderMoveContext {
  const isRunning =
    order.orderStatus === OrderStatus.ACCEPTED ||
    order.orderStatus === OrderStatus.IN_PROGRESS;
  return {
    isOnHold: Boolean(order.isOnHold) && isRunning,
    isInRevision: Boolean(
      order.revisions?.some(
        (revision) =>
          revision.revisionStatus === 'REQUESTED' ||
          revision.revisionStatus === 'ACCEPTED',
      ),
    ),
    isPricePending: Boolean(order.isPricePending),
  };
}

/**
 * Digital work whose price is agreed cannot be paused (owner, 2026-12-12, the way Fiverr works): the clock to the
 * delivery deadline is running, so from there the order is either finished or cancelled. Returns why a hold is
 * refused, or null when it is allowed. Home & Field holds are untouched.
 */
export function holdProblem(order: {
  serviceKind?: ServiceKind | null;
  isPricePending?: boolean | null;
}): string | null {
  return order.serviceKind === ServiceKind.DIGITAL && !order.isPricePending
    ? 'The price of this digital job is settled: the order can no longer be put on hold — finish it or cancel it'
    : null;
}
