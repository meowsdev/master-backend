-- Phase 4: ServiceGroup folded into ServiceCategory; the two catalog levels become one table (owner, 2026-12-19).
--
-- Ten of ServiceGroup's twelve columns already existed on ServiceCategory with the same meaning (kind, name,
-- slug, iconUrl, sortOrder, isActive, isDeleted, deletedAt, createdAt, updatedAt). Only nameBn was missing, and
-- it is added here. A new "level" column says which level a row is: TOP_CATEGORY (the chip in the top bar) or
-- MAIN_SERVICE (a bookable main service with its own chat).
--
-- "level", not "has a parent", is what tells them apart: a main service an admin has not placed in a chip yet
-- also has no parent. Existing rows are all main services, so the column defaults to MAIN_SERVICE and every
-- existing row keeps its meaning without being touched.
--
-- EVERY GROUP KEEPS ITS id. "ServiceCategory"."groupId" therefore still points at the same thing afterwards and
-- not one of its values is rewritten; the foreign key simply moves from "ServiceGroup" to "ServiceCategory".
-- The API did not change: the field is still `groupId` and the relation is still `group`, so master-web needs no
-- change.
--
-- BACK UP FIRST:
--   pg_dump "$DATABASE_URL" -t '"ServiceGroup"' -t '"ServiceCategory"' -f catalog_before_merge.sql
--
-- ROLLBACK: restore both tables from that dump. Reversible without it too:
--   CREATE TABLE "ServiceGroup" (... as it was ...);
--   INSERT INTO "ServiceGroup" ("id","kind","name","nameBn","slug","iconUrl","sortOrder","isActive","isDeleted",
--       "deletedAt","createdAt","updatedAt")
--     SELECT "id","kind","name","nameBn","slug","iconUrl","sortOrder","isActive","isDeleted","deletedAt",
--       "createdAt","updatedAt" FROM "ServiceCategory" WHERE "level" = 'TOP_CATEGORY';
--   DELETE FROM "ServiceCategory" WHERE "level" = 'TOP_CATEGORY';
--   ALTER TABLE "ServiceCategory" DROP CONSTRAINT "ServiceCategory_groupId_fkey";
--   ALTER TABLE "ServiceCategory" ADD CONSTRAINT "ServiceCategory_groupId_fkey"
--     FOREIGN KEY ("groupId") REFERENCES "ServiceGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
--   ALTER TABLE "ServiceCategory" DROP COLUMN "level", DROP COLUMN "nameBn";

-- 1. Nothing may move until it is certain no chip's name or slug is already a main service's: both columns are
--    unique across the table they are about to share, and a clash would lose a row.
DO $$
DECLARE clashes INTEGER;
BEGIN
    SELECT count(*) INTO clashes
    FROM "ServiceGroup" g
    WHERE EXISTS (SELECT 1 FROM "ServiceCategory" c WHERE c."name" = g."name" OR c."slug" = g."slug");
    IF clashes > 0 THEN
        RAISE EXCEPTION 'Catalog merge stopped: % category name(s) or slug(s) are already used by a main service. Rename them first; nothing has been changed.', clashes;
    END IF;
END $$;

-- 2. The new columns.
CREATE TYPE "CatalogLevel" AS ENUM ('TOP_CATEGORY', 'MAIN_SERVICE');
ALTER TABLE "ServiceCategory" ADD COLUMN "level" "CatalogLevel" NOT NULL DEFAULT 'MAIN_SERVICE';
ALTER TABLE "ServiceCategory" ADD COLUMN "nameBn" VARCHAR(150);

-- 3. The foreign key has to go before the chips arrive, because the chips themselves are about to become rows of
--    this table and the key cannot point at two tables at once.
ALTER TABLE "ServiceCategory" DROP CONSTRAINT "ServiceCategory_groupId_fkey";

-- 4. The chips become rows, each keeping its own id. Columns ServiceGroup never had take this table's defaults
--    (basePrice 0, isFixedPrice false, the empty text arrays): nothing reads them on a chip.
INSERT INTO "ServiceCategory" ("id", "level", "kind", "name", "nameBn", "slug", "iconUrl", "sortOrder",
    "isActive", "isDeleted", "deletedAt", "createdAt", "updatedAt")
SELECT "id", 'TOP_CATEGORY', "kind", "name", "nameBn", "slug", "iconUrl", "sortOrder",
    "isActive", "isDeleted", "deletedAt", "createdAt", "updatedAt"
FROM "ServiceGroup";

-- 5. Prove every chip arrived, and that every main service still finds its chip, before anything is dropped.
DO $$
DECLARE missing INTEGER; orphans INTEGER;
BEGIN
    SELECT (SELECT count(*) FROM "ServiceGroup")
         - (SELECT count(*) FROM "ServiceCategory" WHERE "level" = 'TOP_CATEGORY') INTO missing;
    IF missing <> 0 THEN
        RAISE EXCEPTION 'Catalog backfill incomplete: % chip(s) did not copy. Nothing has been dropped.', missing;
    END IF;
    SELECT count(*) INTO orphans
    FROM "ServiceCategory" c
    WHERE c."groupId" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "ServiceCategory" p WHERE p."id" = c."groupId");
    IF orphans > 0 THEN
        RAISE EXCEPTION 'Catalog merge stopped: % main service(s) point at a chip that did not copy. Nothing has been dropped.', orphans;
    END IF;
END $$;

-- 6. The key now points inside this table.
ALTER TABLE "ServiceCategory" ADD CONSTRAINT "ServiceCategory_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "ServiceCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

DROP TABLE "ServiceGroup";
