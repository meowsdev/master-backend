import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isOrderStaff } from '../modules/auth/role-policy';
import type { Actor } from './actor';

/**
 * Who counts as "on" an order, in one place.
 *
 * This was the most-copied decision in the backend: `order.provider?.userId === actor.id ||
 * order.technician?.userId === actor.id` appeared in 25 spots across 9 modules, each with its own
 * small difference — optional chaining here but not there, staff checked before the parties in one
 * module and after in another, three different wordings of the same refusal. A permission rule spread
 * over 25 copies cannot be changed safely: one missed copy lets the wrong person into an order.
 *
 * Nothing here is new behaviour. These are the existing checks, named.
 */

/**
 * The parties of an order, as every check below needs them. Compose it into a module's own select:
 * `{ ...ORDER_PARTY_SELECT, totalPrice: true, ... }`.
 */
export const ORDER_PARTY_SELECT = {
  customer: { select: { userId: true } },
  provider: { select: { userId: true } },
  technician: { select: { userId: true } },
} satisfies Prisma.OrderSelect;

/** The least an order must carry for these helpers. Every richer order select satisfies it. */
export interface OrderParties {
  customer?: { userId: string } | null;
  provider?: { userId: string } | null;
  technician?: { userId: string } | null;
}

/**
 * The three checks below need only the person's id, so they take `{ id }` rather than a full `Actor`:
 * callers that hold just a user id (a chat sender, a review author) can use them without inventing a role.
 */
type HasId = { id: string };

/**
 * Both ids must actually be there. Writing the comparison out as `a === b` (as all 25 copies did) makes
 * an order with no provider yet match an actor with no id, because `undefined === undefined` is true.
 * No caller passes an empty id today, so this closed nothing that was open — but the copies each had to
 * be trusted not to, and now none of them does.
 */
const samePerson = (
  partyUserId: string | undefined,
  actorId: string | undefined,
) => Boolean(partyUserId) && partyUserId === actorId;

/** The provider who took the order, or their technician on it: the people doing the work. */
export const isWorkingPartner = (order: OrderParties, actor: HasId): boolean =>
  samePerson(order.provider?.userId, actor.id) ||
  samePerson(order.technician?.userId, actor.id);

/** The customer who placed the order. */
export const isOrderCustomer = (order: OrderParties, actor: HasId): boolean =>
  samePerson(order.customer?.userId, actor.id);

/** Customer, provider or technician — anyone named on the order itself, staff aside. */
export const isOrderParty = (order: OrderParties, actor: HasId): boolean =>
  isOrderCustomer(order, actor) || isWorkingPartner(order, actor);

/** On the order, or office staff who may open any order. */
export const mayOpenOrder = (order: OrderParties, actor: Actor): boolean =>
  isOrderParty(order, actor) || isOrderStaff(actor.role);

/** The message every copy of this check was already throwing, kept word for word. */
export const NOT_ON_ORDER_MESSAGE = 'You are not part of this order';

/** Throws unless the actor is on the order or is staff. */
export function assertOnOrder(order: OrderParties, actor: Actor): void {
  if (!mayOpenOrder(order, actor))
    throw new ForbiddenException(NOT_ON_ORDER_MESSAGE);
}

/** Which side of the order someone is on. Staff first: an admin on their own order acts as staff. */
export type OrderSide = 'STAFF' | 'CUSTOMER' | 'PROVIDER' | null;

export function sideOfOrder(order: OrderParties, actor: Actor): OrderSide {
  if (isOrderStaff(actor.role)) return 'STAFF';
  if (isOrderCustomer(order, actor)) return 'CUSTOMER';
  if (isWorkingPartner(order, actor)) return 'PROVIDER';
  return null;
}
