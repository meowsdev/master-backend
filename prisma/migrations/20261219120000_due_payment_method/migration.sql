-- How a provider paid their due (owner, 2026-12-09: a pay history for the provider and staff). CASH (to a counselor,
-- accepted later) or BKASH / NAGAD / CARD (online, recorded as CONFIRMED when the charge succeeds). Before this,
-- online due payments were not recorded, so the history starts from this deploy.
-- One new column with a default: existing rows read as CASH, nothing else changes.
-- Rollback:
--   ALTER TABLE "DueCashPayment" DROP COLUMN "method";
ALTER TABLE "DueCashPayment" ADD COLUMN "method" VARCHAR(8) NOT NULL DEFAULT 'CASH';
