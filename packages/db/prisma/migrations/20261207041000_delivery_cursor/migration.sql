-- Delivery order is distinct from engine order: recovered events can arrive late.
ALTER TABLE "UserEngineEvent" ADD COLUMN "id" BIGSERIAL NOT NULL;
ALTER TABLE "UserEngineEvent" DROP CONSTRAINT "UserEngineEvent_pkey";
ALTER TABLE "UserEngineEvent" ADD CONSTRAINT "UserEngineEvent_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "UserEngineEvent_userId_sequence_key" ON "UserEngineEvent"("userId", "sequence");
CREATE INDEX "UserEngineEvent_userId_id_idx" ON "UserEngineEvent"("userId", "id");
