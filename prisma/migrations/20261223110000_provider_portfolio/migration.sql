-- Digital Service, phase 2 (owner, 2026-12-12; docs/digital-service.md).
-- A digital provider's verification asks for work links and a CV instead of work areas. Three columns on
-- ProviderProfile hold them; every existing row gets an empty list and no CV, and no Home & Field code reads them.
-- Rollback:
--   ALTER TABLE "ProviderProfile" DROP COLUMN "portfolioLinks", DROP COLUMN "cvLink", DROP COLUMN "cvFileKey";
ALTER TABLE "ProviderProfile"
  ADD COLUMN "portfolioLinks" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "cvLink" TEXT,
  ADD COLUMN "cvFileKey" VARCHAR(120);
