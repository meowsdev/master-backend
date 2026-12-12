-- Digital Service, phase 1 (owner, 2026-12-12; docs/digital-service.md).
-- One enum in three places, every column defaulting to HOME, so every category, every running order and every
-- provider that exists today keeps behaving exactly as it does now. Nothing is dropped or renamed.
-- An order carries its own copy: moving a category between the two tabs must never change a running order.
-- Rollback:
--   ALTER TABLE "ServiceCategory" DROP COLUMN "kind";
--   ALTER TABLE "Order" DROP COLUMN "serviceKind";
--   ALTER TABLE "ProviderProfile" DROP COLUMN "kind";
--   DROP TYPE "ServiceKind";
CREATE TYPE "ServiceKind" AS ENUM ('HOME', 'DIGITAL');
ALTER TABLE "ServiceCategory" ADD COLUMN "kind" "ServiceKind" NOT NULL DEFAULT 'HOME';
ALTER TABLE "Order" ADD COLUMN "serviceKind" "ServiceKind" NOT NULL DEFAULT 'HOME';
ALTER TABLE "ProviderProfile" ADD COLUMN "kind" "ServiceKind" NOT NULL DEFAULT 'HOME';
