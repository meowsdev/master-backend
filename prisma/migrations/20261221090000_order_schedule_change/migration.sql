-- An order's visit day / time change, with who asked and who must approve it.
-- Rollback: DROP TABLE "OrderScheduleChange";
CREATE TABLE "OrderScheduleChange" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByRole" "UserRole" NOT NULL,
    "requestedByName" VARCHAR(120),
    "fromDate" DATE NOT NULL,
    "fromSlot" VARCHAR(40) NOT NULL,
    "toDate" DATE NOT NULL,
    "toSlot" VARCHAR(40) NOT NULL,
    "reason" VARCHAR(300),
    "approverSide" VARCHAR(20),
    "state" "OrderStatusRequestState" NOT NULL DEFAULT 'PENDING',
    "autoApproveAt" TIMESTAMP(3),
    "isAutoApproved" BOOLEAN NOT NULL DEFAULT false,
    "decidedById" TEXT,
    "decidedByName" VARCHAR(120),
    "decisionNote" VARCHAR(300),
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderScheduleChange_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderScheduleChange_orderId_createdAt_idx" ON "OrderScheduleChange"("orderId", "createdAt");
CREATE INDEX "OrderScheduleChange_state_autoApproveAt_idx" ON "OrderScheduleChange"("state", "autoApproveAt");

ALTER TABLE "OrderScheduleChange" ADD CONSTRAINT "OrderScheduleChange_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
