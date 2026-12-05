-- The Custom order card's two lines, per main service (null = the app's standard wording).
-- Rollback:
--   ALTER TABLE "ServiceCategory" DROP COLUMN "customCardTitle";
--   ALTER TABLE "ServiceCategory" DROP COLUMN "customCardSubtitle";
ALTER TABLE "ServiceCategory" ADD COLUMN "customCardTitle" VARCHAR(60);
ALTER TABLE "ServiceCategory" ADD COLUMN "customCardSubtitle" VARCHAR(100);
