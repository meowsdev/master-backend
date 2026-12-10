-- Manual bKash Personal "send money" payments, while there is no payment gateway (owner, 2026-12-11).
-- Additive only: no existing column or table changes, so cash and every current flow keep working.
-- Rollback:
--   DROP TABLE "ManualPayment";
--   ALTER TABLE "PlatformSetting" DROP COLUMN "bkashNumber";

-- The company's bKash Personal number every payer sends money to. An admin may change it.
ALTER TABLE "PlatformSetting" ADD COLUMN "bkashNumber" VARCHAR(20) NOT NULL DEFAULT '01844909222';

CREATE TABLE "ManualPayment" (
    "id" TEXT NOT NULL,
    "purpose" VARCHAR(24) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "payerId" TEXT NOT NULL,
    "orderId" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "tipAmount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "senderNumber" VARCHAR(20) NOT NULL,
    "transactionId" VARCHAR(40) NOT NULL,
    "screenshotUrl" TEXT NOT NULL,
    "note" VARCHAR(300),
    "reviewNote" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ManualPayment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ManualPayment_transactionId_key" ON "ManualPayment"("transactionId");
CREATE INDEX "ManualPayment_status_createdAt_idx" ON "ManualPayment"("status", "createdAt");
CREATE INDEX "ManualPayment_payerId_status_idx" ON "ManualPayment"("payerId", "status");
CREATE INDEX "ManualPayment_orderId_idx" ON "ManualPayment"("orderId");

ALTER TABLE "ManualPayment" ADD CONSTRAINT "ManualPayment_payerId_fkey" FOREIGN KEY ("payerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManualPayment" ADD CONSTRAINT "ManualPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
