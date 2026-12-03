-- On-time service: the arrival / work deadlines of an order, time extensions, and a punctuality ranking factor.
-- Additive only: new nullable or defaulted columns and one new table. Nothing is dropped or renamed.

-- Orders that exist now are not timed (they were taken without deadlines, so they must never show late):
-- the column is added with false for every existing row, then new orders default to true.
ALTER TABLE "Order" ADD COLUMN "isTimed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Order" ALTER COLUMN "isTimed" SET DEFAULT true;

ALTER TABLE "Order" ADD COLUMN "arrivedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "workMinutes" INTEGER;
ALTER TABLE "Order" ADD COLUMN "arrivalShiftMin" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "workShiftMin" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "arrivalDisputedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "arrivalDisputeConfirmed" BOOLEAN;

CREATE TYPE "TimeExtensionKind" AS ENUM ('ARRIVAL', 'WORK');
CREATE TYPE "TimeExtensionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'AUTO_ACCEPTED');

CREATE TABLE "OrderTimeExtension" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" "TimeExtensionKind" NOT NULL,
    "minutes" INTEGER NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "status" "TimeExtensionStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "requestedByName" VARCHAR(120),
    "respondedById" TEXT,
    "respondedAt" TIMESTAMP(3),
    "autoAcceptAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderTimeExtension_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderTimeExtension_orderId_idx" ON "OrderTimeExtension"("orderId");
CREATE INDEX "OrderTimeExtension_status_autoAcceptAt_idx" ON "OrderTimeExtension"("status", "autoAcceptAt");

ALTER TABLE "OrderTimeExtension" ADD CONSTRAINT "OrderTimeExtension_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Dispatch ranking: the punctuality factor's weight, and each provider's stored punctuality (null = no data yet).
ALTER TABLE "DispatchSetting" ADD COLUMN "punctuality" INTEGER NOT NULL DEFAULT 7;
ALTER TABLE "ProviderDispatchStats" ADD COLUMN "punctuality" INTEGER;
