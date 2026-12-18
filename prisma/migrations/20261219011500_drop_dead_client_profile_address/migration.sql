-- Drops "ClientProfile"."address": a dead column (owner, 2026-12-19).
--
-- Nothing in the app ever wrote it -- not a create, not an update, not a seed -- so every row holds NULL. It was
-- read in exactly one place, the /me answer's clientProfile, and no screen in master-web reads it from there
-- (RoleProfile has an index signature, so the typechecker never named it either).
--
-- A client's real address is "UserAddress" (several per client, with a default and map coordinates), and the
-- address on an order is "OrderBookingDetail"."addressDetail", which is what the quotation PDF prints. This
-- column was a third, empty place for the same thing.
--
-- BACK UP FIRST (it costs nothing and it is the only copy):
--   pg_dump "$DATABASE_URL" -t '"ClientProfile"' -f client_profile_before_address_drop.sql
--
-- ROLLBACK:
--   ALTER TABLE "ClientProfile" ADD COLUMN "address" TEXT;
--   (and restore the values from the dump, if the guard below ever finds any)

-- Prove it really is empty before dropping it. If even one row has an address, this stops and nothing is lost:
-- that address would have to be moved into "UserAddress" first.
DO $$
DECLARE filled INTEGER;
BEGIN
    SELECT count(*) INTO filled FROM "ClientProfile" WHERE "address" IS NOT NULL AND btrim("address") <> '';
    IF filled > 0 THEN
        RAISE EXCEPTION 'ClientProfile.address is not empty: % row(s) hold an address. Move them into UserAddress first; nothing has been dropped.', filled;
    END IF;
END $$;

ALTER TABLE "ClientProfile" DROP COLUMN "address";
