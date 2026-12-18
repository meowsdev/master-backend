import { ConfirmationStatus, PaymentMode, Prisma } from '@prisma/client';

/**
 * Writing an order's settlement: how it was paid, the bill that was paid, the tip, and whether the
 * client has confirmed it.
 *
 * These were their own table, `OrderPaymentAndTip`, one row per order, read everywhere as
 * `order.paymentAndTip`. The columns now sit on `Order` itself (owner, 2026-12-18): an order is read
 * with its settlement in one go, and no screen has to wait on a second table.
 *
 * `paymentCreatedAt` is what says whether a settlement exists at all. The old code asked whether the
 * row was there (`order.paymentAndTip?.…`, `if (!payment) return null`); a column that is null only
 * until the first settlement answers the very same question, so `hasSettlement()` below replaces
 * every one of those checks.
 *
 * The amounts stay typed `Decimal` columns, never JSON: SQL has to be able to add them up, and a
 * float must never round someone's money (AGENTS.md rule 9).
 */

/** Has this order been settled yet? The old question "is there a paymentAndTip row?". */
export function hasSettlement(order: {
  paymentCreatedAt: Date | null;
  paymentMode: PaymentMode | null;
}): boolean {
  return Boolean(order.paymentCreatedAt && order.paymentMode);
}

/** The fields a settlement is made of, as a caller supplies them. */
export type SettlementInput = {
  paymentMode?: PaymentMode;
  serviceAmountPaid?: Prisma.Decimal | number;
  tipAmount?: Prisma.Decimal | number;
  hasTip?: boolean;
  confirmationStatus?: ConfirmationStatus;
  confirmationDeadline?: Date | null;
  clientConfirmedAt?: Date | null;
  disputeReason?: string | null;
  varianceFlag?: boolean;
  isGuestOrder?: boolean;
  completedByPartner?: boolean;
};

/**
 * Record a settlement on an order. `paymentCreatedAt` is stamped once, the way the old row's
 * `createdAt` was, and `paymentUpdatedAt` moves on every write, like its `updatedAt`. Pass
 * `first: true` the first time a settlement is written (what `create` / `upsert`-insert used to do).
 */
export function settlementWrite(
  data: SettlementInput,
  options: { first?: boolean; now?: Date } = {},
): Prisma.OrderUpdateInput {
  const now = options.now ?? new Date();
  return {
    ...data,
    ...(options.first ? { paymentCreatedAt: now } : {}),
    paymentUpdatedAt: now,
  };
}

/** Clear the settlement, the way deleting the row used to. */
export function settlementClear(): Prisma.OrderUpdateInput {
  return {
    paymentMode: null,
    serviceAmountPaid: 0,
    tipAmount: 0,
    hasTip: false,
    confirmationStatus: ConfirmationStatus.PENDING,
    confirmationDeadline: null,
    clientConfirmedAt: null,
    disputeReason: null,
    varianceFlag: false,
    isGuestOrder: false,
    completedByPartner: false,
    paymentCreatedAt: null,
    paymentUpdatedAt: null,
  };
}

/**
 * The settlement as one object, for a report that wants it grouped rather than spread over the order
 * (the legal dossier). `null` when the order has not been settled, the way the missing row read.
 */
export function settlementOf(order: {
  paymentMode: PaymentMode | null;
  serviceAmountPaid: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  hasTip: boolean;
  confirmationStatus: ConfirmationStatus;
  confirmationDeadline: Date | null;
  clientConfirmedAt: Date | null;
  disputeReason: string | null;
  varianceFlag: boolean;
  isGuestOrder: boolean;
  completedByPartner: boolean;
  paymentCreatedAt: Date | null;
  paymentUpdatedAt: Date | null;
}) {
  if (!hasSettlement(order) || !order.paymentMode) return null;
  return {
    paymentMode: order.paymentMode,
    serviceAmountPaid: order.serviceAmountPaid,
    tipAmount: order.tipAmount,
    hasTip: order.hasTip,
    confirmationStatus: order.confirmationStatus,
    confirmationDeadline: order.confirmationDeadline,
    clientConfirmedAt: order.clientConfirmedAt,
    disputeReason: order.disputeReason,
    varianceFlag: order.varianceFlag,
    isGuestOrder: order.isGuestOrder,
    completedByPartner: order.completedByPartner,
    createdAt: order.paymentCreatedAt,
    updatedAt: order.paymentUpdatedAt,
  };
}

/**
 * The settlement columns, for a `select` that needs them without taking the whole order.
 * (`include` already brings every scalar, so a query using it needs nothing from here.)
 */
export const SETTLEMENT_SELECT = {
  paymentMode: true,
  serviceAmountPaid: true,
  tipAmount: true,
  hasTip: true,
  confirmationStatus: true,
  confirmationDeadline: true,
  clientConfirmedAt: true,
  disputeReason: true,
  varianceFlag: true,
  isGuestOrder: true,
  completedByPartner: true,
  paymentCreatedAt: true,
  paymentUpdatedAt: true,
} satisfies Prisma.OrderSelect;
