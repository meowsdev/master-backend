-- Online payments through the gateway (SSLCommerz): one row per attempt, PAID only after the gateway's
-- validation call confirms the money arrived.
CREATE TABLE "GatewayPayment" (
    "id" TEXT NOT NULL,
    "purpose" VARCHAR(24) NOT NULL DEFAULT 'ORDER_ADVANCE',
    "status" VARCHAR(12) NOT NULL DEFAULT 'INITIATED',
    "provider" VARCHAR(20) NOT NULL DEFAULT 'SSLCOMMERZ',
    "tranId" VARCHAR(40) NOT NULL,
    "payerId" TEXT NOT NULL,
    "orderId" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "valId" VARCHAR(60),
    "cardType" VARCHAR(40),
    "bankTranId" VARCHAR(60),
    "failReason" VARCHAR(300),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GatewayPayment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GatewayPayment_tranId_key" ON "GatewayPayment"("tranId");
CREATE INDEX "GatewayPayment_status_createdAt_idx" ON "GatewayPayment"("status", "createdAt");
CREATE INDEX "GatewayPayment_payerId_status_idx" ON "GatewayPayment"("payerId", "status");
CREATE INDEX "GatewayPayment_orderId_idx" ON "GatewayPayment"("orderId");

ALTER TABLE "GatewayPayment" ADD CONSTRAINT "GatewayPayment_payerId_fkey" FOREIGN KEY ("payerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GatewayPayment" ADD CONSTRAINT "GatewayPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
