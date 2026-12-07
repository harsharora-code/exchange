# Exchange database

Prisma 7.10.1 and PostgreSQL. The schema is `prisma/schema.prisma`, initial migration SQL is in `prisma/migrations`, and the reusable lazy client is exported from `@repo/db/client`.

## First setup

From the monorepo root (`E:\code\exchange\cex`), start Docker Desktop's Linux engine, then:

```powershell
Copy-Item .env.example .env
docker compose up -d postgres redis
bun run db:generate
bun run db:deploy
bun run db:seed
bun run dev:exchange
```

If `.env` already exists, add DATABASE_URL to that file instead of overwriting it. The root example points to a loopback-only local database at port 55432 to avoid existing PostgreSQL installations. The compose password is development-only. You can instead put your own PostgreSQL URL in the root `.env`; `getPrisma()` and the Prisma CLI both load it. Environment variables take precedence. `getPrisma()` also respects a DATABASE_URL supplied by Next.js through `apps/web/.env.local`.

If Compose reports a port conflict and Prisma subsequently returns P1000, the connection may be reaching another PostgreSQL service. Check `docker compose ps` and the process listening on the configured host port. Match the port in Compose, the root `.env`, and Prisma configuration. Changing POSTGRES_PASSWORD in Compose only initializes a new empty data directory; it does not change credentials inside an existing database volume. Preserve the volume while diagnosing connection problems.

`db:deploy` applies the checked-in initial migration without deleting existing data. For later schema changes use `bun run db:migrate --name your_change` against a development database. `bun run db:studio` opens Prisma Studio. `bun run db:validate` and `bun run db:generate` do not need a running database; the CLI uses a local fallback URL for these offline operations. Actual application queries require DATABASE_URL.

The database volume survives `docker compose down`. Deleting the volume deletes its data.

## Models

| Model             | Purpose                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| TradingUser       | Trading identity linked by UUID to the existing authenticated user; SYSTEM identities can represent exchange-owned balances. |
| Asset             | Asset codes and the precision allowed by this exchange.                                                                      |
| Market            | Base/quote pair, price increment, quantity increment, minimum order value.                                                   |
| Balance           | Available/reserved projection per user and asset.                                                                            |
| Order             | Request, limit price, quantity, progress, status, sequence, idempotency key and request hash.                                |
| Reservation       | Amount held for one order and its remaining hold.                                                                            |
| Trade             | A fill between maker/taker orders at an execution price.                                                                     |
| LedgerTransaction | A journal operation with a unique deduplication key.                                                                         |
| LedgerEntry       | Signed available/reserved balance movement within that journal.                                                              |

Financial values use PostgreSQL `numeric(38,18)` and Prisma Decimal. Send decimal strings across HTTP. Database decimals and dates are converted by `apps/web/server/repositories/order-mapper.ts`; BigInt sequences/IDs must also be serialized as strings if exposed.

## Existing authentication

Credentials and sessions remain in `apps/web/lib/auth-store.ts` using SQLite. Existing signups are not automatically PostgreSQL records. Call `ensureTradingUser(userId, tx)` inside your exchange transaction before creating an order. It creates a trading identity with the same trusted session UUID, without copying passwords or issuing funds. The frontend and login run independently. The web service persists requests/commands; the in-memory engine prepares fills and the DB worker commits settlement.

## Using Prisma in your service

Write your implementation in `apps/web/server/services/exchange-service.ts`. Import:

```ts
import { createHash } from "node:crypto";
import { getPrisma, ensureTradingUser, Prisma } from "@repo/db/client";
import { toExchangeOrder } from "../repositories/order-mapper";
```

An example of **recording an incoming request only**, inside your `createOrder(userId, input)` function:

```ts
const prisma = getPrisma();
const requestHash = createHash("sha256")
  .update(
    JSON.stringify({
      marketId: input.marketId,
      side: input.side,
      type: input.type,
      quantity: input.quantity,
      price: input.type === "LIMIT" ? input.price : null,
      postOnly: input.postOnly,
    }),
  )
  .digest("hex");

const order = await prisma.$transaction(async (tx) => {
  await ensureTradingUser(userId, tx);
  return tx.order.create({
    data: {
      userId,
      marketId: input.marketId,
      side: input.side,
      type: input.type,
      quantity: new Prisma.Decimal(input.quantity),
      price: input.type === "LIMIT" ? new Prisma.Decimal(input.price!) : null,
      postOnly: input.postOnly,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      status: "PENDING",
    },
  });
});
return toExchangeOrder(order);
```

This simplified snippet only records a PENDING request. The implemented web service additionally creates EngineCommand in the same transaction and handles retries by looking up `(userId, idempotencyKey)` and comparing a normalized requestHash, including concurrent unique-key conflicts. Use that service for actual submissions. The engine owns reservations, acceptance, matching and settlement; do not mark an order OPEN in the HTTP handler.

## Constraints and remaining core rules

The migration adds foreign keys, uniqueness, and checks for positive finite amounts, nonnegative balance projections, valid fill progress, supported status/price combinations, and reservation bounds. OPEN/partial/filled orders require a processor-assigned sequence. NaN is explicitly rejected. Prisma does not describe these CHECK constraints; preserve them in future migrations.

The engine migration adds EngineCommand, EngineState and Order.reason. The implemented spot worker owns market/tick/lot validation, reservations, limit-price protection, self-trade prevention, zero-sum settlement, command ordering and crash recovery. See [its guide](../../apps/engine/README.md). Fees, production journal immutability, funding/custody accounting and external control accounts remain separate work. The seed creates only sample asset/market rules; it does not add customer balances, orders, prices, or trades.

The client initializes only on `getPrisma()` and reuses one instance/pool across hot reloads. Import it only in server code and avoid disconnecting after individual requests. Build and dev scripts generate the client; generated files are ignored by Git.

The engine-results migration adds EngineEvent as a transactional outbox. One immutable payload per processed command commits together with balances, fills, order states and command acknowledgement. Publishing to `exchange:trades` happens after commit; publishedAt/redisId are recorded only after Redis acceptance. The stream is an event feed for downstream services; a future database projection worker must not settle those trades again. Previous completed commands are not backfilled into result snapshots.

The demo-funding migration adds Balance.userKind and a composite foreign key to TradingUser(id, kind). CUSTOMER AVAILABLE and every RESERVED balance remain nonnegative. Only SYSTEM AVAILABLE balances may be negative, allowing the demo-issuance contra debit to balance each customer's fake-asset credit. Existing rows are classified from their owner kind during migration; amounts are preserved. Each grant uses one unique FUNDING transaction with eight ledger entries (four customer credits and four system debits). Demo funding is explicitly enabled using DEMO_FUNDING_ENABLED=true and is claimed once from the portfolio; seeding/signups still issue no funds.

The public-market-data migration adds a unique, automatically assigned `Trade.ordinal` and a `(marketId, ordinal)` index. Stop application workers before applying this migration, then regenerate Prisma and restart them. The serialized engine's insertion order now breaks timestamp ties for recent trades and candle open/close. Trade timestamps default to `clock_timestamp()` so they represent insertion after the engine lock is acquired, rather than the earlier transaction start. Existing trades are retained and assigned deterministic timestamp/UUID ordinals; exact execution order for historical equal-time fills was not previously recorded and cannot be reconstructed. Ordinals can have gaps after rollback and are not per-market sequence numbers.

`@repo/db/market-data` provides validated public queries and a consistent snapshot reader, while `@repo/db/market-types` contains browser-safe public contracts. The public reader aggregates committed resting orders and trades in SQL and returns decimal strings; it exposes no account data. See [the market-data guide](../../apps/web/README.md#public-market-data).

The local-flow migration adds queued/planned timestamps and a JSON execution plan to `EngineCommand`. The matching process journals its in-memory fills there before publishing `exchange:persistence`; the DB worker validates the journal and expected sequence before settlement. `LocalEmail` stores fake local email notifications, and `BackgroundRun` records scheduled BullMQ job executions. These tables are for the local test/demo flow. See [the full testing guide](../../docs/LOCAL_TESTING.md).
