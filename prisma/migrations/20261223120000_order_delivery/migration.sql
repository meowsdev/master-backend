-- Digital Service, phase 4 (owner, 2026-12-12; docs/digital-service.md).
-- A digital order's finished work is handed over as a link (drive / document / repository). One new table holds the
-- links of one order; nothing is added to "Order" and no Home & Field code reads this table, so existing orders and
-- clients behave exactly as before.
-- Rollback:
--   DROP TABLE "OrderDelivery";
CREATE TABLE "OrderDelivery" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "link" VARCHAR(500) NOT NULL,
    "note" VARCHAR(500),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderDelivery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderDelivery_orderId_idx" ON "OrderDelivery"("orderId");

ALTER TABLE "OrderDelivery" ADD CONSTRAINT "OrderDelivery_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
