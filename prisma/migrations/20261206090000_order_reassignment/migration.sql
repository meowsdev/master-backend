-- An admin moving a running order (before arrival) from a late provider to another one: the history, and the old
-- provider's punctuality record. Additive only: one new enum and one new table; nothing existing changes.
CREATE TYPE "OrderReassignmentState" AS ENUM ('OFFERED', 'DONE', 'CLOSED');

CREATE TABLE "OrderReassignment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fromProviderId" TEXT NOT NULL,
    "fromTechnicianId" TEXT,
    "toProviderId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "state" "OrderReassignmentState" NOT NULL DEFAULT 'OFFERED',
    "arrivalLateMin" INTEGER,
    "noShowConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "OrderReassignment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderReassignment_orderId_state_idx" ON "OrderReassignment"("orderId", "state");
CREATE INDEX "OrderReassignment_fromProviderId_doneAt_idx" ON "OrderReassignment"("fromProviderId", "doneAt");

ALTER TABLE "OrderReassignment" ADD CONSTRAINT "OrderReassignment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
