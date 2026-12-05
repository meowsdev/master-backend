-- Per-person unread in chats: how far each person has read each chat tab.

-- CreateTable
CREATE TABLE "ChatReadMark" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "orderKey" TEXT NOT NULL DEFAULT '',
    "lastReadAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatReadMark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChatReadMark_sessionId_idx" ON "ChatReadMark"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatReadMark_userId_sessionId_orderKey_key" ON "ChatReadMark"("userId", "sessionId", "orderKey");

-- AddForeignKey
ALTER TABLE "ChatReadMark" ADD CONSTRAINT "ChatReadMark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReadMark" ADD CONSTRAINT "ChatReadMark_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: everything sent before this release counts as read for everyone in the chat (customer, the order's
-- provider and technician, everyone who joined it), so the new unread badges start from zero. Times are stored in UTC
-- like everything Prisma writes; the database's own time zone may be local (Asia/Dhaka).
INSERT INTO "ChatReadMark" ("id", "userId", "sessionId", "orderKey", "lastReadAt", "updatedAt")
SELECT gen_random_uuid()::text, members."userId", members."sessionId", members."orderKey", (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'), (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
FROM (
    SELECT s."customerId" AS "userId", t."sessionId", t."orderKey"
    FROM (SELECT DISTINCT "sessionId", COALESCE("orderId", '') AS "orderKey" FROM "Message") t
    JOIN "ChatSession" s ON s."id" = t."sessionId"
    UNION
    SELECT pp."userId", t."sessionId", t."orderKey"
    FROM (SELECT DISTINCT "sessionId", "orderId" AS "orderKey" FROM "Message" WHERE "orderId" IS NOT NULL) t
    JOIN "Order" o ON o."id" = t."orderKey"
    JOIN "ProviderProfile" pp ON pp."id" = o."providerId"
    UNION
    SELECT tp."userId", t."sessionId", t."orderKey"
    FROM (SELECT DISTINCT "sessionId", "orderId" AS "orderKey" FROM "Message" WHERE "orderId" IS NOT NULL) t
    JOIN "Order" o ON o."id" = t."orderKey"
    JOIN "TechnicianProfile" tp ON tp."id" = o."technicianId"
    UNION
    SELECT p."userId", t."sessionId", t."orderKey"
    FROM (SELECT DISTINCT "sessionId", COALESCE("orderId", '') AS "orderKey" FROM "Message") t
    JOIN "ChatParticipant" p ON p."sessionId" = t."sessionId"
) members
ON CONFLICT ("userId", "sessionId", "orderKey") DO NOTHING;
