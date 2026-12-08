-- An order placed where no provider serves the area: kept as a Hold order (offered to nobody) until staff assign one.
-- Rollback: DROP INDEX "Order_unservedAt_idx"; ALTER TABLE "Order" DROP COLUMN "unservedAt";
ALTER TABLE "Order" ADD COLUMN "unservedAt" TIMESTAMP(3);
CREATE INDEX "Order_unservedAt_idx" ON "Order"("unservedAt");
