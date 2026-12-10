-- An admin can send a notification (the bell), not only a Support-chat message, to a chosen audience
-- (owner, 2026-12-10). Two new columns with defaults; every existing broadcast stays a MESSAGE.
-- Rollback:
--   ALTER TABLE "Broadcast" DROP COLUMN "channel", DROP COLUMN "title";
ALTER TABLE "Broadcast" ADD COLUMN "channel" VARCHAR(20) NOT NULL DEFAULT 'MESSAGE';
ALTER TABLE "Broadcast" ADD COLUMN "title" VARCHAR(160);
