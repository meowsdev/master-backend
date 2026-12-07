-- Site pages (owner, 2026-12-07): About Us, Contact Us, Terms, Privacy, Refund, Delivery, written by an admin in
-- Settings. Only a new table; nothing existing changes.
-- Rollback: DROP TABLE "SitePage";
CREATE TABLE "SitePage" (
    "key" VARCHAR(40) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "intro" TEXT NOT NULL DEFAULT '',
    "sections" JSONB NOT NULL DEFAULT '[]',
    "contact" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "SitePage_pkey" PRIMARY KEY ("key")
);
