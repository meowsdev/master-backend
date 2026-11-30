-- Store reviews (Google Play / App Store) an admin adds to the company profile, shown to members in Support.
-- Additive only: a new table, nothing existing is touched.
CREATE TABLE "CompanyReview" (
    "id" TEXT NOT NULL,
    "reviewerName" TEXT NOT NULL,
    "reviewerPhotoUrl" TEXT,
    "rating" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,

    CONSTRAINT "CompanyReview_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CompanyReview_reviewedAt_idx" ON "CompanyReview"("reviewedAt");

-- Rollback (remove the code first, then):
--   DROP TABLE "CompanyReview";
