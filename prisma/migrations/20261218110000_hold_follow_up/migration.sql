-- A provider's hold carries a follow-up time; a missed one counts in their punctuality (owner, 2026-12-08).
-- Rollback:
--   DROP TABLE "OrderFollowUpMiss";
--   ALTER TABLE "OrderStatusRequest" DROP COLUMN "followUpAt";
--   ALTER TABLE "Order" DROP COLUMN "followUpByWorker";

ALTER TABLE "Order" ADD COLUMN "followUpByWorker" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "OrderStatusRequest" ADD COLUMN "followUpAt" TIMESTAMP(3);

CREATE TABLE "OrderFollowUpMiss" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "followUpAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderFollowUpMiss_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderFollowUpMiss_orderId_followUpAt_key" ON "OrderFollowUpMiss"("orderId", "followUpAt");
CREATE INDEX "OrderFollowUpMiss_providerId_createdAt_idx" ON "OrderFollowUpMiss"("providerId", "createdAt");

ALTER TABLE "OrderFollowUpMiss" ADD CONSTRAINT "OrderFollowUpMiss_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
