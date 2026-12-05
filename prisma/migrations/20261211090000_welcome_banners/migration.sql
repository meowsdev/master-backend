-- Slides of the logged-out welcome banner (admin uploads). Additive only.
-- Rollback: DROP TABLE "WelcomeBanner";

-- CreateTable
CREATE TABLE "WelcomeBanner" (
    "id" TEXT NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "url" VARCHAR(255) NOT NULL,
    "coverUrl" VARCHAR(255),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WelcomeBanner_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WelcomeBanner_createdAt_idx" ON "WelcomeBanner"("createdAt");
