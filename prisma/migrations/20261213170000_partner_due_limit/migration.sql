-- AlterTable
ALTER TABLE "PartnerProfile" ADD COLUMN     "dueLimit" INTEGER;

-- AlterTable
ALTER TABLE "PlatformSetting" ADD COLUMN     "partnerDueLimit" INTEGER NOT NULL DEFAULT 2400;
