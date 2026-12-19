import { ExpenseClaimStatus, OrderStatus, Prisma } from '@prisma/client';

/*
 * A partner's income from a job: the one rule every screen uses (owner, 2026-12-08: the earnings page, the profile and
 * the level target used to differ, and none took the parts out).
 *
 *   income = bill - approved parts / costs - the platform's commission + tip
 *
 * The parts money is not income: the partner spent it on the job and only gets it back. The commission is already
 * taken on (bill - costs) wherever costs are approved (OrderCompletionService, a paid cancel, OrderExpenseClaimService),
 * so with a ৳1000 bill, ৳200 parts and 50%: commission ৳400, income ৳400 (not ৳600).
 *
 * Only reporting reads this: no wallet, due or commission is changed here.
 */
export interface IncomeJob {
  /** What the client was billed (a paid cancel: what they paid). */
  billed: number;
  /** Approved parts / costs of the job (all approved claims, revisions included). */
  costs: number;
  commission: number;
  tip: number;
}

export const partnerIncome = (job: IncomeJob): number =>
  job.billed - job.costs - job.commission + job.tip;

/** Approved parts / costs of these orders, by order id (0 when none). */
export async function approvedCostsByOrder(
  client: {
    orderExpenseClaim: {
      findMany: Prisma.TransactionClient['orderExpenseClaim']['findMany'];
    };
  },
  orderIds: string[],
): Promise<Map<string, number>> {
  const costs = new Map<string, number>();
  if (orderIds.length === 0) return costs;
  const claims = await client.orderExpenseClaim.findMany({
    where: { orderId: { in: orderIds }, status: ExpenseClaimStatus.APPROVED },
    select: { orderId: true, approvedTotal: true },
  });
  for (const claim of claims)
    costs.set(
      claim.orderId,
      (costs.get(claim.orderId) ?? 0) + Number(claim.approvedTotal ?? 0),
    );
  return costs;
}

/** The orders that brought a partner money: completed ones, and cancelled ones the client paid for (settled). */
export const INCOME_ORDERS_WHERE: Prisma.OrderWhereInput = {
  OR: [
    { orderStatus: OrderStatus.COMPLETED },
    { orderStatus: OrderStatus.CANCELLED, cancelSettledAt: { not: null } },
  ],
};

/** The fields a job's income is worked out from. */
export const INCOME_ORDER_SELECT = {
  id: true,
  orderStatus: true,
  totalPrice: true,
  cancelPaidAmount: true,
  adminCommission: true,
  tipAmount: true,
} satisfies Prisma.OrderSelect;

type IncomeOrder = Prisma.OrderGetPayload<{
  select: typeof INCOME_ORDER_SELECT;
}>;

/** One order as an income job: a paid cancel counts what was paid and has no tip. */
export function incomeJobOf(
  order: IncomeOrder,
  costs: Map<string, number>,
): IncomeJob {
  const isCancelled = order.orderStatus === OrderStatus.CANCELLED;
  return {
    billed: isCancelled
      ? Number(order.cancelPaidAmount ?? 0)
      : Number(order.totalPrice),
    costs: costs.get(order.id) ?? 0,
    commission: Number(order.adminCommission),
    tip: isCancelled ? 0 : Number(order.tipAmount ?? 0),
  };
}

/** Total income and completed-order count over the matching orders (the profile's numbers). */
export async function incomeTotals(
  client: {
    order: { findMany: Prisma.TransactionClient['order']['findMany'] };
    orderExpenseClaim: {
      findMany: Prisma.TransactionClient['orderExpenseClaim']['findMany'];
    };
  },
  where: Prisma.OrderWhereInput,
): Promise<{ completedOrders: number; income: number }> {
  const orders = (await client.order.findMany({
    where: { AND: [where, INCOME_ORDERS_WHERE] },
    select: INCOME_ORDER_SELECT,
  })) as IncomeOrder[];
  const costs = await approvedCostsByOrder(
    client,
    orders.map((order) => order.id),
  );
  return {
    completedOrders: orders.filter(
      (order) => order.orderStatus === OrderStatus.COMPLETED,
    ).length,
    income: orders.reduce(
      (total, order) => total + partnerIncome(incomeJobOf(order, costs)),
      0,
    ),
  };
}
