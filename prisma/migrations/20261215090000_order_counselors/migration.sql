-- Counselors on orders (docs/counselor-permissions.md). Only new columns and a new table; nothing existing changes.
-- Rollback:
--   DROP TABLE "OrderCounselorLog";
--   ALTER TABLE "Order" DROP CONSTRAINT "Order_counselorId_fkey"; DROP INDEX "Order_counselorId_idx"; ALTER TABLE "Order" DROP COLUMN "counselorId";
--   ALTER TABLE "CounselorProfile" DROP COLUMN "isPaused", DROP COLUMN "monthlyTarget";
ALTER TABLE "Order" ADD COLUMN "counselorId" TEXT;
CREATE INDEX "Order_counselorId_idx" ON "Order"("counselorId");
ALTER TABLE "Order" ADD CONSTRAINT "Order_counselorId_fkey" FOREIGN KEY ("counselorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CounselorProfile" ADD COLUMN "isPaused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CounselorProfile" ADD COLUMN "monthlyTarget" DECIMAL(12,2);

CREATE TABLE "OrderCounselorLog" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fromCounselorId" TEXT,
    "toCounselorId" TEXT,
    "actorId" TEXT,
    "kind" VARCHAR(12) NOT NULL,
    "reason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderCounselorLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrderCounselorLog_orderId_idx" ON "OrderCounselorLog"("orderId");
CREATE INDEX "OrderCounselorLog_toCounselorId_createdAt_idx" ON "OrderCounselorLog"("toCounselorId", "createdAt");
ALTER TABLE "OrderCounselorLog" ADD CONSTRAINT "OrderCounselorLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
