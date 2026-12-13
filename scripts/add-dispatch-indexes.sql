-- Run this ON THE PRODUCTION DATABASE BEFORE deploying, while the app keeps running:
--
--   psql "$DATABASE_URL" -f scripts/add-dispatch-indexes.sql
--
-- CONCURRENTLY builds each index without blocking reads or writes, so the 2,000 people using the app notice
-- nothing. It cannot run inside a transaction, which is why it lives here and not in the Prisma migration.
-- Both statements are IF NOT EXISTS, so running this twice is harmless.
--
-- Afterwards the migration 20261213100000_dispatch_sweep_indexes is a no-op and `prisma migrate deploy`
-- finishes instantly.
--
-- If a CONCURRENTLY build is interrupted it can leave an INVALID index behind. Check with:
--   SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
-- and drop any it lists, then run this file again.

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_orderStatus_isOnHold_idx"
  ON "Order"("orderStatus", "isOnHold");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "OrderOffer_status_expiresAt_idx"
  ON "OrderOffer"("status", "expiresAt");
