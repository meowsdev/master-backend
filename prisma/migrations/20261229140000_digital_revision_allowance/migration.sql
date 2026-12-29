-- How many free revisions a digital order includes (owner, 2026-12-29): the package option carries it
-- (Basic / Standard 3, Premium 6), the order keeps its own copy from the moment it is placed, and a
-- counselor may raise that copy for one order to settle a disagreement.
--
-- Additive and safe: two nullable columns, nothing is read, written or removed, so no pg_dump is needed
-- before it. NULL means "the platform default" (3 on a digital order), so every row that exists today, and
-- every older client, behaves exactly as it does now. Home & Field orders never read either column.
--
-- Rollback: ALTER TABLE "Order" DROP COLUMN "revisionAllowance";
--           ALTER TABLE "ServiceVariant" DROP COLUMN "freeRevisions";
--           (and deploy the backend and web of the version before this one, which never send the fields)
ALTER TABLE "ServiceVariant" ADD COLUMN "freeRevisions" INTEGER;
ALTER TABLE "Order" ADD COLUMN "revisionAllowance" INTEGER;
