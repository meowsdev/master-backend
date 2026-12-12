-- Digital Service, phase 1b (owner, 2026-12-12; docs/digital-service.md).
-- The category chips (ServiceGroup) belong to a tab too: a chip made while the Digital tab is open is a digital
-- chip, and a main service created under it takes the same kind. Every chip that exists today becomes HOME, so the
-- Home & Field tab shows exactly the chips it shows now.
-- Rollback:
--   ALTER TABLE "ServiceGroup" DROP COLUMN "kind";
ALTER TABLE "ServiceGroup" ADD COLUMN "kind" "ServiceKind" NOT NULL DEFAULT 'HOME';
