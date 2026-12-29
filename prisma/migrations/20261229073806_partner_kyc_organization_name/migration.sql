-- The company or organisation a partner owns or runs, asked on the verification form (owner, 2026-12-29).
--
-- Additive and safe: a nullable column. No row is read, written or removed, so no pg_dump is needed before it;
-- every verification already approved simply has NULL here, and nothing stops working because of that. New sends
-- must carry a name (the API refuses a send without one), which is why the column itself stays nullable.
--
-- Rollback: ALTER TABLE "PartnerKyc" DROP COLUMN "organizationName";
--           (and deploy the backend and web of the version before this one, which never send the field)
ALTER TABLE "PartnerKyc" ADD COLUMN "organizationName" VARCHAR(120);
