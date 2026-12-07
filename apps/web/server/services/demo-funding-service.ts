import {
  ensureTradingUser,
  getPrisma,
  loadEnvironment,
  Prisma,
} from "@repo/db/client";
import type { DemoFundingStatus } from "../../lib/exchange/types";
import { HttpError } from "../utils/http-error";

export const DEMO_ISSUER_ID = "00000000-0000-4000-8000-000000000001";
// Fixed server-owned grant. Never accept asset amounts or a user ID from the body.
export const DEMO_AMOUNTS = [
  { asset: "USDC", amount: "10000" },
  { asset: "BTC", amount: "0.1" },
  { asset: "ETH", amount: "1" },
  { asset: "SOL", amount: "10" },
] as const;
const Decimal = Prisma.Decimal.clone({ precision: 100 });
const keyFor = (userId: string) => `demo-funding:v1:${userId}`;

function enabled() {
  loadEnvironment();
  return process.env.DEMO_FUNDING_ENABLED === "true";
}

function status(
  transaction: { id: string; createdAt: Date } | null,
): DemoFundingStatus {
  return {
    enabled: true,
    claimed: !!transaction,
    amounts: DEMO_AMOUNTS.map((row) => ({ ...row })),
    ...(transaction
      ? {
          transactionId: transaction.id,
          claimedAt: transaction.createdAt.toISOString(),
        }
      : {}),
  };
}

export async function getDemoFundingStatus(
  userId: string,
): Promise<DemoFundingStatus> {
  if (!enabled()) return { enabled: false, claimed: false, amounts: [] };
  const transaction = await getPrisma().ledgerTransaction.findUnique({
    where: { key: keyFor(userId) },
  });
  return status(transaction);
}

export async function claimDemoFunds(
  userId: string,
): Promise<DemoFundingStatus & { alreadyClaimed: boolean }> {
  if (!enabled())
    throw new HttpError(
      403,
      "Demo funding is disabled.",
      "DEMO_FUNDING_DISABLED",
    );
  if (userId === DEMO_ISSUER_ID)
    throw new HttpError(
      403,
      "Demo funding is available to customer accounts only.",
    );
  return getPrisma().$transaction(
    async (tx) => {
      // Use the engine's trading-state lock, then lock balance rows. Funding and
      // matching cannot overwrite each other's projections or deadlock on holds.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(196609, 1)::text`;
      const customer = await ensureTradingUser(userId, tx);
      if (customer.kind !== "CUSTOMER")
        throw new HttpError(
          403,
          "Demo funding is available to customer accounts only.",
        );
      const existing = await tx.ledgerTransaction.findUnique({
        where: { key: keyFor(userId) },
      });
      if (existing) return { ...status(existing), alreadyClaimed: true };
      const assets = await tx.asset.findMany({
        where: {
          code: { in: DEMO_AMOUNTS.map((row) => row.asset) },
          active: true,
        },
      });
      if (
        assets.length !== DEMO_AMOUNTS.length ||
        DEMO_AMOUNTS.some(
          (row) =>
            new Decimal(row.amount).decimalPlaces() >
            assets.find((asset) => asset.code === row.asset)!.decimals,
        )
      ) {
        throw new HttpError(
          503,
          "Demo funding is temporarily unavailable. Please try again later.",
          "DEMO_ASSETS_UNAVAILABLE",
        );
      }
      const issuer = await tx.tradingUser.upsert({
        where: { id: DEMO_ISSUER_ID },
        update: {},
        create: { id: DEMO_ISSUER_ID, kind: "SYSTEM" },
      });
      if (issuer.kind !== "SYSTEM")
        throw new Error("Demo issuance identity has an invalid account kind");
      const pairs = [];
      for (const grant of DEMO_AMOUNTS) {
        const customerBalance = await tx.balance.upsert({
          where: { userId_assetCode: { userId, assetCode: grant.asset } },
          update: {},
          create: { userId, assetCode: grant.asset },
        });
        const issuerBalance = await tx.balance.upsert({
          where: {
            userId_assetCode: {
              userId: DEMO_ISSUER_ID,
              assetCode: grant.asset,
            },
          },
          update: {},
          create: {
            userId: DEMO_ISSUER_ID,
            userKind: "SYSTEM",
            assetCode: grant.asset,
          },
        });
        pairs.push({ grant, customerBalance, issuerBalance });
      }
      const ids = pairs
        .flatMap((pair) => [pair.customerBalance.id, pair.issuerBalance.id])
        .sort();
      for (const id of ids)
        await tx.$queryRaw`SELECT "id" FROM "Balance" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const locked = await tx.balance.findMany({ where: { id: { in: ids } } });
      const entries: {
        balanceId: string;
        bucket: "AVAILABLE";
        amount: Prisma.Decimal;
      }[] = [];
      for (const { grant, customerBalance, issuerBalance } of pairs) {
        const customerRow = locked.find(
          (row) => row.id === customerBalance.id,
        )!;
        const issuerRow = locked.find((row) => row.id === issuerBalance.id)!;
        const amount = new Decimal(grant.amount);
        const available = new Decimal(customerRow.available).plus(amount);
        const total = available.plus(customerRow.reserved);
        const issuance = new Decimal(issuerRow.available).minus(amount);
        if (total.gte("100000000000000000000"))
          throw new HttpError(
            409,
            "This grant would exceed the account balance limit.",
            "BALANCE_LIMIT",
          );
        if (issuance.abs().gte("100000000000000000000"))
          throw new HttpError(
            503,
            "Demo issuance limit reached.",
            "DEMO_ISSUANCE_LIMIT",
          );
        await tx.balance.update({
          where: { id: customerRow.id },
          data: { available, version: { increment: 1 } },
        });
        await tx.balance.update({
          where: { id: issuerRow.id },
          data: { available: issuance, version: { increment: 1 } },
        });
        entries.push(
          { balanceId: customerRow.id, bucket: "AVAILABLE", amount },
          {
            balanceId: issuerRow.id,
            bucket: "AVAILABLE",
            amount: amount.negated(),
          },
        );
      }
      const transaction = await tx.ledgerTransaction.create({
        data: {
          key: keyFor(userId),
          kind: "FUNDING",
          entries: { create: entries },
        },
      });
      return { ...status(transaction), alreadyClaimed: false };
    },
    { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 30000 },
  );
}
