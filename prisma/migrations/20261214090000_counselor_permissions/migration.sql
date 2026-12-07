-- Counselor permissions (admin switches for the whole COUNSELOR role). One new column with a default; nothing
-- existing changes, and every switch starts off (counselors keep exactly what they had).
-- Rollback: ALTER TABLE "PlatformSetting" DROP COLUMN "counselorPermissions";
ALTER TABLE "PlatformSetting" ADD COLUMN "counselorPermissions" JSONB NOT NULL DEFAULT '{}';
