-- Six order states (Pending, Active, Revision, Complete, Cancel, Hold): ACCEPTED and DISPUTED are no longer used.
-- 1. Legal escalation gets its own marker (it used to be the DISPUTED status).
ALTER TABLE "Order" ADD COLUMN "legalEscalatedAt" TIMESTAMP(3);

-- 2. Disputed orders become held, escalated Active orders (they show as Hold everywhere).
UPDATE "Order"
SET "legalEscalatedAt" = "updatedAt",
    "orderStatus" = 'IN_PROGRESS',
    "isOnHold" = true,
    "holdReason" = COALESCE("holdReason", 'Legal escalation'),
    "heldAt" = COALESCE("heldAt", "updatedAt")
WHERE "orderStatus" = 'DISPUTED';

-- 3. Accepted orders become Active (everything already treated the two the same).
UPDATE "Order" SET "orderStatus" = 'IN_PROGRESS' WHERE "orderStatus" = 'ACCEPTED';

-- The enum keeps the two old names for now, unused; nothing writes them any more.
-- Rollback (code first, then):
--   UPDATE "Order" SET "orderStatus" = 'DISPUTED', "isOnHold" = false, "holdReason" = NULL, "heldAt" = NULL
--     WHERE "legalEscalatedAt" IS NOT NULL AND "orderStatus" = 'IN_PROGRESS';
--   ALTER TABLE "Order" DROP COLUMN "legalEscalatedAt";
-- Accepted orders stay Active: the two were handled the same, so this loses nothing that worked.
