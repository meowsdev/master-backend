-- AlterTable
ALTER TABLE "PlatformSetting" ADD COLUMN     "orderConfirmNotice" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "pricePendingAdvance" INTEGER NOT NULL DEFAULT 300,
ADD COLUMN     "pricePendingAdvanceMax" INTEGER NOT NULL DEFAULT 3000;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "noticeAgreedAt" TIMESTAMP(3);
