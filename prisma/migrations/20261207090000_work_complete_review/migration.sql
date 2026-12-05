-- Work Complete (cash) goes to an admin for review like hold / cancel: the bill and tip it was sent with, and the
-- admin's "wrong info" flag. Additive only: nullable / defaulted columns, existing rows unchanged.
ALTER TABLE "OrderStatusRequest" ADD COLUMN "billAmount" DECIMAL(10,2);
ALTER TABLE "OrderStatusRequest" ADD COLUMN "tipAmount" DECIMAL(10,2);
ALTER TABLE "OrderStatusRequest" ADD COLUMN "flaggedWrongInfo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "wrongInfoWarnings" INTEGER NOT NULL DEFAULT 0;
