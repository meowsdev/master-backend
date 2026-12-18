-- Phase 4: CompanyProfile + DispatchSetting + SitePage -> one "Setting" table (owner, 2026-12-19).
--
-- The three tables had the same shape: a key, a payload, who saved it and when. They are now rows of "Setting",
-- keyed 'company', 'dispatch' and 'page:<KEY>'. No money lives here: the rates stay typed columns on
-- "PlatformSetting" (AGENTS.md rule 9 point 4), which this migration does not touch.
--
-- BACK UP FIRST (nothing in here is recoverable without it):
--   pg_dump "$DATABASE_URL" -t '"CompanyProfile"' -t '"DispatchSetting"' -t '"SitePage"' \
--     -f settings_before_merge.sql
--
-- ROLLBACK (recreate the three tables, then put the rows back):
--   CREATE TABLE "CompanyProfile" ("id" TEXT PRIMARY KEY DEFAULT 'default', "name" TEXT, "tagline" TEXT,
--     "bio" TEXT, "logoUrl" TEXT, "showcase" JSONB, "updatedAt" TIMESTAMP(3) NOT NULL, "updatedById" TEXT);
--   INSERT INTO "CompanyProfile" ("id","name","tagline","bio","logoUrl","showcase","updatedAt","updatedById")
--     SELECT 'default', value->>'name', value->>'tagline', value->>'bio', value->>'logoUrl',
--            value->'showcase', "updatedAt", "updatedById" FROM "Setting" WHERE key = 'company';
--   CREATE TABLE "DispatchSetting" ("id" TEXT PRIMARY KEY DEFAULT 'default',
--     "isEnabled" BOOLEAN NOT NULL DEFAULT false, "responseRate" INTEGER NOT NULL DEFAULT 8,
--     "responseSpeed" INTEGER NOT NULL DEFAULT 5, "successScore" INTEGER NOT NULL DEFAULT 8,
--     "rating" INTEGER NOT NULL DEFAULT 6, "behaviour" INTEGER NOT NULL DEFAULT 7,
--     "level" INTEGER NOT NULL DEFAULT 4, "experience" INTEGER NOT NULL DEFAULT 3,
--     "workload" INTEGER NOT NULL DEFAULT 5, "newcomer" INTEGER NOT NULL DEFAULT 3,
--     "punctuality" INTEGER NOT NULL DEFAULT 7, "updatedAt" TIMESTAMP(3) NOT NULL, "updatedById" TEXT);
--   INSERT INTO "DispatchSetting" SELECT 'default', (value->>'isEnabled')::boolean,
--     (value->'weights'->>'responseRate')::int, (value->'weights'->>'responseSpeed')::int,
--     (value->'weights'->>'successScore')::int, (value->'weights'->>'rating')::int,
--     (value->'weights'->>'behaviour')::int, (value->'weights'->>'level')::int,
--     (value->'weights'->>'experience')::int, (value->'weights'->>'workload')::int,
--     (value->'weights'->>'newcomer')::int, (value->'weights'->>'punctuality')::int,
--     "updatedAt", "updatedById" FROM "Setting" WHERE key = 'dispatch';
--   CREATE TABLE "SitePage" ("key" VARCHAR(40) PRIMARY KEY, "title" VARCHAR(200) NOT NULL,
--     "intro" TEXT NOT NULL DEFAULT '', "sections" JSONB NOT NULL DEFAULT '[]', "contact" JSONB,
--     "updatedAt" TIMESTAMP(3) NOT NULL, "updatedById" TEXT);
--   INSERT INTO "SitePage" SELECT substring(key from 6), value->>'title', value->>'intro',
--     COALESCE(value->'sections', '[]'::jsonb),
--     CASE WHEN value->'contact' = 'null'::jsonb THEN NULL ELSE value->'contact' END,
--     "updatedAt", "updatedById" FROM "Setting" WHERE key LIKE 'page:%';
--   DROP TABLE "Setting";

-- 1. The new table.
CREATE TABLE "Setting" (
    "key" VARCHAR(60) NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,
    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

-- 2. Refuse to go on if a singleton ever grew a second row: those rows have nowhere to go, and rule 9 point 5
--    says no data is ever lost, even data nothing reads.
DO $$
DECLARE extra INTEGER;
BEGIN
    SELECT (SELECT count(*) FROM "CompanyProfile" WHERE "id" <> 'default')
         + (SELECT count(*) FROM "DispatchSetting" WHERE "id" <> 'default') INTO extra;
    IF extra > 0 THEN
        RAISE EXCEPTION 'Settings merge stopped: % singleton row(s) are not id=default. Nothing has been changed.', extra;
    END IF;
END $$;

-- 3. Carry the rows across.
INSERT INTO "Setting" ("key", "value", "updatedAt", "updatedById")
SELECT 'company',
       jsonb_strip_nulls(jsonb_build_object(
           'name', "name", 'tagline', "tagline", 'bio', "bio", 'logoUrl', "logoUrl"
       )) || CASE WHEN "showcase" IS NULL THEN '{}'::jsonb
                  ELSE jsonb_build_object('showcase', "showcase") END,
       "updatedAt", "updatedById"
FROM "CompanyProfile" WHERE "id" = 'default';

INSERT INTO "Setting" ("key", "value", "updatedAt", "updatedById")
SELECT 'dispatch',
       jsonb_build_object(
           'isEnabled', "isEnabled",
           'weights', jsonb_build_object(
               'responseRate', "responseRate", 'responseSpeed', "responseSpeed",
               'successScore', "successScore", 'rating', "rating", 'behaviour', "behaviour",
               'level', "level", 'experience', "experience", 'workload', "workload",
               'newcomer', "newcomer", 'punctuality', "punctuality"
           )
       ),
       "updatedAt", "updatedById"
FROM "DispatchSetting" WHERE "id" = 'default';

INSERT INTO "Setting" ("key", "value", "updatedAt", "updatedById")
SELECT 'page:' || "key",
       jsonb_build_object(
           'title', "title", 'intro', "intro", 'sections', "sections", 'contact', "contact"
       ),
       "updatedAt", "updatedById"
FROM "SitePage";

-- 4. Prove every row arrived before anything is dropped.
DO $$
DECLARE missing INTEGER;
BEGIN
    SELECT (SELECT count(*) FROM "CompanyProfile" WHERE "id" = 'default')
             - (SELECT count(*) FROM "Setting" WHERE "key" = 'company')
         + (SELECT count(*) FROM "DispatchSetting" WHERE "id" = 'default')
             - (SELECT count(*) FROM "Setting" WHERE "key" = 'dispatch')
         + (SELECT count(*) FROM "SitePage")
             - (SELECT count(*) FROM "Setting" WHERE "key" LIKE 'page:%') INTO missing;
    IF missing <> 0 THEN
        RAISE EXCEPTION 'Settings backfill incomplete: % row(s) did not copy. Nothing has been dropped.', missing;
    END IF;
END $$;

-- 5. The old tables.
DROP TABLE "CompanyProfile";
DROP TABLE "DispatchSetting";
DROP TABLE "SitePage";
