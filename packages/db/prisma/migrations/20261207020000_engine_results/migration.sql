CREATE TABLE "EngineEvent" (
  "sequence" BIGINT NOT NULL PRIMARY KEY CHECK ("sequence" > 0),
  "commandId" BIGINT NOT NULL UNIQUE REFERENCES "EngineCommand"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "payload" JSONB NOT NULL,
  "redisId" TEXT,
  "publishedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineEvent_publication_check" CHECK (("redisId" IS NULL) = ("publishedAt" IS NULL))
);
CREATE INDEX "EngineEvent_publishedAt_sequence_idx" ON "EngineEvent"("publishedAt", "sequence");
