-- Company profile showcase: the admin-edited sections of the Support drawer (numbers, why choose us, how it works,
-- customer stories, app download, hotline). Additive only: one nullable column; null = the drawer as before.
-- Rollback: deploy the previous code; the column can stay (nothing reads it), or drop it with
--   ALTER TABLE "CompanyProfile" DROP COLUMN "showcase";
ALTER TABLE "CompanyProfile" ADD COLUMN "showcase" JSONB;
