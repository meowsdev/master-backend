-- Hold / cancel: did the customer pay anything, and how much (cash, in the provider's hands).
-- Additive only: new nullable columns. Nothing is dropped or renamed; existing rows stay NULL.

-- The answer given when a hold or cancel was asked for (provider / technician) or made (admin).
ALTER TABLE "OrderStatusRequest" ADD COLUMN "customerPaid" BOOLEAN;
ALTER TABLE "OrderStatusRequest" ADD COLUMN "customerPaidAmount" DECIMAL(10,2);
-- Cancel: parts / costs written with the request, turned into an expense claim when an admin approves it.
ALTER TABLE "OrderStatusRequest" ADD COLUMN "expenseItems" JSONB;
ALTER TABLE "OrderStatusLog" ADD COLUMN "customerPaid" BOOLEAN;
ALTER TABLE "OrderStatusLog" ADD COLUMN "customerPaidAmount" DECIMAL(10,2);

-- A cancelled order the customer paid cash for: the amount the commission was taken on, once, and when.
ALTER TABLE "Order" ADD COLUMN "cancelPaidAmount" DECIMAL(10,2);
ALTER TABLE "Order" ADD COLUMN "cancelSettledAt" TIMESTAMP(3);
