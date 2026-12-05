-- SMS gateway audit log (docs/sms-gateway.md). A new table only; nothing existing changes.
-- Rollback: DROP TABLE "SmsLog";
CREATE TABLE "SmsLog" (
    "id" TEXT NOT NULL,
    "purpose" VARCHAR(30) NOT NULL,
    "toNumber" VARCHAR(20) NOT NULL,
    "text" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "account" VARCHAR(1),
    "isFallback" BOOLEAN NOT NULL DEFAULT false,
    "segments" INTEGER NOT NULL DEFAULT 1,
    "isUnicode" BOOLEAN NOT NULL DEFAULT false,
    "gatewayStatus" INTEGER,
    "gatewayMessageId" VARCHAR(50),
    "reason" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmsLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SmsLog_toNumber_createdAt_idx" ON "SmsLog"("toNumber", "createdAt");
CREATE INDEX "SmsLog_purpose_createdAt_idx" ON "SmsLog"("purpose", "createdAt");
CREATE INDEX "SmsLog_status_createdAt_idx" ON "SmsLog"("status", "createdAt");
