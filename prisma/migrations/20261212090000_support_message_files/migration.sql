-- Support chat: voice messages, photos and PDF files. Both columns are additive; old rows become TEXT.
-- Rollback: ALTER TABLE "SupportMessage" DROP COLUMN "fileUrl", DROP COLUMN "type";
ALTER TABLE "SupportMessage" ADD COLUMN "type" VARCHAR(10) NOT NULL DEFAULT 'TEXT';
ALTER TABLE "SupportMessage" ADD COLUMN "fileUrl" VARCHAR(300);
