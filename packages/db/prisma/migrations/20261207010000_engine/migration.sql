CREATE TYPE "EngineCommandType" AS ENUM ('PROCESS_ORDER', 'CANCEL_ORDER');
ALTER TABLE "Order" ADD COLUMN "reason" VARCHAR(64);
CREATE TABLE "EngineCommand" (
  "id" BIGSERIAL NOT NULL PRIMARY KEY,
  "key" TEXT NOT NULL UNIQUE,
  "type" "EngineCommandType" NOT NULL,
  "orderId" UUID NOT NULL REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "processedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EngineCommand_processedAt_id_idx" ON "EngineCommand"("processedAt", "id");
CREATE TABLE "EngineState" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sequence" BIGINT NOT NULL DEFAULT 0 CHECK ("sequence" >= 0)
);
INSERT INTO "EngineState" ("id", "sequence")
SELECT 'spot', COALESCE(MAX("sequence"), 0) FROM "Order";
-- Recover orders saved before durable commands were introduced.
INSERT INTO "EngineCommand" ("key", "type", "orderId")
SELECT 'process:' || "id", 'PROCESS_ORDER', "id" FROM "Order"
WHERE "status" = 'PENDING' ORDER BY "createdAt", "id";
