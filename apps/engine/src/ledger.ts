import { Prisma } from "@repo/db/client";
import { d, fitsStorage, type Money } from "./money";

type Tx = Prisma.TransactionClient;
type Entry = {
  balanceId: string;
  assetCode: string;
  bucket: "AVAILABLE" | "RESERVED";
  amount: Money;
};

export async function balance(tx: Tx, userId: string, assetCode: string) {
  return tx.balance.upsert({
    where: { userId_assetCode: { userId, assetCode } },
    create: { userId, assetCode },
    update: {},
  });
}

/** The balance projection and its audit entries always commit together. */
export async function post(
  tx: Tx,
  key: string,
  kind: "RESERVATION" | "RELEASE" | "TRADE",
  entries: Entry[],
  tradeId?: string,
) {
  entries = entries.filter((entry) => !entry.amount.isZero());
  const sums = new Map<string, Money>();
  const deltas = new Map<string, { available: Money; reserved: Money }>();
  for (const entry of entries) {
    if (!fitsStorage(entry.amount))
      throw new Error("Unrepresentable ledger amount");
    sums.set(
      entry.assetCode,
      d(sums.get(entry.assetCode) ?? 0).plus(entry.amount),
    );
    const delta = deltas.get(entry.balanceId) ?? {
      available: d(0),
      reserved: d(0),
    };
    const bucket = entry.bucket === "AVAILABLE" ? "available" : "reserved";
    delta[bucket] = delta[bucket].plus(entry.amount);
    deltas.set(entry.balanceId, delta);
  }
  if ([...sums.values()].some((sum) => !sum.isZero()))
    throw new Error("Unbalanced ledger transaction");
  // Lock in stable order. Funding/withdrawal writers must also lock these rows.
  for (const id of [...deltas.keys()].sort()) {
    await tx.$queryRaw`SELECT "id" FROM "Balance" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const current = await tx.balance.findUniqueOrThrow({ where: { id } });
    const delta = deltas.get(id)!;
    const available = d(current.available).plus(delta.available);
    const reserved = d(current.reserved).plus(delta.reserved);
    if (
      available.isNegative() ||
      reserved.isNegative() ||
      !fitsStorage(available) ||
      !fitsStorage(reserved) ||
      !fitsStorage(available.plus(reserved))
    ) {
      throw new Error("Balance invariant failed; command rolled back");
    }
    if (
      entries.some(
        (entry) =>
          entry.balanceId === id && entry.assetCode !== current.assetCode,
      )
    ) {
      throw new Error("Ledger asset does not match balance");
    }
    await tx.balance.update({
      where: { id },
      data: { available, reserved, version: { increment: 1 } },
    });
  }
  await tx.ledgerTransaction.create({
    data: {
      key,
      kind,
      tradeId,
      entries: {
        create: entries.map(({ balanceId, bucket, amount }) => ({
          balanceId,
          bucket,
          amount,
        })),
      },
    },
  });
}

export async function reserve(
  tx: Tx,
  orderId: string,
  balanceId: string,
  assetCode: string,
  amount: Money,
) {
  await post(tx, `reserve:${orderId}`, "RESERVATION", [
    { balanceId, assetCode, bucket: "AVAILABLE", amount: amount.negated() },
    { balanceId, assetCode, bucket: "RESERVED", amount },
  ]);
  await tx.reservation.create({
    data: {
      orderId,
      balanceId,
      originalAmount: amount,
      remainingAmount: amount,
    },
  });
}

export async function release(tx: Tx, orderId: string, key: string) {
  const held = await tx.reservation.findUnique({
    where: { orderId },
    include: { balance: true },
  });
  if (!held || held.remainingAmount.isZero()) return;
  const amount = d(held.remainingAmount);
  await post(tx, key, "RELEASE", [
    {
      balanceId: held.balanceId,
      assetCode: held.balance.assetCode,
      bucket: "RESERVED",
      amount: amount.negated(),
    },
    {
      balanceId: held.balanceId,
      assetCode: held.balance.assetCode,
      bucket: "AVAILABLE",
      amount,
    },
  ]);
  await tx.reservation.update({
    where: { orderId },
    data: { remainingAmount: 0 },
  });
}
