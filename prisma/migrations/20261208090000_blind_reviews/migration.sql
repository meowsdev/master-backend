-- Double-blind order reviews: each side's review stays hidden from the other until both reviewed or 72 hours after
-- completion; then both are published and the order takes no more reviews. Additive: nullable columns only.
ALTER TABLE "ProviderReview" ADD COLUMN "publishedAt" TIMESTAMP(3);
ALTER TABLE "CustomerRating" ADD COLUMN "publishedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "reviewsPublishedAt" TIMESTAMP(3);

-- Every review given before this change was already public: it stays published.
UPDATE "ProviderReview" SET "publishedAt" = "createdAt" WHERE "publishedAt" IS NULL;
UPDATE "CustomerRating" SET "publishedAt" = "createdAt" WHERE "publishedAt" IS NULL;

-- Orders whose review window is already over (completed more than 72 hours ago) are closed for reviews now.
-- Times are UTC like everything Prisma writes; the database's own time zone may be local (Asia/Dhaka).
UPDATE "Order" SET "reviewsPublishedAt" = (NOW() AT TIME ZONE 'UTC')
WHERE "orderStatus" = 'COMPLETED' AND "completedAt" IS NOT NULL AND "completedAt" <= (NOW() AT TIME ZONE 'UTC') - INTERVAL '72 hours';
