-- Phase 1 of the schema clean-up: remove the one table that nothing reads or writes.
--
-- "ChatAuditLog" mirrored every chat message (sessionId, senderId, messageType, messagePayload).
-- The real conversation lives in "Message", which is untouched: this table held a second copy that
-- no service, job or screen ever read back. Its own CRUD module (src/modules/chat-audit-log) was the
-- only writer, and master-web never called it.
--
-- BEFORE DEPLOYING, if you want the rows kept outside the app:
--   pg_dump "$DATABASE_URL" -t '"ChatAuditLog"' > chat-audit-log-backup.sql
--
-- ROLLBACK: re-run the CREATE TABLE from the init migration (20261213161823_init_client_partner_specialist)
-- for "ChatAuditLog" plus the "AuditFlowType" type, then restore the dump above.

DROP TABLE IF EXISTS "ChatAuditLog";
DROP TYPE IF EXISTS "AuditFlowType";
