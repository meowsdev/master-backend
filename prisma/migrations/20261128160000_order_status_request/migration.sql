-- A provider's / technician's hold or cancel now waits for an admin's approval. Additive only: a new enum, a new
-- table and a nullable column. Rollback:
--   DROP TABLE "OrderStatusRequest"; DROP TYPE "OrderStatusRequestState";
--   ALTER TABLE "OrderStatusLog" DROP COLUMN "approvedByName";
ALTER TABLE "OrderStatusLog" ADD COLUMN "approvedByName" VARCHAR(120);

CREATE TYPE "OrderStatusRequestState" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "OrderStatusRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByRole" "UserRole" NOT NULL,
    "requestedByName" VARCHAR(120),
    "toStatus" "OrderStatus",
    "onHold" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(500) NOT NULL,
    "state" "OrderStatusRequestState" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedByName" VARCHAR(120),
    "decisionNote" VARCHAR(500),
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderStatusRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderStatusRequest_orderId_state_idx" ON "OrderStatusRequest"("orderId", "state");
CREATE INDEX "OrderStatusRequest_state_createdAt_idx" ON "OrderStatusRequest"("state", "createdAt");

ALTER TABLE "OrderStatusRequest" ADD CONSTRAINT "OrderStatusRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
