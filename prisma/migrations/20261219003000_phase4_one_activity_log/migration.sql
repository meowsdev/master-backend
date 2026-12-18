-- Phase 4: OrderAssignmentLog + OrderCounselorLog + OrderFollowUpMiss + UserModerationLog -> one "ActivityLog"
-- (owner, 2026-12-19).
--
-- Four history tables of the same shape -- what it happened to, who did it, one word for which kind, a reason, a
-- time -- become rows of one table, told apart by "type". Every id stays its own typed foreign key, so the
-- database still refuses a row pointing at nothing (AGENTS.md rule 9): no "subjectType" string anywhere.
--
-- OrderStatusLog is NOT merged: it carries clientPaidAmount, and an amount stays a typed Decimal column where SQL
-- can add it up (rule 9 point 4). Nothing in this migration touches money.
--
-- BACK UP FIRST:
--   pg_dump "$DATABASE_URL" -t '"OrderAssignmentLog"' -t '"OrderCounselorLog"' -t '"OrderFollowUpMiss"' \
--     -t '"UserModerationLog"' -f activity_logs_before_merge.sql
--
-- ROLLBACK: restore the four tables from that dump, then DROP TABLE "ActivityLog". The rows are reversible without
-- it as well -- each INSERT below maps one old column to one new one, nothing is combined or thrown away:
--   INSERT INTO "OrderAssignmentLog" ("id","orderId","actorId","partnerId","mode","createdAt")
--     SELECT "id","orderId","actorId","partnerId","detail","createdAt" FROM "ActivityLog"
--     WHERE "type" = 'ORDER_ASSIGNMENT';
--   INSERT INTO "OrderCounselorLog" ("id","orderId","fromCounselorId","toCounselorId","actorId","kind","reason","createdAt")
--     SELECT "id","orderId","fromUserId","toUserId","actorId","detail","reason","createdAt" FROM "ActivityLog"
--     WHERE "type" = 'ORDER_COUNSELOR';
--   INSERT INTO "OrderFollowUpMiss" ("id","orderId","partnerId","followUpAt","createdAt")
--     SELECT "id","orderId","partnerId","at","createdAt" FROM "ActivityLog"
--     WHERE "type" = 'ORDER_FOLLOW_UP_MISS';
--   INSERT INTO "UserModerationLog" ("id","userId","actorId","action","reason","createdAt")
--     SELECT "id","userId","actorId","detail","reason","createdAt" FROM "ActivityLog"
--     WHERE "type" = 'USER_MODERATION';

-- CreateEnum
CREATE TYPE "ActivityLogType" AS ENUM ('ORDER_ASSIGNMENT', 'ORDER_COUNSELOR', 'ORDER_FOLLOW_UP_MISS', 'USER_MODERATION');

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "type" "ActivityLogType" NOT NULL,
    "orderId" TEXT,
    "userId" TEXT,
    "actorId" TEXT,
    "partnerId" TEXT,
    "fromUserId" TEXT,
    "toUserId" TEXT,
    "detail" VARCHAR(20),
    "reason" VARCHAR(300),
    "at" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ActivityLog_type_orderId_at_key" ON "ActivityLog"("type", "orderId", "at");
CREATE INDEX "ActivityLog_type_orderId_createdAt_idx" ON "ActivityLog"("type", "orderId", "createdAt");
CREATE INDEX "ActivityLog_type_userId_createdAt_idx" ON "ActivityLog"("type", "userId", "createdAt");
CREATE INDEX "ActivityLog_type_partnerId_createdAt_idx" ON "ActivityLog"("type", "partnerId", "createdAt");
CREATE INDEX "ActivityLog_type_toUserId_createdAt_idx" ON "ActivityLog"("type", "toUserId", "createdAt");

ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Carry every row across. The old counselor ids were plain columns (no foreign key), so a row naming an account
-- that has since been removed would now be refused: those ids are set to NULL instead of dropping the row, and the
-- reason text still says what happened.
INSERT INTO "ActivityLog" ("id", "type", "orderId", "actorId", "partnerId", "detail", "createdAt")
SELECT "id", 'ORDER_ASSIGNMENT', "orderId", "actorId", "partnerId", "mode", "createdAt"
FROM "OrderAssignmentLog";

INSERT INTO "ActivityLog" ("id", "type", "orderId", "actorId", "fromUserId", "toUserId", "detail", "reason", "createdAt")
SELECT l."id", 'ORDER_COUNSELOR', l."orderId", l."actorId",
       (SELECT u."id" FROM "User" u WHERE u."id" = l."fromCounselorId"),
       (SELECT u."id" FROM "User" u WHERE u."id" = l."toCounselorId"),
       l."kind", l."reason", l."createdAt"
FROM "OrderCounselorLog" l;

INSERT INTO "ActivityLog" ("id", "type", "orderId", "partnerId", "at", "createdAt")
SELECT "id", 'ORDER_FOLLOW_UP_MISS', "orderId", "partnerId", "followUpAt", "createdAt"
FROM "OrderFollowUpMiss";

INSERT INTO "ActivityLog" ("id", "type", "userId", "actorId", "detail", "reason", "createdAt")
SELECT "id", 'USER_MODERATION', "userId", "actorId", "action", "reason", "createdAt"
FROM "UserModerationLog";

-- Prove every row arrived before anything is dropped.
DO $$
DECLARE missing INTEGER;
BEGIN
    SELECT (SELECT count(*) FROM "OrderAssignmentLog")
             - (SELECT count(*) FROM "ActivityLog" WHERE "type" = 'ORDER_ASSIGNMENT')
         + (SELECT count(*) FROM "OrderCounselorLog")
             - (SELECT count(*) FROM "ActivityLog" WHERE "type" = 'ORDER_COUNSELOR')
         + (SELECT count(*) FROM "OrderFollowUpMiss")
             - (SELECT count(*) FROM "ActivityLog" WHERE "type" = 'ORDER_FOLLOW_UP_MISS')
         + (SELECT count(*) FROM "UserModerationLog")
             - (SELECT count(*) FROM "ActivityLog" WHERE "type" = 'USER_MODERATION') INTO missing;
    IF missing <> 0 THEN
        RAISE EXCEPTION 'Activity log backfill incomplete: % row(s) did not copy. Nothing has been dropped.', missing;
    END IF;
END $$;

DROP TABLE "OrderAssignmentLog";
DROP TABLE "OrderCounselorLog";
DROP TABLE "OrderFollowUpMiss";
DROP TABLE "UserModerationLog";
