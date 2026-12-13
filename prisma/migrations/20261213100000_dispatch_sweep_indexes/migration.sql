-- Two indexes for the queries the dispatch scheduler runs every 10 seconds (8,640 times a day):
--   1. Order:      WHERE orderStatus = 'PENDING' AND isOnHold = false   -- had no usable index at all
--   2. OrderOffer: WHERE status = 'OFFERED' AND expiresAt <= now()      -- existing indexes start with
--                                                                          orderId / providerId, so neither
--                                                                          could serve this
-- Adds nothing to any table, changes no column and no data: only read performance.
--
-- ZERO-DOWNTIME NOTE (read before deploying):
--   A plain CREATE INDEX takes a SHARE lock on the table, which blocks writes until it finishes. On a live
--   "Order" table that is a visible outage for anyone placing or updating an order.
--   Run scripts/add-dispatch-indexes.sql on the production database FIRST (it uses CONCURRENTLY, which does
--   not block writes). Both statements below are IF NOT EXISTS, so this migration then finds the indexes
--   already there and finishes instantly.
--
-- Rollback (safe at any time, takes no lock worth mentioning):
--   DROP INDEX CONCURRENTLY IF EXISTS "Order_orderStatus_isOnHold_idx";
--   DROP INDEX CONCURRENTLY IF EXISTS "OrderOffer_status_expiresAt_idx";

CREATE INDEX IF NOT EXISTS "Order_orderStatus_isOnHold_idx" ON "Order"("orderStatus", "isOnHold");

CREATE INDEX IF NOT EXISTS "OrderOffer_status_expiresAt_idx" ON "OrderOffer"("status", "expiresAt");
