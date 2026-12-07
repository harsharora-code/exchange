BEGIN;
ALTER TABLE "EngineCommand" ADD COLUMN "queuedAt" TIMESTAMPTZ(3), ADD COLUMN "plannedAt" TIMESTAMPTZ(3), ADD COLUMN "plan" JSONB;
CREATE TABLE "LocalEmail" (
 "id" UUID NOT NULL, "key" TEXT NOT NULL, "userId" UUID NOT NULL,
 "subject" TEXT NOT NULL, "body" TEXT NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "LocalEmail_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LocalEmail_key_key" ON "LocalEmail"("key");
CREATE INDEX "LocalEmail_userId_createdAt_idx" ON "LocalEmail"("userId","createdAt");
CREATE TABLE "BackgroundRun" ("id" TEXT NOT NULL, "count" INTEGER NOT NULL DEFAULT 0, "lastRunAt" TIMESTAMPTZ(3) NOT NULL, CONSTRAINT "BackgroundRun_pkey" PRIMARY KEY ("id"));
COMMIT;
