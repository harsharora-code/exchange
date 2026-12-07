-- Existing equal-time fills have no recorded execution index. Give legacy rows
-- a deterministic timestamp/UUID order; new fills use their actual insert order.
ALTER TABLE "Trade" ADD COLUMN "ordinal" BIGINT;
WITH ordered AS (
  SELECT "id", row_number() OVER (ORDER BY "createdAt", "id") AS position FROM "Trade"
)
UPDATE "Trade" SET "ordinal" = ordered.position FROM ordered WHERE "Trade"."id" = ordered."id";
CREATE SEQUENCE "Trade_ordinal_seq" OWNED BY "Trade"."ordinal";
SELECT setval('"Trade_ordinal_seq"', COALESCE(MAX("ordinal"), 0) + 1, false) FROM "Trade";
ALTER TABLE "Trade" ALTER COLUMN "ordinal" SET DEFAULT nextval('"Trade_ordinal_seq"');
ALTER TABLE "Trade" ALTER COLUMN "ordinal" SET NOT NULL;
ALTER TABLE "Trade" ALTER COLUMN "createdAt" SET DEFAULT clock_timestamp();
CREATE UNIQUE INDEX "Trade_ordinal_key" ON "Trade"("ordinal");
CREATE INDEX "Trade_marketId_ordinal_idx" ON "Trade"("marketId", "ordinal");
