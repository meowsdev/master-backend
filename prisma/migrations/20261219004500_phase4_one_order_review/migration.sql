-- Phase 4: PartnerReview + ClientRating -> one "OrderReview", told apart by "side" (owner, 2026-12-19).
--
-- The same thing from two sides: the client's review of the partner (side OF_PARTNER) and the partner side's
-- rating of the client (OF_CLIENT). Same shape, same lifetime -- neither is published until the other arrives or
-- 72 hours pass -- so they are one table. Column names: PartnerReview."clientRating" and ClientRating."rating"
-- both become "rating"; "reviewComment" and "comment" both become "comment". Nothing is dropped:
-- "partnerRating" is carried across even though nothing reads it, because the review form still sends it
-- (AGENTS.md rule 9 point 5).
--
-- The API did NOT change: an order still answers with a `partnerReview` object and a `clientRating` object under
-- their old field names (src/modules/partner-review/order-review.ts). master-web needs no change.
--
-- BACK UP FIRST:
--   pg_dump "$DATABASE_URL" -t '"PartnerReview"' -t '"ClientRating"' -f reviews_before_merge.sql
--
-- ROLLBACK: restore those two tables from the dump, then DROP TABLE "OrderReview". Reversible without it too --
-- every column maps one to one:
--   INSERT INTO "PartnerReview" ("id","orderId","partnerId","clientId","clientRating","partnerRating",
--       "reviewComment","continueWithPartner","isPublic","moderationStatus","status","publishedAt","createdAt","updatedAt")
--     SELECT "id","orderId","partnerId","clientId","rating","partnerRating","comment","continueWithPartner",
--       "isPublic","moderationStatus","status","publishedAt","createdAt","updatedAt"
--     FROM "OrderReview" WHERE "side" = 'OF_PARTNER';
--   INSERT INTO "ClientRating" ("id","orderId","clientId","ratedById","rating","comment","createdAt","publishedAt")
--     SELECT "id","orderId","clientId","ratedById","rating","comment","createdAt","publishedAt"
--     FROM "OrderReview" WHERE "side" = 'OF_CLIENT';
--   DROP TABLE "OrderReview";

-- CreateEnum
CREATE TYPE "ReviewSide" AS ENUM ('OF_PARTNER', 'OF_CLIENT');

-- CreateTable
CREATE TABLE "OrderReview" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "side" "ReviewSide" NOT NULL,
    "partnerId" TEXT,
    "clientId" TEXT NOT NULL,
    "ratedById" TEXT,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "partnerRating" INTEGER,
    "continueWithPartner" BOOLEAN NOT NULL DEFAULT false,
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "moderationStatus" "ModerationStatus" NOT NULL DEFAULT 'PENDING',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrderReview_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderReview_orderId_side_key" ON "OrderReview"("orderId", "side");
CREATE INDEX "OrderReview_partnerId_idx" ON "OrderReview"("partnerId");
CREATE INDEX "OrderReview_clientId_idx" ON "OrderReview"("clientId");

ALTER TABLE "OrderReview" ADD CONSTRAINT "OrderReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderReview" ADD CONSTRAINT "OrderReview_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderReview" ADD CONSTRAINT "OrderReview_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Carry the rows across. Each keeps its own id, so a review's id in a log or a link still finds it.
INSERT INTO "OrderReview" ("id", "orderId", "side", "partnerId", "clientId", "rating", "comment",
    "partnerRating", "continueWithPartner", "isPublic", "moderationStatus", "status", "publishedAt",
    "createdAt", "updatedAt")
SELECT "id", "orderId", 'OF_PARTNER', "partnerId", "clientId", "clientRating", "reviewComment",
    "partnerRating", "continueWithPartner", "isPublic", "moderationStatus", "status", "publishedAt",
    "createdAt", "updatedAt"
FROM "PartnerReview";

INSERT INTO "OrderReview" ("id", "orderId", "side", "clientId", "ratedById", "rating", "comment",
    "publishedAt", "createdAt", "updatedAt")
SELECT "id", "orderId", 'OF_CLIENT', "clientId", "ratedById", "rating", "comment",
    "publishedAt", "createdAt", "createdAt"
FROM "ClientRating";

-- Prove every row arrived before anything is dropped.
DO $$
DECLARE missing INTEGER;
BEGIN
    SELECT (SELECT count(*) FROM "PartnerReview")
             - (SELECT count(*) FROM "OrderReview" WHERE "side" = 'OF_PARTNER')
         + (SELECT count(*) FROM "ClientRating")
             - (SELECT count(*) FROM "OrderReview" WHERE "side" = 'OF_CLIENT') INTO missing;
    IF missing <> 0 THEN
        RAISE EXCEPTION 'Review backfill incomplete: % row(s) did not copy. Nothing has been dropped.', missing;
    END IF;
END $$;

DROP TABLE "PartnerReview";
DROP TABLE "ClientRating";
