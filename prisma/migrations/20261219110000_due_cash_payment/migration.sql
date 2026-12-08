-- A provider's due paid in cash, any amount up to the due, to the counselor of their latest cash order (owner,
-- 2026-12-09; docs/permanent-providers.md). PENDING until the counselor (or an admin) accepts; only CONFIRMED lowers
-- the due.
-- A new table: nothing else changes.
-- Rollback:
--   DROP TABLE "DueCashPayment";
CREATE TABLE "DueCashPayment" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "orderId" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "receiverId" TEXT,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "reviewNote" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DueCashPayment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DueCashPayment_providerId_status_idx" ON "DueCashPayment"("providerId", "status");
CREATE INDEX "DueCashPayment_orderId_idx" ON "DueCashPayment"("orderId");
CREATE INDEX "DueCashPayment_receiverId_status_idx" ON "DueCashPayment"("receiverId", "status");

ALTER TABLE "DueCashPayment" ADD CONSTRAINT "DueCashPayment_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DueCashPayment" ADD CONSTRAINT "DueCashPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
