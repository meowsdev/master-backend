import { OrderStatus, RevisionStatus, UserRole } from '@prisma/client';

/**
 * There is no "General Chat" any more: clients, partners and specialists only talk inside an order's
 * tab. Anything else they need goes to the Support chat. Staff (counselors, admins) may still write to a
 * conversation as a whole.
 */
const ROLES_BOUND_TO_AN_ORDER: UserRole[] = [
  UserRole.CLIENT,
  UserRole.PARTNER,
  UserRole.SPECIALIST,
];
export const mustChatInsideAnOrder = (role: string) =>
  ROLES_BOUND_TO_AN_ORDER.includes(role as UserRole);

/**
 * May this person say something here without naming an order?
 *
 * In a service conversation only staff may: for a client, partner or specialist the conversation is a shelf
 * of order tabs, and a message outside them would be the General Chat that was taken away. A **direct
 * thread** -- a client's own thread with one partner, from the Inbox (owner, 2026-12-31) -- holds no orders
 * at all, so there is no tab to be inside and everyone in it may simply write.
 */
export const canWriteWithoutAnOrder = (role: string, isDirectThread: boolean) =>
  isDirectThread || !mustChatInsideAnOrder(role);

export interface OrderChatState {
  orderStatus: OrderStatus;
  revisions: Array<{ revisionStatus: RevisionStatus }>;
  isOnHold?: boolean | null;
  unservedAt?: Date | string | null;
}

/**
 * Staff's Unassigned (hold) order: pending, on hold, no real partner yet. Its chat is open so the office can talk to
 * the client (text, voice, calls) and bring it back (owner, 2026-12-08); its partner is only a stand-in, so
 * partners and specialists are never part of it until staff send it to one.
 */
export const isUnassignedHold = (order: {
  orderStatus: OrderStatus;
  isOnHold?: boolean | null;
}) => order.orderStatus === OrderStatus.PENDING && Boolean(order.isOnHold);

/**
 * Placed where no partner serves the area: also a pending Hold order with a stand-in partner, but its chat stays
 * closed until staff assign a partner (owner, 2026-12-08). Client and staff can still read it.
 */
export const isUnservedHold = (order: {
  orderStatus: OrderStatus;
  isOnHold?: boolean | null;
  unservedAt?: Date | string | null;
}) => isUnassignedHold(order) && Boolean(order.unservedAt);

/** PENDING is left out: until a partner accepts, the partner on the order is only a stand-in, so nobody chats yet. */
const LIVE_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];
const OPEN_REVISION_STATUSES: RevisionStatus[] = [
  RevisionStatus.REQUESTED,
  RevisionStatus.ACCEPTED,
];

/**
 * Whether an order's chat tab accepts messages.
 *
 * - A pending order (not accepted yet) is closed: the chat starts once a partner accepts. Staff's Unassigned (hold)
 *   order is the one pending order that is open, for the client and staff only (isUnassignedHold).
 * - A running order (accepted / in progress) is open.
 * - Once COMPLETED the tab closes and the order only lives in order history ...
 * - ... until the client asks for a revision. A revision can only be filed within
 *   7 days of completion (enforced in ServiceRevisionService), and it reopens the
 *   tab until the order is completed again.
 */
export function isOrderChatOpen(order: OrderChatState): boolean {
  if (LIVE_STATUSES.includes(order.orderStatus)) return true;
  if (isUnassignedHold(order)) return !isUnservedHold(order);
  return (
    order.orderStatus === OrderStatus.COMPLETED &&
    order.revisions.some((revision) =>
      OPEN_REVISION_STATUSES.includes(revision.revisionStatus),
    )
  );
}
