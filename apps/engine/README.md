# Axiom in-memory matching engine

This local demo consumes create/cancel commands from Redis Streams, keeps resting orders in memory, selects makers by price/FIFO, computes fill quantities/prices and emits prepared plans to a separate DB worker. The DB worker validates the plan and commits all order, trade, reservation and ledger effects atomically. See [the local full-flow guide](../../docs/LOCAL_TESTING.md).

From the root:

```sh
bun run demo:setup
bun run dev:exchange
```

The launcher starts all five processes. `bun run engine:start` runs only the matching process; requests remain PENDING until `bun run db-worker:start` is also running. No automatic signup funding is issued. Claim practice funds explicitly from `/portfolio`.

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Start the Stream-consuming matching loop |
| `src/command-worker.ts` | Recover command publication, consume/claim Stream deliveries, journal/publish plans, acknowledge persisted commands |
| `src/order-book.ts` | Rebuild the in-memory book, apply committed result updates, select price/FIFO makers and calculate fills |
| `src/engine.ts` | DB-worker financial transaction: validate planned fills, reserve, settle, cancel and save the immutable result |
| `src/results.ts` | Transactional result snapshot and ordered outbox publisher, invoked by the DB worker |
| `src/ledger.ts` | Balanced transfers between AVAILABLE/RESERVED buckets and per-order holds |
| `src/money.ts` | Exact decimal calculations and NUMERIC(38,18) bounds |

## Flow and recovery

The API commits the PENDING request and SQL command before XADD publication. The matching process recovers missing command notifications from that SQL outbox when Redis returns. Consumer groups retain unacknowledged deliveries. The earliest unprocessed SQL command determines execution order even when concurrent API publications arrive out of order.

On startup the book is reconstructed from committed OPEN/PARTIALLY_FILLED orders and the engine sequence in one consistent SQL snapshot. Committed EngineEvent updates then keep it synchronized. A plan records the command ID, expected sequence, ordered maker IDs, fills, remaining quantity and stop reason. It is saved to the command journal before deduplicated publication to `exchange:persistence`.

The DB worker checks the plan against its journal, validates its expected sequence and committed maker state, and applies all effects under the accounting lock. Any failed transaction leaves the command unprocessed for retry. Duplicate plans cannot reserve, trade or release funds twice. Only after commit can persistence/order deliveries be acknowledged. Stale plans are invalidated and prepared again. A stopped engine does not prevent the DB worker from applying an already-journaled plan.

This implementation permits one uncommitted command at a time to make local pause/restart testing straightforward. It does not assume unpersisted balance changes are durable. The direct SQL selection path remains available only as the core regression harness; the launched application uses prepared in-memory plans.

## Trading rules

- LIMIT and IOC MARKET orders; post-only LIMIT orders reject if they would take liquidity.
- Best price first, then engine arrival sequence at equal prices; executions use the maker's price.
- Market tick/lot, minimum value, active asset/market and storage-bound validation.
- Per-order reservations, partial fills, immediate buy-side price-improvement refunds and cancellation of only the remaining hold.
- Self-trades stop/reject the incoming remainder while retaining the resting order.
- At most 100 matches per command; any incoming remainder is cancelled when the bound is reached.
- Exact decimal strings across API/event boundaries; financial calculations use a separate 100-digit Decimal constructor.
- Balanced journal entries per asset, nonnegative customer balances and transactional rollback.

Run `bun run engine:test` for the core accounting/matching regression suite. Run `bun run build` followed by `bun run test:flow` for actual HTTP → Streams → in-memory matching → DB worker → Pub/Sub/private delivery, including FIFO, self-trade prevention, paused workers and restart replay.
