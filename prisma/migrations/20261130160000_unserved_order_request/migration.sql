-- Orders no provider could take (nobody covers that area for that service yet), kept for staff to follow up.
-- Additive only: a new table, nothing existing is touched.
CREATE TABLE "UnservedOrderRequest" (
    "id" TEXT NOT NULL,
    "customerUserId" TEXT NOT NULL,
    "categoryId" TEXT,
    "serviceId" TEXT,
    "serviceName" TEXT NOT NULL,
    "districtId" INTEGER NOT NULL,
    "upazilaId" INTEGER NOT NULL,
    "addressDetail" TEXT,
    "scheduledDate" TIMESTAMP(3),
    "timeSlot" TEXT,
    "description" TEXT,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "totalAmount" DECIMAL(10,2),
    "createdByRole" TEXT NOT NULL,
    "createdById" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "adminNote" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnservedOrderRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "UnservedOrderRequest_status_createdAt_idx" ON "UnservedOrderRequest"("status", "createdAt");
CREATE INDEX "UnservedOrderRequest_districtId_upazilaId_idx" ON "UnservedOrderRequest"("districtId", "upazilaId");

-- Rollback (remove the code first, then):
--   DROP TABLE "UnservedOrderRequest";
