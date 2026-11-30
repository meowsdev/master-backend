-- The company's public profile (logo, name, tagline, about), shown to members in their Support chat.
-- Additive only: a new table, nothing existing is touched.
CREATE TABLE "CompanyProfile" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT,
    "tagline" TEXT,
    "bio" TEXT,
    "logoUrl" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "CompanyProfile_pkey" PRIMARY KEY ("id")
);

-- Rollback (remove the code first, then):
--   DROP TABLE "CompanyProfile";
