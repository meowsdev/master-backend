-- Provider-side Block / Ban (owner, 2026-12-09): blocking or banning a provider closes only their provider side; the
-- same number stays a customer with full access. ACTIVE for every existing provider, so nothing changes for them.
-- Rollback:
--   ALTER TABLE "ProviderProfile" DROP COLUMN "providerStatus";
ALTER TABLE "ProviderProfile" ADD COLUMN "providerStatus" "UserStatus" NOT NULL DEFAULT 'ACTIVE';
