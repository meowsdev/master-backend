-- Support lock: who is handling a support thread now (owner, 2026-12-07). Only new nullable columns.
-- Rollback: ALTER TABLE "SupportThread" DROP COLUMN "handlerId", DROP COLUMN "handlerSeenAt";
ALTER TABLE "SupportThread" ADD COLUMN "handlerId" TEXT;
ALTER TABLE "SupportThread" ADD COLUMN "handlerSeenAt" TIMESTAMP(3);
