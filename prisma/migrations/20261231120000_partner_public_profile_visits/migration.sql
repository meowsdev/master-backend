-- Partner profile marketing, phase 1 (owner, 2026-12-31): the public profile link and what it brings in.
--
-- WHAT THIS CHANGES
--   1. PartnerProfile gains one nullable column, "shareCode": the code in supeer.app/r/<code>. Nullable on
--      purpose, so not one existing row is rewritten; a partner is given a code the first time they ask for
--      their link. The unique index allows many NULLs in Postgres, so partners without one do not collide.
--   2. Two new tables, "ProfileVisit" and "ProfileVisitDaily". Nothing reads them yet except the partner's own
--      marketing numbers, and nothing writes to any existing table because of them.
--
-- WHAT COULD BREAK
--   Nothing that is running today. No column is dropped, renamed or retyped, no row is moved, and no existing
--   query changes meaning: every addition is new and optional. Deploy order does not matter, though the
--   backend still goes first as always.
--
-- WHAT IS DELIBERATELY NOT HERE
--   A visit never touches PartnerDispatchStats or PartnerProfile.level. Clicks can be bought; who gets an
--   order must not be for sale (owner, 2026-12-31).
--
-- HOW TO ROLL IT BACK
--   The raw visits are a 90-day log and the daily rows are their totals; neither holds money or an order, so
--   losing them loses only marketing history. Dump them first all the same:
--     pg_dump --data-only -t '"ProfileVisit"' -t '"ProfileVisitDaily"' <db> > profile-visits-backup.sql
--     pg_dump --data-only -t '"PartnerProfile"' <db> > partner-profile-backup.sql
--   Then:
--     DROP TABLE "ProfileVisitDaily";
--     DROP TABLE "ProfileVisit";
--     DROP INDEX "PartnerProfile_shareCode_key";
--     ALTER TABLE "PartnerProfile" DROP COLUMN "shareCode";

ALTER TABLE "PartnerProfile" ADD COLUMN "shareCode" VARCHAR(12);

CREATE UNIQUE INDEX "PartnerProfile_shareCode_key" ON "PartnerProfile"("shareCode");

CREATE TABLE "ProfileVisit" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "visitorKey" VARCHAR(64) NOT NULL,
    "source" VARCHAR(20) NOT NULL DEFAULT 'direct',
    "clickedAt" TIMESTAMP(3),
    "arrivedAt" TIMESTAMP(3),
    "viewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfileVisit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProfileVisit_partnerId_createdAt_idx" ON "ProfileVisit"("partnerId", "createdAt");

CREATE INDEX "ProfileVisit_createdAt_idx" ON "ProfileVisit"("createdAt");

CREATE TABLE "ProfileVisitDaily" (
    "partnerId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "arrivals" INTEGER NOT NULL DEFAULT 0,
    "views" INTEGER NOT NULL DEFAULT 0,
    "visitors" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProfileVisitDaily_pkey" PRIMARY KEY ("partnerId","day")
);

ALTER TABLE "ProfileVisit" ADD CONSTRAINT "ProfileVisit_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProfileVisitDaily" ADD CONSTRAINT "ProfileVisitDaily_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
