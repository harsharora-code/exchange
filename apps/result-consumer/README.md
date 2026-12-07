# Engine result consumer

The current demo runs this private projection inside `apps/db-worker`; `bun run consumer:start` now starts that combined worker. Results come from `exchange:trades`. Do not also start this package's older standalone entry point for the same group. See [the current full-flow guide](../../docs/LOCAL_TESTING.md).

This worker reads `exchange:engine:results`, validates against the authoritative SQL EngineEvent, commits a ResultReceipt and private UserEngineEvent updates, then XACKs Redis. It never changes orders, balances, trades or the ledger: settlement stays in the engine.

## Run

From the repository root, after installing dependencies and deploying migrations:

```sh
docker compose up -d postgres redis
bun run dev:exchange
```

This starts web, engine, result-consumer and websocket. `bun run consumer:start` starts only the consumer; `bun run consumer:test` runs its integration tests. The stable group is `exchange:user-events:v1`. Instances have unique names and share the group; newly created groups consume retained backlog from `0`.

```text
Engine settlement + EngineEvent -> Redis result stream
  -> XREADGROUP -> validate -> SQL receipt + private user updates -> commit -> XACK
  -> authenticated GET /api/exchange/events
```

## Code map

| File                     | Responsibility                                                                    |
| ------------------------ | --------------------------------------------------------------------------------- |
| `src/index.ts`           | Run/retry and shut down after the current entry                                   |
| `src/consumer.ts`        | Read batches, reclaim pending deliveries, acknowledge or quarantine independently |
| `src/protocol.ts`        | Validate version, IDs, exact decimals, correlation and payload bounds             |
| `src/handler.ts`         | Compare the source snapshot, deduplicate and save private updates atomically      |
| `tests/consumer.test.ts` | PostgreSQL/Redis privacy, concurrency, recovery, rollback and cursor tests        |

## Recovery and privacy

A canonical JSON hash detects conflicting payloads without depending on object-key order. A unique `(consumerGroup, eventId)` receipt commits with every affected user's inbox update. A crash after commit but before XACK causes redelivery without duplicate updates or repeated settlement.

Each recipient gets only their orders/balances and their own order ID/side for fills. Counterparty user/order IDs and request idempotency keys are excluded. Only the incoming request's owner receives request correlation. The HTTP API never exposes the original multi-account snapshot.

Database/handler failures leave entries pending. XAUTOCLAIM recovers entries idle at least 30 seconds, continuing its scan cursor across batches. Malformed/unsupported results and snapshots that disagree with SQL go to `exchange:engine:results:dead:exchange:user-events:v1`. A Redis script writes the dead letter and XACKs the original atomically; failed quarantine leaves the original pending. Invalid entries do not block the rest of a batch. Transient failures are retained, not discarded after an arbitrary retry count.

Deleted pending payloads stop the process for investigation. Do not trim/delete retained history without accounting for pending entries and every consumer. Complete Redis/group loss needs operational reconciliation/replay from SQL; automatic history reconstruction is not implemented. Shutdown finishes the current handler/acknowledgement and leaves the rest of an already-read batch pending. Logs contain counts/metadata, not private payloads.

## Postman

With an authenticated session cookie:

```http
GET http://localhost:3000/api/exchange/events?after=0&limit=50
```

Response: `{ "data": { "events": [], "nextCursor": "0", "hasMore": false } }`.

Submit an order, then poll this endpoint for a `USER_ENGINE_RESULT`. Rejected orders also produce updates, so funding is not required to test delivery. Use nextCursor as the next request's after value. Limit defaults to 50 and is bounded to 1–100; unknown parameters, including userId, are rejected. Identity comes from the authenticated session.

An event's sequence is the engine sequence; cursor is its inbox delivery ID. Recovery can deliver an older engine sequence later. A separate transaction advisory lock serializes inbox ID allocation until commit, so late deliveries get later cursors and pagination cannot skip them. Delivery order alone does not imply newer financial state. The frontend refreshes a consistent current account snapshot on each delivered batch instead of applying historical event balances. Demo funding requests refresh through the same shared account provider and emit no engine-result event.

## Inspect

```sh
docker compose exec redis redis-cli XINFO GROUPS exchange:engine:results
docker compose exec redis redis-cli XPENDING exchange:engine:results exchange:user-events:v1
docker compose exec redis redis-cli XLEN exchange:engine:results:dead:exchange:user-events:v1
bun run consumer:test
```

Tests apply actual migrations in a random PostgreSQL schema and use unique temporary local Redis streams, deleting only their own test data. PostgreSQL needs schema-creation permission. ENGINE_TEST_DATABASE_URL and ENGINE_TEST_REDIS_URL can select test services. The web HTTP smoke test also waits for a consumed private result.

`apps/websocket` delivers this private inbox over authenticated WebSocket connections, with ACK/reconnect cursors. It reads the inbox rather than competing for this worker's Redis group. Its guest public market-data path reads committed orders/trades directly and never broadcasts these private inbox payloads. See [its Postman guide](../websocket/README.md) and [the frontend integration guide](../web/README.md#live-account-integration).
