-- A client's Inbox is a list of the partners they are talking to, one thread each (owner, 2026-12-31).
-- Until now a ChatSession was unique on (clientProfileId, categoryId): one chat per client per main
-- service, with every order of that service a tab inside it. That is what the whole order chat is built
-- on, so it is kept exactly as it is; this adds a second kind of row beside it.
--
-- "directPartnerId" says which kind a row is:
--   ''        the client's own chat for this main service -- every row that exists today, and the only
--             kind an order ever lives in.
--   <user id> a direct thread with that one partner, opened from the Inbox. It never holds an order.
--
-- Why a plain NOT NULL string and not a nullable foreign key: Postgres counts two NULLs as different
-- rows, so a nullable column in the unique below would have quietly dropped the "one category chat per
-- client" guarantee. With '' the old unique survives as a subset of the new one. The partner's id is
-- also written to "partnerId", which already carries the foreign key and the partnerUser relation.
--
-- No data moves and no row is removed: every existing row takes the default '' and keeps the same key
-- it has today. Nothing reads the column until the backend of this version is deployed.
--
-- Deploy order: backend first, then web and app. The code before this one never names the column and
-- behaves exactly as it does now against the new schema.
--
-- Rollback (the old unique can only come back once no client has two rows in one category, so the
-- direct threads are saved and removed first):
--   pg_dump --data-only --table='"ChatSession"' --table='"Message"' --table='"ChatParticipant"' \
--           --table='"ChatReadMark"' -f chat-direct-threads.sql "$DATABASE_URL"
--   DELETE FROM "ChatSession" WHERE "directPartnerId" <> '';   -- messages and participants cascade
--   DROP INDEX "ChatSession_clientProfileId_categoryId_directPartnerId_key";
--   CREATE UNIQUE INDEX "ChatSession_clientProfileId_categoryId_key"
--     ON "ChatSession"("clientProfileId", "categoryId");
--   ALTER TABLE "ChatSession" DROP COLUMN "directPartnerId";

ALTER TABLE "ChatSession" ADD COLUMN "directPartnerId" VARCHAR(36) NOT NULL DEFAULT '';

DROP INDEX "ChatSession_clientProfileId_categoryId_key";

CREATE UNIQUE INDEX "ChatSession_clientProfileId_categoryId_directPartnerId_key"
  ON "ChatSession"("clientProfileId", "categoryId", "directPartnerId");
