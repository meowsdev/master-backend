import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Fetch one order by id or refuse, with whatever columns the caller needs.
 *
 * Thirteen services had a private `loadOrder` / `assertOrder`, five of them byte-identical, and all of
 * them throwing the same `NotFoundException('Order not found')`. The selects differ per module and
 * should — each endpoint should read only the columns it uses — so the select stays the caller's, and
 * only the fetch-or-refuse is shared.
 */

type OrderFinder = {
  order: {
    findUnique: (args: {
      where: { id: string };
      select: Prisma.OrderSelect;
    }) => Promise<unknown>;
  };
};

export const ORDER_NOT_FOUND_MESSAGE = 'Order not found';

export async function loadOrderOrThrow<S extends Prisma.OrderSelect>(
  client: OrderFinder,
  orderId: string,
  select: S,
): Promise<Prisma.OrderGetPayload<{ select: S }>> {
  const order = await client.order.findUnique({
    where: { id: orderId },
    select,
  });
  if (!order) throw new NotFoundException(ORDER_NOT_FOUND_MESSAGE);
  return order as Prisma.OrderGetPayload<{ select: S }>;
}
