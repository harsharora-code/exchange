CREATE TABLE "ResultReceipt" (
  "consumerGroup" VARCHAR(80) NOT NULL,
  "eventId" VARCHAR(64) NOT NULL,
  "sequence" BIGINT NOT NULL REFERENCES "EngineEvent"("sequence") ON DELETE RESTRICT ON UPDATE CASCADE,
  "payloadHash" VARCHAR(64) NOT NULL,
  "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("consumerGroup", "eventId"),
  CONSTRAINT "ResultReceipt_sequence_check" CHECK ("sequence" > 0),
  CONSTRAINT "ResultReceipt_hash_check" CHECK ("payloadHash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "ResultReceipt_consumerGroup_sequence_key" ON "ResultReceipt"("consumerGroup", "sequence");
CREATE TABLE "UserEngineEvent" (
  "userId" UUID NOT NULL REFERENCES "TradingUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "sequence" BIGINT NOT NULL REFERENCES "EngineEvent"("sequence") ON DELETE RESTRICT ON UPDATE CASCADE,
  "eventId" VARCHAR(64) NOT NULL,
  "payload" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("userId", "sequence")
);
