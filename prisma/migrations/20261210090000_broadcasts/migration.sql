-- Admin broadcasts: one message to many customers / providers / technicians, now or scheduled. Additive only.
-- Rollback: DROP TABLE "Broadcast";

-- CreateTable
CREATE TABLE "Broadcast" (
    "id" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "audienceRole" VARCHAR(20) NOT NULL,
    "verification" VARCHAR(20) NOT NULL DEFAULT 'ALL',
    "pickMode" VARCHAR(20) NOT NULL DEFAULT 'ALL',
    "topN" INTEGER,
    "includeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excludeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "viaApp" BOOLEAN NOT NULL DEFAULT true,
    "viaSms" BOOLEAN NOT NULL DEFAULT false,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'SCHEDULED',
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "appSent" INTEGER NOT NULL DEFAULT 0,
    "smsStatus" VARCHAR(20) NOT NULL DEFAULT 'NONE',
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Broadcast_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Broadcast_status_scheduledAt_idx" ON "Broadcast"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "Broadcast_createdAt_idx" ON "Broadcast"("createdAt");

-- AddForeignKey
ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
