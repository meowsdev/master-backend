import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isOrderStaff } from '../modules/auth/role-policy';
import type { Actor } from './actor';

/**
 * Who counts as "on" an order, in one place.
 *
 * This was the most-copied decision in the backend: `order.partner?.userId === actor.id ||
 * order.specialist?.userId === actor.id` appeared in 25 spots across 9 modules, each with its own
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
  client: { select: { userId: true } },
  partner: { select: { userId: true } },
  specialist: { select: { userId: true } },
} satisfies Prisma.OrderSelect;

/** The least an order must carry for these helpers. Every richer order select satisfies it. */
export interface OrderParties {
  client?: { userId: string } | null;
  partner?: { userId: string } | null;
  specialist?: { userId: string } | null;
}

/**
 * The three checks below need only the person's id, so they take `{ id }` rather than a full `Actor`:
 * callers that hold just a user id (a chat sender, a review author) can use them without inventing a role.
 */
type HasId = { id: string };

/**
 * Both ids must actually be there. Writing the comparison out as `a === b` (as all 25 copies did) makes
 * an order with no partner yet match an actor with no id, because `undefined === undefined` is true.
 * No caller passes an empty id today, so this closed nothing that was open — but the copies each had to
 * be trusted not to, and now none of them does.
 */
const samePerson = (
  partyUserId: string | undefined,
  actorId: string | undefined,
) => Boolean(partyUserId) && partyUserId === actorId;

/** The partner who took the order, or their specialist on it: the people doing the work. */
export const isWorkingPartner = (order: OrderParties, actor: HasId): boolean =>
  samePerson(order.partner?.userId, actor.id) ||
  samePerson(order.specialist?.userId, actor.id);

/** The client who placed the order. */
export const isOrderClient = (order: OrderParties, actor: HasId): boolean =>
  samePerson(order.client?.userId, actor.id);

/** Client, partner or specialist — anyone named on the order itself, staff aside. */
export const isOrderParty = (order: OrderParties, actor: HasId): boolean =>
  isOrderClient(order, actor) || isWorkingPartner(order, actor);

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
export type OrderSide = 'STAFF' | 'CLIENT' | 'PARTNER' | null;

export function sideOfOrder(order: OrderParties, actor: Actor): OrderSide {
  if (isOrderStaff(actor.role)) return 'STAFF';
  if (isOrderClient(order, actor)) return 'CLIENT';
  if (isWorkingPartner(order, actor)) return 'PARTNER';
  return null;
}
