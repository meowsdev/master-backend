-- Phase 2 of the schema clean-up: remove the write-only shadow of ActiveChatSlot.
--
-- "ClientRetention" stored one flag per partner-client pair, isChatActive, plus removedReason.
-- Three places wrote it (its own CRUD module, review publishing, service revision) and NOTHING ever
-- read it back: the decision it looked like it was making is really made by "ActiveChatSlot".status,
-- which is written in the same transaction, right beside it, and is what the app actually reads.
-- So no behaviour and no visible data depends on these rows.
--
-- BEFORE DEPLOYING, if you want the rows kept outside the app:
--   pg_dump "$DATABASE_URL" -t '"ClientRetention"' > client-retention-backup.sql
--
-- ROLLBACK: re-run the CREATE TABLE for "ClientRetention" from the init migration
-- (20261213161823_init_client_partner_specialist), then restore the dump above.

DROP TABLE IF EXISTS "ClientRetention";
