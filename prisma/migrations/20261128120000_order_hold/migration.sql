-- Order hold: a flag beside the status, so a paused order keeps its status (and payments, completion) as they were.
-- Additive only. Rollback: ALTER TABLE "Order" DROP COLUMN "isOnHold", DROP COLUMN "holdReason", DROP COLUMN "heldAt";
ALTER TABLE "Order" ADD COLUMN "isOnHold" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Order" ADD COLUMN "holdReason" VARCHAR(300);
ALTER TABLE "Order" ADD COLUMN "heldAt" TIMESTAMP(3);
