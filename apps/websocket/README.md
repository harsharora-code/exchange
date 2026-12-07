# Authenticated WebSocket delivery

Current local architecture: private sessions use Redis TTL, and public market updates arrive through Redis Pub/Sub from the DB worker. See [the five-process testing guide](../../docs/LOCAL_TESTING.md). SQLite stores users/passwords, not active sessions.

This service delivers the private UserEngineEvent inbox created by result-consumer. It shares the existing cex_session authentication store with Next.js and reads only the authenticated user's records. It never consumes the result consumer's Redis group or repeats financial settlement.

## Run

From the repository root:

```sh
bun install
docker compose up -d postgres redis
bun run dev:exchange
```

This starts web, engine, result-consumer and websocket. `bun run ws:start` starts only WebSocket delivery. Defaults are loopback host 127.0.0.1 and port 3001; WEBSOCKET_HOST and WEBSOCKET_PORT can change them. No database migration is needed for delivery itself. Existing inbox migrations and market seeding must already be applied.

If APP_ORIGIN is configured, it is the only accepted browser Origin. Otherwise the service accepts http://localhost:3000 and http://127.0.0.1:3000. Origins must use HTTP/HTTPS. Use TLS/wss and an appropriate reverse proxy when deploying beyond a local demo. The current SQLite auth store must be shared with the web process; multi-host deployment needs a shared session store. Moving auth implementation to packages/auth preserves the existing apps/web/.data/auth.sqlite user data; sign in again for a Redis session. AUTH_DB_PATH can select the same absolute database for both services.

## Postman: connect and receive a result

1. Log in through POST http://127.0.0.1:3000/api/auth/login with the existing JSON email/password body. Include Content-Type: application/json and Origin: http://127.0.0.1:3000.
2. Copy the cex_session cookie from the response. Create a Postman WebSocket request to:

```text
ws://127.0.0.1:3001/ws?after=0
```

3. Add these WebSocket request headers before connecting:

```http
Origin: http://127.0.0.1:3000
Cookie: cex_session=<session-cookie-value>
```

4. Connect. READY confirms successful authentication. Submit an order through the existing authenticated HTTP order endpoint. After engine processing and result consumption, EVENT delivers the order update. Rejected orders also produce events, so funding is not required to test the transport.
5. After successfully handling an EVENT, send its cursor back as a text JSON message:

```json
{ "type": "ACK", "cursor": "<cursor-from-EVENT>" }
```

6. Save that successfully handled cursor on the client. Reconnect with ?after=<saved-cursor> to replay any later inbox updates. after must be 0 or a cursor belonging to the authenticated user. Keep cursor state scoped to the user; do not reuse another account's cursor.

There is no userId subscription parameter and no token query parameter. The cookie determines identity. Missing/invalid sessions are rejected with HTTP 401 before upgrade; missing/foreign Origins return 403. Invalid paths/queries/cursors return 404/400. Multiple process/user connections are capped (default 100 total, five per user); excess upgrades return 429.

## Server messages

```json
{
  "type": "READY",
  "version": 1,
  "cursor": "0",
  "windowSize": 50,
  "heartbeatMs": 15000
}
```

```json
{
  "type": "EVENT",
  "cursor": "123",
  "data": {
    "type": "USER_ENGINE_RESULT",
    "eventId": "engine:42",
    "sequence": "42"
  }
}
```

EVENT.data is the complete private result payload already returned by the inbox API, including only the user's orders, fills, balances and their own request correlation. The example above abbreviates it.

```json
{ "type": "CAUGHT_UP", "cursor": "123" }
```

CAUGHT_UP means currently available inbox records have been sent, not that the client has acknowledged them. The connection stays open for new records. The server polls each active connection's durable inbox every 250ms, so delivery survives process restarts and works across delivery instances without Redis group routing races.

ACKs are cumulative and must name a cursor already delivered on that connection. Duplicate acknowledgement of the last acknowledged cursor is harmless. At most 50 EVENT messages remain unacknowledged; delivery pauses until ACKs make room. Excess socket buffering closes with 1013. Messages are limited to 1KiB and only text ACKs are accepted. Unsupported messages/forged ACKs close with 1008; oversized messages close with 1009. Transport ping/pong runs every 15 seconds and terminates dead clients.

The service checks session validity before reading and again before sending each batch. Idle/blocked connections are checked during the polling cycle as well. Logout or expiry closes with 4401; log in again rather than blindly reconnecting that session. Temporary delivery/database failure closes with 1013; reconnect with backoff from the last successfully handled cursor. Graceful server shutdown closes with 1001.

The private protocol is at-least-once delivery: a disconnect before the client saves its applied cursor can replay an event. Deduplicate by eventId/cursor. Inbox cursor tracks delivery order, while engine sequence and balance version track financial-state freshness. The frontend treats events as invalidations and reads a consistent current account snapshot before acknowledging received cursors, so old event balances cannot overwrite newer state. It resnapshots on reconnect and focus, and refreshes demo funding through the same account provider. See [the frontend integration guide](../web/README.md#live-account-integration). Funding events remain separate work.

## Public market snapshots

The same service serves guest `/market-data` subscriptions with the same allowed Origin rules and no authentication requirement. Omit parameters for ticker statistics, or use `/market-data?marketId=BTC_USDC&interval=15m&group=0.1` for book/trades/candles. Intervals are `15m`, `1H`, `4H`, `1D`; the default is `1H`. `group` is optional and must be an exact multiple of the market tick. Unknown/repeated parameters, tokens and user IDs are rejected. No ACK or subscription message is sent by the client: each `MARKET_SNAPSHOT` frame fully replaces public state. An unknown market or invalid grouping closes with 1008; temporary data failures close with 1013. Reconnect for a fresh snapshot.

`src/public-market.ts` refreshes shared topics on Redis Pub/Sub updates and the BullMQ market clock, then broadcasts a coherent SQL snapshot; it never sends private result payloads. Snapshots contain version, global engine sequence, asOf, marketId, interval, group, tickers, book, trades and candles. Sequence is not a contiguous per-market counter. Unchanged content is not resent just to update asOf. Connections receive native heartbeat checks and slow-client buffering limits. Public topics are capped at 64 and public connections at 20 per remote address; public/private sockets share the total connection cap. Configure a reverse proxy/TLS and appropriate edge rate limits for deployment. See [the public market-data guide](../web/README.md#public-market-data) for field semantics and frontend recovery.

## Code and checks

| File                       | Responsibility                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------ |
| src/server.ts              | Authenticated upgrade, user-bound inbox delivery, ACK window, heartbeat and shutdown |
| src/index.ts               | Local configuration/startup and shutdown signals                                     |
| packages/auth/src/store.ts | Shared SQLite users and Redis TTL sessions                                                |
| packages/db/src/inbox.ts   | Shared user-bound HTTP/WebSocket inbox query and cursor validation                   |
| tests/websocket.test.ts    | Isolated auth, privacy, replay, flow control and engine/consumer integration tests   |
| scripts/smoke.ts           | Actual HTTP session/order → engine → consumer → WebSocket, resume and logout test    |

```sh
bun run ws:test
bun run check-types
# With all four application processes running:
bun run ws:smoke
```

Integration tests use a temporary PostgreSQL schema, local Redis stream and SQLite auth database, removing only their own fixtures. The smoke test targets localhost only and creates an unfunded example.test account and rejected order. It prints no session credentials. GET http://127.0.0.1:3001/health returns minimal service metadata without auth/session details.
