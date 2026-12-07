-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserKind" AS ENUM ('CUSTOMER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "OrderSide" AS ENUM ('BUY', 'SELL');

-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('LIMIT', 'MARKET');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'REJECTED');

-- CreateEnum
CREATE TYPE "BalanceBucket" AS ENUM ('AVAILABLE', 'RESERVED');

-- CreateEnum
CREATE TYPE "LedgerKind" AS ENUM ('FUNDING', 'RESERVATION', 'RELEASE', 'TRADE', 'FEE', 'ADJUSTMENT');

-- CreateTable
CREATE TABLE "TradingUser" (
    "id" UUID NOT NULL,
    "kind" "UserKind" NOT NULL DEFAULT 'CUSTOMER',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TradingUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "code" VARCHAR(12) NOT NULL,
    "name" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "Market" (
    "id" VARCHAR(40) NOT NULL,
    "baseAssetCode" VARCHAR(12) NOT NULL,
    "quoteAssetCode" VARCHAR(12) NOT NULL,
    "priceIncrement" DECIMAL(38,18) NOT NULL,
    "quantityIncrement" DECIMAL(38,18) NOT NULL,
    "minOrderValue" DECIMAL(38,18) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Market_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Balance" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "assetCode" VARCHAR(12) NOT NULL,
    "available" DECIMAL(38,18) NOT NULL DEFAULT 0,
    "reserved" DECIMAL(38,18) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Balance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "marketId" VARCHAR(40) NOT NULL,
    "side" "OrderSide" NOT NULL,
    "type" "OrderType" NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "price" DECIMAL(38,18),
    "quantity" DECIMAL(38,18) NOT NULL,
    "filledQuantity" DECIMAL(38,18) NOT NULL DEFAULT 0,
    "postOnly" BOOLEAN NOT NULL DEFAULT false,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "sequence" BIGINT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reservation" (
    "orderId" UUID NOT NULL,
    "balanceId" UUID NOT NULL,
    "originalAmount" DECIMAL(38,18) NOT NULL,
    "remainingAmount" DECIMAL(38,18) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Reservation_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "Trade" (
    "id" UUID NOT NULL,
    "marketId" VARCHAR(40) NOT NULL,
    "makerOrderId" UUID NOT NULL,
    "takerOrderId" UUID NOT NULL,
    "price" DECIMAL(38,18) NOT NULL,
    "quantity" DECIMAL(38,18) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerTransaction" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" "LedgerKind" NOT NULL,
    "tradeId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" BIGSERIAL NOT NULL,
    "transactionId" UUID NOT NULL,
    "balanceId" UUID NOT NULL,
    "bucket" "BalanceBucket" NOT NULL,
    "amount" DECIMAL(38,18) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Market_baseAssetCode_quoteAssetCode_key" ON "Market"("baseAssetCode", "quoteAssetCode");

-- CreateIndex
CREATE UNIQUE INDEX "Balance_userId_assetCode_key" ON "Balance"("userId", "assetCode");

-- CreateIndex
CREATE UNIQUE INDEX "Order_sequence_key" ON "Order"("sequence");

-- CreateIndex
CREATE INDEX "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_marketId_status_side_price_sequence_idx" ON "Order"("marketId", "status", "side", "price", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "Order_userId_idempotencyKey_key" ON "Order"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "Reservation_balanceId_idx" ON "Reservation"("balanceId");

-- CreateIndex
CREATE INDEX "Trade_marketId_createdAt_idx" ON "Trade"("marketId", "createdAt");

-- CreateIndex
CREATE INDEX "Trade_makerOrderId_idx" ON "Trade"("makerOrderId");

-- CreateIndex
CREATE INDEX "Trade_takerOrderId_idx" ON "Trade"("takerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerTransaction_key_key" ON "LedgerTransaction"("key");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerTransaction_tradeId_key" ON "LedgerTransaction"("tradeId");

-- CreateIndex
CREATE INDEX "LedgerEntry_transactionId_idx" ON "LedgerEntry"("transactionId");

-- CreateIndex
CREATE INDEX "LedgerEntry_balanceId_createdAt_idx" ON "LedgerEntry"("balanceId", "createdAt");

-- AddForeignKey
ALTER TABLE "Market" ADD CONSTRAINT "Market_baseAssetCode_fkey" FOREIGN KEY ("baseAssetCode") REFERENCES "Asset"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Market" ADD CONSTRAINT "Market_quoteAssetCode_fkey" FOREIGN KEY ("quoteAssetCode") REFERENCES "Asset"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Balance" ADD CONSTRAINT "Balance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "TradingUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Balance" ADD CONSTRAINT "Balance_assetCode_fkey" FOREIGN KEY ("assetCode") REFERENCES "Asset"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_userId_fkey" FOREIGN KEY ("userId") REFERENCES "TradingUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_balanceId_fkey" FOREIGN KEY ("balanceId") REFERENCES "Balance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_makerOrderId_fkey" FOREIGN KEY ("makerOrderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_takerOrderId_fkey" FOREIGN KEY ("takerOrderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerTransaction" ADD CONSTRAINT "LedgerTransaction_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "LedgerTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_balanceId_fkey" FOREIGN KEY ("balanceId") REFERENCES "Balance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Financial row constraints require SQL because Prisma schema does not model CHECKs.
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_decimals_check"
  CHECK ("decimals" BETWEEN 0 AND 18);

ALTER TABLE "Market" ADD CONSTRAINT "Market_rules_check"
  CHECK ("baseAssetCode" <> "quoteAssetCode"
    AND "priceIncrement" > 0 AND "priceIncrement" <> 'NaN'::numeric
    AND "quantityIncrement" > 0 AND "quantityIncrement" <> 'NaN'::numeric
    AND "minOrderValue" >= 0 AND "minOrderValue" <> 'NaN'::numeric);

ALTER TABLE "Balance" ADD CONSTRAINT "Balance_amounts_check"
  CHECK ("available" >= 0 AND "reserved" >= 0
    AND "available" <> 'NaN'::numeric AND "reserved" <> 'NaN'::numeric
    AND "version" >= 0);

ALTER TABLE "Order" ADD CONSTRAINT "Order_amounts_check"
  CHECK ("quantity" > 0 AND "quantity" <> 'NaN'::numeric
    AND "filledQuantity" >= 0 AND "filledQuantity" <= "quantity"
    AND "filledQuantity" <> 'NaN'::numeric
    AND ("price" IS NULL OR ("price" > 0 AND "price" <> 'NaN'::numeric))
    AND ("sequence" IS NULL OR "sequence" > 0));

ALTER TABLE "Order" ADD CONSTRAINT "Order_type_check"
  CHECK (("type" = 'LIMIT' AND "price" IS NOT NULL)
    OR ("type" = 'MARKET' AND "price" IS NULL AND NOT "postOnly"));

ALTER TABLE "Order" ADD CONSTRAINT "Order_status_check"
  CHECK (("status" <> 'FILLED' OR "filledQuantity" = "quantity")
    AND ("status" NOT IN ('PENDING', 'OPEN', 'REJECTED') OR "filledQuantity" = 0)
    AND ("status" <> 'PARTIALLY_FILLED' OR ("filledQuantity" > 0 AND "filledQuantity" < "quantity"))
    AND ("status" NOT IN ('OPEN', 'PARTIALLY_FILLED', 'FILLED') OR "sequence" IS NOT NULL));

ALTER TABLE "Order" ADD CONSTRAINT "Order_request_hash_check"
  CHECK ("requestHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_amounts_check"
  CHECK ("originalAmount" > 0 AND "originalAmount" <> 'NaN'::numeric
    AND "remainingAmount" >= 0 AND "remainingAmount" <= "originalAmount"
    AND "remainingAmount" <> 'NaN'::numeric);

ALTER TABLE "Trade" ADD CONSTRAINT "Trade_amounts_check"
  CHECK ("makerOrderId" <> "takerOrderId"
    AND "price" > 0 AND "price" <> 'NaN'::numeric
    AND "quantity" > 0 AND "quantity" <> 'NaN'::numeric);

ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amount_check"
  CHECK ("amount" <> 0 AND "amount" <> 'NaN'::numeric);
