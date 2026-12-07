-- System issuance accounts carry the contra debit for demo asset creation.
-- Customer balances and every reserved bucket remain nonnegative.
ALTER TABLE "Balance" ADD COLUMN "userKind" "UserKind" NOT NULL DEFAULT 'CUSTOMER';
UPDATE "Balance" AS b SET "userKind" = u."kind" FROM "TradingUser" AS u WHERE b."userId" = u."id";
CREATE UNIQUE INDEX "TradingUser_id_kind_key" ON "TradingUser"("id", "kind");
ALTER TABLE "Balance" DROP CONSTRAINT "Balance_userId_fkey";
ALTER TABLE "Balance" ADD CONSTRAINT "Balance_userId_userKind_fkey"
  FOREIGN KEY ("userId", "userKind") REFERENCES "TradingUser"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Balance" DROP CONSTRAINT "Balance_amounts_check";
ALTER TABLE "Balance" ADD CONSTRAINT "Balance_amounts_check"
  CHECK (("available" >= 0 OR "userKind" = 'SYSTEM') AND "reserved" >= 0
    AND "available" <> 'NaN'::numeric AND "reserved" <> 'NaN'::numeric
    AND "version" >= 0);
