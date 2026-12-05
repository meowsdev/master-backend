-- The Custom order card's background colour, per main service (#RRGGBB; null = white).
-- Rollback:
--   ALTER TABLE "ServiceCategory" DROP COLUMN "customCardColor";
ALTER TABLE "ServiceCategory" ADD COLUMN "customCardColor" VARCHAR(7);
