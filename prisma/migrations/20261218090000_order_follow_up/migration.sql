-- Unassigned orders (owner, 2026-12-08): staff keep an order on hold with no provider and set when the counselor follows
-- up with the customer. Only a new nullable column and its index; nothing existing changes.
-- Rollback: DROP INDEX "Order_followUpAt_idx"; ALTER TABLE "Order" DROP COLUMN "followUpAt";
ALTER TABLE "Order" ADD COLUMN "followUpAt" TIMESTAMP(3);

CREATE INDEX "Order_followUpAt_idx" ON "Order"("followUpAt");
