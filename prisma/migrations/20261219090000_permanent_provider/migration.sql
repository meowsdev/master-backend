-- Company-employee ("Permanent") providers (owner, 2026-12-09; docs/permanent-providers.md).
-- Two flags on the provider profile, both off for every existing provider, so nothing changes for them.
-- Rollback:
--   ALTER TABLE "ProviderProfile" DROP COLUMN "isCompanyEmployee";
--   ALTER TABLE "ProviderProfile" DROP COLUMN "isAutoVerified";
ALTER TABLE "ProviderProfile" ADD COLUMN "isCompanyEmployee" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ProviderProfile" ADD COLUMN "isAutoVerified" BOOLEAN NOT NULL DEFAULT false;
