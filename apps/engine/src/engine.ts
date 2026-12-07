import { Prisma, type PrismaClient } from "@repo/db/client";
import { balance, post, release, reserve } from "./ledger";
import { d, fitsStorage, type Money } from "./money";
import { saveEngineResult } from "./results";
import type { ExecutionPlan } from "./order-book";

type Tx = Prisma.TransactionClient;
type Order = Prisma.OrderGetPayload<{}>;
type Market = Prisma.MarketGetPayload<{
  include: { baseAsset: true; quoteAsset: true };
}>;
type Match = { maker: Order; quantity: Money; cost: Money };
const LIVE = ["OPEN", "PARTIALLY_FILLED"] as const;
// Bound transaction work; an aggressive order cancels any remainder at this limit.
const MAX_MATCHES = 100;

async function reject(tx: Tx, order: Order, reason: string) {
  await tx.order.update({
    where: { id: order.id },
    data: { status: "REJECTED", reason },
  });
}

function validation(order: Order, market: Market): string | undefined {
  if (!market.active || !market.baseAsset.active || !market.quoteAsset.active)
    return "MARKET_INACTIVE";
  const quantity = d(order.quantity);
  if (
    !fitsStorage(quantity) ||
    !quantity.isPositive() ||
    !quantity.mod(market.quantityIncrement).isZero()
  )
    return "INVALID_QUANTITY";
  // Products of every valid price/quantity must fit the internal 18-place ledger.
  if (
    market.quantityIncrement.decimalPlaces() > market.baseAsset.decimals ||
    market.priceIncrement.decimalPlaces() +
      market.quantityIncrement.decimalPlaces() >
      18
  )
    return "INVALID_MARKET_RULES";
  if (order.type === "LIMIT") {
    const price = d(order.price!);
    if (
      !fitsStorage(price) ||
      !price.isPositive() ||
      !price.mod(market.priceIncrement).isZero()
    )
      return "INVALID_PRICE";
    const value = price.mul(quantity);
    if (!fitsStorage(value)) return "ORDER_VALUE_TOO_LARGE";
    if (value.lt(market.minOrderValue)) return "BELOW_MIN_ORDER_VALUE";
  }
}

/** Price priority first, then the engine-assigned arrival sequence. */
async function plan(tx: Tx, order: Order, prepared?: ExecutionPlan) {
  const makers = await tx.order.findMany({
    where: {
      ...(prepared ? { id: { in: prepared.makerIds } } : {}),
      marketId: order.marketId,
      side: order.side === "BUY" ? "SELL" : "BUY",
      status: { in: [...LIVE] },
      type: "LIMIT",
      ...(order.type === "LIMIT"
        ? {
            price:
              order.side === "BUY"
                ? { lte: order.price! }
                : { gte: order.price! },
          }
        : {}),
    },
    orderBy: [
      { price: order.side === "BUY" ? "asc" : "desc" },
      { sequence: "asc" },
    ],
    take: MAX_MATCHES + 1,
  });
  if (prepared && makers.length !== prepared.makerIds.length)
    throw new Error("Execution plan no longer matches committed liquidity");
  let remaining = d(order.quantity);
  let cost = d(0);
  let stop: string | undefined;
  const matches: Match[] = [];
  for (const maker of makers) {
    if (remaining.isZero()) break;
    if (matches.length === MAX_MATCHES) {
      stop = "MATCH_LIMIT";
      break;
    }
    // Cancel the incoming remainder rather than trade with the same account.
    if (maker.userId === order.userId) {
      stop = "SELF_TRADE_PREVENTED";
      break;
    }
    const makerRemaining = d(maker.quantity).minus(maker.filledQuantity);
    const quantity = remaining.lt(makerRemaining) ? remaining : makerRemaining;
    const value = d(maker.price!).mul(quantity);
    if (!quantity.isPositive() || !fitsStorage(value))
      throw new Error("Invalid resting order");
    matches.push({ maker, quantity, cost: value });
    remaining = remaining.minus(quantity);
    cost = cost.plus(value);
  }
  if (
    prepared &&
    (prepared.matches.length !== matches.length ||
      prepared.matches.some(
        (item, index) =>
          item.makerId !== matches[index]!.maker.id ||
          !d(item.quantity).eq(matches[index]!.quantity) ||
          !d(item.price).eq(matches[index]!.maker.price!),
      ) ||
      !d(prepared.remainingQuantity).eq(remaining) ||
      prepared.stop !== (stop ?? null))
  )
    throw new Error("In-memory fills differ from committed maker state");
  return { matches, cost, remaining, stop, crosses: makers.length > 0 };
}

async function settle(tx: Tx, taker: Order, match: Match, market: Market) {
  const { maker, quantity, cost } = match;
  const buyer = taker.side === "BUY" ? taker : maker;
  const seller = taker.side === "SELL" ? taker : maker;
  const buyerDebit =
    buyer.type === "LIMIT" ? d(buyer.price!).mul(quantity) : cost;
  const refund = buyerDebit.minus(cost);
  if (refund.isNegative()) throw new Error("Execution exceeded buyer limit");
  const [buyHold, sellHold, buyerBase, sellerQuote] = await Promise.all([
    tx.reservation.findUniqueOrThrow({ where: { orderId: buyer.id } }),
    tx.reservation.findUniqueOrThrow({ where: { orderId: seller.id } }),
    balance(tx, buyer.userId, market.baseAssetCode),
    balance(tx, seller.userId, market.quoteAssetCode),
  ]);
  const buyRemaining = d(buyHold.remainingAmount).minus(buyerDebit);
  const sellRemaining = d(sellHold.remainingAmount).minus(quantity);
  if (buyRemaining.isNegative() || sellRemaining.isNegative())
    throw new Error("Order reservation exhausted");
  const trade = await tx.trade.create({
    data: {
      marketId: market.id,
      makerOrderId: maker.id,
      takerOrderId: taker.id,
      price: maker.price!,
      quantity,
    },
  });
  await post(
    tx,
    `trade:${trade.id}`,
    "TRADE",
    [
      {
        balanceId: sellHold.balanceId,
        assetCode: market.baseAssetCode,
        bucket: "RESERVED",
        amount: quantity.negated(),
      },
      {
        balanceId: buyerBase.id,
        assetCode: market.baseAssetCode,
        bucket: "AVAILABLE",
        amount: quantity,
      },
      {
        balanceId: buyHold.balanceId,
        assetCode: market.quoteAssetCode,
        bucket: "RESERVED",
        amount: buyerDebit.negated(),
      },
      {
        balanceId: buyHold.balanceId,
        assetCode: market.quoteAssetCode,
        bucket: "AVAILABLE",
        amount: refund,
      },
      {
        balanceId: sellerQuote.id,
        assetCode: market.quoteAssetCode,
        bucket: "AVAILABLE",
        amount: cost,
      },
    ],
    trade.id,
  );
  await tx.reservation.update({
    where: { orderId: buyer.id },
    data: { remainingAmount: buyRemaining },
  });
  await tx.reservation.update({
    where: { orderId: seller.id },
    data: { remainingAmount: sellRemaining },
  });
  const filledQuantity = d(maker.filledQuantity).plus(quantity);
  await tx.order.update({
    where: { id: maker.id },
    data: {
      filledQuantity,
      status: filledQuantity.eq(maker.quantity) ? "FILLED" : "PARTIALLY_FILLED",
    },
  });
}

/** Keep total account holdings representable, including a future hold release. */
async function canReceive(
  tx: Tx,
  order: Order,
  matches: Match[],
  market: Market,
) {
  const credits = new Map<
    string,
    { userId: string; assetCode: string; amount: Money }
  >();
  for (const match of matches) {
    const buyer = order.side === "BUY" ? order : match.maker;
    const seller = order.side === "SELL" ? order : match.maker;
    for (const [userId, assetCode, amount] of [
      [buyer.userId, market.baseAssetCode, match.quantity],
      [seller.userId, market.quoteAssetCode, match.cost],
    ] as const) {
      const key = JSON.stringify([userId, assetCode]);
      const previous = credits.get(key);
      credits.set(key, {
        userId,
        assetCode,
        amount: d(previous?.amount ?? 0).plus(amount),
      });
    }
  }
  for (const key of [...credits.keys()].sort()) {
    const credit = credits.get(key)!;
    const row = await balance(tx, credit.userId, credit.assetCode);
    await tx.$queryRaw`SELECT "id" FROM "Balance" WHERE "id" = ${row.id}::uuid FOR UPDATE`;
    const current = await tx.balance.findUniqueOrThrow({
      where: { id: row.id },
    });
    if (
      !fitsStorage(
        d(current.available).plus(current.reserved).plus(credit.amount),
      )
    )
      return false;
  }
  return true;
}

async function processOrder(
  tx: Tx,
  order: Order,
  sequence: bigint,
  prepared?: ExecutionPlan,
) {
  // Duplicate notifications and retries cannot match an accepted order twice.
  if (order.status !== "PENDING") return;
  const market = await tx.market.findUniqueOrThrow({
    where: { id: order.marketId },
    include: { baseAsset: true, quoteAsset: true },
  });
  const invalid = validation(order, market);
  if (invalid) return reject(tx, order, invalid);
  const book = await plan(tx, order, prepared);
  if (!fitsStorage(book.cost))
    return reject(tx, order, "ORDER_VALUE_TOO_LARGE");
  if (order.postOnly && book.crosses)
    return reject(tx, order, "POST_ONLY_WOULD_TAKE");
  if (book.matches.length === 0 && book.stop === "SELF_TRADE_PREVENTED")
    return reject(tx, order, book.stop);
  if (order.type === "MARKET") {
    if (book.matches.length === 0) return reject(tx, order, "NO_LIQUIDITY");
    if (book.cost.lt(market.minOrderValue))
      return reject(tx, order, "BELOW_MIN_ORDER_VALUE");
  }
  const amount =
    order.side === "SELL"
      ? d(order.quantity)
      : order.type === "LIMIT"
        ? d(order.price!).mul(order.quantity)
        : book.cost;
  if (!fitsStorage(amount)) return reject(tx, order, "ORDER_VALUE_TOO_LARGE");
  const assetCode =
    order.side === "BUY" ? market.quoteAssetCode : market.baseAssetCode;
  const spending = await balance(tx, order.userId, assetCode);
  await tx.$queryRaw`SELECT "id" FROM "Balance" WHERE "id" = ${spending.id}::uuid FOR UPDATE`;
  const locked = await tx.balance.findUniqueOrThrow({
    where: { id: spending.id },
  });
  if (d(locked.available).lt(amount))
    return reject(tx, order, "INSUFFICIENT_FUNDS");
  if (
    !fitsStorage(d(locked.available).plus(locked.reserved)) ||
    !(await canReceive(tx, order, book.matches, market))
  )
    return reject(tx, order, "BALANCE_LIMIT");
  await reserve(tx, order.id, spending.id, assetCode, amount);
  for (const match of book.matches) await settle(tx, order, match, market);
  const filledQuantity = d(order.quantity).minus(book.remaining);
  const cancelRemainder =
    !book.remaining.isZero() && (order.type === "MARKET" || !!book.stop);
  const status = book.remaining.isZero()
    ? "FILLED"
    : cancelRemainder
      ? "CANCELLED"
      : filledQuantity.isZero()
        ? "OPEN"
        : "PARTIALLY_FILLED";
  if (cancelRemainder) await release(tx, order.id, `release:${order.id}`);
  await tx.order.update({
    where: { id: order.id },
    data: {
      sequence,
      filledQuantity,
      status,
      reason: cancelRemainder ? (book.stop ?? "IOC_REMAINDER") : null,
    },
  });
}

async function cancelOrder(tx: Tx, order: Order) {
  if (!["PENDING", ...LIVE].includes(order.status)) return;
  await release(tx, order.id, `release:${order.id}`);
  await tx.order.update({
    where: { id: order.id },
    data: { status: "CANCELLED", reason: "USER_CANCELLED" },
  });
}

/**
 * One durable command, one SQL transaction. The database-wide advisory lock
 * serializes engine instances, including accidental duplicate workers.
 * ReadCommitted starts each query after the lock is acquired (no stale snapshot).
 */
export async function processNextCommand(
  prisma: PrismaClient,
  prepared?: ExecutionPlan,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(196609, 1)::text`;
          const command = await tx.engineCommand.findFirst({
            where: { processedAt: null },
            orderBy: { id: "asc" },
          });
          if (!command) return false;
          if (prepared) {
            if (command.id.toString() !== prepared.commandId) return false;
            const previous =
              (await tx.engineState.findUnique({ where: { id: "spot" } }))
                ?.sequence ?? 0n;
            if (previous.toString() !== prepared.expectedSequence)
              throw new Error("STALE_EXECUTION_PLAN");
          }
          const state = await tx.engineState.upsert({
            where: { id: "spot" },
            create: { id: "spot", sequence: 1 },
            update: { sequence: { increment: 1 } },
          });
          const order = await tx.order.findUniqueOrThrow({
            where: { id: command.orderId },
          });
          if (command.type === "PROCESS_ORDER")
            await processOrder(tx, order, state.sequence, prepared);
          else await cancelOrder(tx, order);
          const processedAt = new Date();
          await saveEngineResult(
            tx,
            command,
            state.sequence,
            processedAt,
            order.status === "PENDING",
          );
          await tx.engineCommand.update({
            where: { id: command.id },
            data: { processedAt },
          });
          return true;
        },
        { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 60000 },
      );
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== "P2034" ||
        attempt >= 3
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}
