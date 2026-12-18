-- Phase 4: fold "OrderPaymentAndTip" into "Order".
--
-- The table held exactly one row per order (orderId was UNIQUE) and was read everywhere as
-- order.paymentAndTip. Its columns move onto "Order" itself, so an order is read with its settlement in
-- one go. The amounts stay typed DECIMAL(10,2): SQL must be able to add them up (AGENTS.md rule 9).
--
-- "paymentCreatedAt" is what now says whether a settlement exists: it is NULL only for an order that has
-- no row today, which is the same thing every caller used to test with `order.paymentAndTip?.…`.
--
-- NO DATA IS LOST: step 2 copies every column of every row onto its order before step 3 removes anything.
-- Verify with the two counts in step 4 before the DROP, if you want to see it for yourself.
--
-- BEFORE DEPLOYING:
--   pg_dump "$DATABASE_URL" -t '"OrderPaymentAndTip"' > order-payment-and-tip-backup.sql
--
-- ROLLBACK: re-create the table from the init migration (20261213161823_init_client_partner_specialist),
-- then put the rows back out of the order columns:
--   INSERT INTO "OrderPaymentAndTip" ("id","orderId","paymentMode","serviceAmountPaid","tipAmount","hasTip",
--     "confirmationStatus","confirmationDeadline","clientConfirmedAt","disputeReason","varianceFlag",
--     "isGuestOrder","completedByPartner","createdAt","updatedAt")
--   SELECT gen_random_uuid(), o.id, o."paymentMode", o."serviceAmountPaid", o."tipAmount", o."hasTip",
--     o."confirmationStatus", o."confirmationDeadline", o."clientConfirmedAt", o."disputeReason",
--     o."varianceFlag", o."isGuestOrder", o."completedByPartner",
--     o."paymentCreatedAt", COALESCE(o."paymentUpdatedAt", o."paymentCreatedAt")
--   FROM "Order" o WHERE o."paymentCreatedAt" IS NOT NULL;
-- then drop the columns added in step 1.

-- 1. The settlement columns, with the same defaults the table had.
ALTER TABLE "Order"
  ADD COLUMN "paymentMode"          "PaymentMode",
  ADD COLUMN "serviceAmountPaid"    DECIMAL(10,2) NOT NULL DEFAULT 0.0,
  ADD COLUMN "tipAmount"            DECIMAL(10,2) NOT NULL DEFAULT 0.0,
  ADD COLUMN "hasTip"               BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "confirmationStatus"   "ConfirmationStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "confirmationDeadline" TIMESTAMP(3),
  ADD COLUMN "clientConfirmedAt"    TIMESTAMP(3),
  ADD COLUMN "disputeReason"        TEXT,
  ADD COLUMN "varianceFlag"         BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isGuestOrder"         BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "completedByPartner"   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "paymentCreatedAt"     TIMESTAMP(3),
  ADD COLUMN "paymentUpdatedAt"     TIMESTAMP(3);

-- 2. Carry every existing row across, column for column.
UPDATE "Order" o SET
  "paymentMode"          = p."paymentMode",
  "serviceAmountPaid"    = p."serviceAmountPaid",
  "tipAmount"            = p."tipAmount",
  "hasTip"               = p."hasTip",
  "confirmationStatus"   = p."confirmationStatus",
  "confirmationDeadline" = p."confirmationDeadline",
  "clientConfirmedAt"    = p."clientConfirmedAt",
  "disputeReason"        = p."disputeReason",
  "varianceFlag"         = p."varianceFlag",
  "isGuestOrder"         = p."isGuestOrder",
  "completedByPartner"   = p."completedByPartner",
  "paymentCreatedAt"     = p."createdAt",
  "paymentUpdatedAt"     = p."updatedAt"
FROM "OrderPaymentAndTip" p
WHERE p."orderId" = o."id";

-- 3. Refuse to go on if even one row did not make it across.
DO $$
DECLARE missing BIGINT;
BEGIN
  SELECT count(*) INTO missing
  FROM "OrderPaymentAndTip" p
  JOIN "Order" o ON o."id" = p."orderId"
  WHERE o."paymentCreatedAt" IS DISTINCT FROM p."createdAt";
  IF missing > 0 THEN
    RAISE EXCEPTION 'Settlement backfill incomplete: % row(s) did not copy. Nothing has been dropped.', missing;
  END IF;
END $$;

-- 4. Only now is the table redundant.
DROP TABLE "OrderPaymentAndTip";
