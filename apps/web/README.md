# Axiom web

For the current five-process local demo, use [the full-flow/Postman guide](../../docs/LOCAL_TESTING.md). Orders/cancels use Streams, the in-memory matching engine emits plans to a separate DB worker, public delivery uses Pub/Sub, sessions use Redis TTL, and BullMQ delivers notifications into the local inbox at `/settings`.

A responsive exchange frontend built with Next.js App Router, TypeScript, Tailwind CSS, Radix-based shadcn-style primitives, Lucide icons, and Lightweight Charts. Backpack Exchange informed the neutral palette, compact trading panels, and Buy/Sell interactions; Axiom uses its own identity and copy.

## Run locally

Requires Node.js 24+ (for built-in `node:sqlite`) and Bun. Install and run the application from the monorepo root:

```sh
bun install
bun run dev:exchange
```

Open `http://localhost:3000`. Create an account through `/signup`; there is no shared default password. Redis is required for active sessions and transports. Use `bun run demo:setup` for the loopback-only services and migrations. `dev:exchange` starts web, matching engine, DB worker, background worker and WebSocket delivery.

## Included

- `/trade/BTC_USDC`: market switcher, interval controls, resizable live candlestick chart, live order-book views, clickable prices, actual recent trades, Buy/Sell and Limit/Market forms, account activity tabs.
- `/markets`: search, price/change sorting, local watchlist, asset navigation.
- `/portfolio`: account balances interface and explicit pending states for custody/deposits/withdrawals.
- Demo funding on `/portfolio`: opt-in, one-time practice balances with server-owned amounts, concurrent-request protection and balanced issuance records.
- `/signup`, `/login`: validation, password visibility, errors, server sessions, safe post-login redirects.
- `/settings`: authenticated profile editing and logout.
- Dark/light themes, keyboard market search (`Ctrl/Cmd+K`), accessible Radix dialogs and tabs, mobile layouts, loading/error/empty states.

The exchange's last trade, volumes, and recent trades reflect committed local executions. The chart and order book open in a clearly labeled **Demo** view with 200 simulated candles per market and interval plus synthetic bid/ask depth. Demo levels are display-only and cannot prefill an order. Switch to **Exchange** for candles and order-book levels from committed local activity, or to **Kraken USD** for the separate external reference chart. Demo and Kraken prices never enter local matching or balances.

## Exchange integration

The functions in `server/services/exchange-service.ts` implement HTTP-facing orchestration and reads. The `ExchangeService` contract lives in `lib/exchange/types.ts` and covers:

```ts
createOrder(userId, request);
cancelOrder(userId, orderId);
getOrder(userId, orderId);
getDepth(symbol);
getOrders(userId);
getBalances(userId);
getFills(userId);
```

Next.js route files in `app/api/exchange` delegate to `server/controllers/exchange-controller.ts`. Controllers parse input and return HTTP responses, while services coordinate your core. `withExchangeAuth` in `server/utils/api-handler.ts` derives user identity from the server session and centralizes origin checks and error handling. Never accept a user ID from the browser. Monetary values cross this boundary as decimal strings. The core must enforce market precision, reservations, ownership, price constraints, idempotency, fees, and atomic settlement. Client estimates use JavaScript numbers only for presentation and must never authorize execution.

Next.js handles requests directly. Routes include `POST /api/exchange/order`, `GET /api/exchange/order/:orderId`, `DELETE /api/exchange/order/:orderId`, `GET /api/exchange/depth/:symbol`, and `GET /api/exchange/{account,balance,orders,fills}`. Order creation saves a PENDING request and durable EngineCommand, then publishes to Redis Streams. The in-memory matching engine sends prepared plans to the DB worker for atomic settlement. Reads return persisted data; cancellation returns 202 and completes asynchronously. Account views use WebSocket notifications to refresh execution outcomes. Public reads use `/api/market-data`; local notifications use `/api/exchange/notifications`.

```text
Browser → Next.js route → auth/error wrapper → controller → service
  → PostgreSQL request/outbox → Redis Stream → in-memory engine → persistence Stream → DB worker transaction
```

For example, the POST route is only:

```ts
export const POST = withExchangeAuth(createOrder);
```

Write HTTP parsing and response formatting in the controller; write request persistence and Prisma read orchestration in the service. Write matching/accounting logic in `apps/engine/src/engine.ts` and `ledger.ts`. See [the engine guide](../engine/README.md) for the processing rules and recovery design.

Prisma is provided by `@repo/db/client`; Redis is provided by `@repo/redis/client`. The order producer is `server/queues/order-queue.ts`. See `packages/db/README.md` and `packages/redis/README.md`. The API contract includes PENDING/REJECTED states and nullable market-order prices.

## Demo funding

Set `DEMO_FUNDING_ENABLED=true` in the root `.env` for a dedicated local/demo database. After migrations and asset seeding, sign in and choose **Add demo funds** on `/portfolio`. Each account can claim **10,000 USDC, 0.1 BTC, 1 ETH and 10 SOL once**. The card shows the grant status and refreshes account balances after a successful claim. Available/reserved USDC figures use the actual balance; portfolio-wide valuation is still unavailable.

`GET /api/exchange/demo-funding` returns enabled/claimed status and the fixed grant. `POST /api/exchange/demo-funding` accepts only `{}`, derives identity from the session, and returns 201 for the first claim or 200 for a replay. Both routes require authentication; POST also enforces same-origin. Supplying a user ID or amounts is rejected. When the flag is absent/false, status reports disabled and POST returns 403. The control is hidden in that mode. The flag can explicitly enable a production-mode _demo_ preview, so never enable it against real-funds data.

`server/services/demo-funding-service.ts` owns the transaction. It shares the engine's trading-state advisory lock, locks balance rows, records a unique `demo-funding:v1:<userId>` FUNDING transaction, credits customer AVAILABLE balances, and debits the SYSTEM demo-issuance account equally per asset. All four credits commit together; retries cannot reset spent or reserved balances. No automatic credit is added at signup and no funding request is sent through the order queue. This is fake-asset issuance for practice; custody and real deposit/withdrawal services remain separate.

## Consumed engine updates

The DB worker runs the private result consumer internally. Authenticated `GET /api/exchange/events?after=0&limit=50` reads only the session user's private inbox. Responses include events, nextCursor and hasMore. Use nextCursor as the next after value; this delivery cursor differs from engine sequence, so late recovered events remain visible. Unknown parameters (including userId), invalid cursors and limits outside 1–100 return 400. This projection never repeats settlement. See [the consumer guide](../result-consumer/README.md).

## Authentication

`lib/auth-store.ts` re-exports the shared auth package. SQLite stores users, salted scrypt password hashes and login/signup throttling. Active sessions use Redis entries keyed by a hash of the random token, with seven-day TTL and logout revocation. Cookies are HttpOnly, SameSite=Lax, and Secure in production-mode local previews. Protected settings are checked on the server. No credentials are stored in browser localStorage.

The default database is `apps/web/.data/auth.sqlite` when started from this directory. `.data/` is ignored by Git. `AUTH_DB_PATH` can set an absolute persistent database path. This local, single-server authentication implementation needs a persistent volume; use a shared database/session store before running multiple application instances. Node 24 currently emits an experimental warning for `node:sqlite`.

Set `APP_ORIGIN` to the canonical HTTPS frontend origin when behind a reverse proxy. Otherwise origin checks compare the incoming origin to the request host and protocol. See `.env.example`. Email verification, password recovery mail, OAuth, and MFA are not configured.

## WebSocket delivery

`dev:exchange` also starts `apps/websocket` on loopback port 3001. It authenticates the existing cex_session cookie using the shared packages/auth store and sends only that user's private inbox updates. No users/sessions are migrated or reissued: apps/web/lib/auth-store.ts re-exports the shared implementation, preserving existing imports and the auth.sqlite location. Session revocation/expiry closes active sockets. See [the WebSocket/Postman guide](../websocket/README.md) for Origin/Cookie headers, EVENT acknowledgements and reconnect cursors.

## Live account integration

`components/account-provider.tsx` creates one user-scoped store and WebSocket connection per signed-in tab, shared by the order form, account activity and portfolio. `lib/exchange/account-client.ts` handles delivery and recovery independently of React. The connection indicator shows Live updates, Connecting, Syncing, Reconnecting or Updates delayed. Clicking it refreshes the account; the account activity Refresh control remains available too.

On initial load, the provider fetches authenticated `GET /api/exchange/account`. Its `{ data: { userId, orders, balances, fills, cursor } }` response is a single PostgreSQL RepeatableRead snapshot with the latest committed private inbox cursor. It connects with `?after=<cursor>`. New EVENT frames are batched for 25ms and trigger another snapshot; cumulative ACKs name only received events covered by a successful snapshot. Events arriving during an earlier read cause another read if needed. Monetary values stay decimal strings.

The UI deliberately refreshes current state instead of merging historical event balances: delivery recovery may replay an older engine result after a newer fill or demo funding transaction. Snapshot identity is checked against the signed-in user, and expired sessions clear private state. Cursor state stays in memory and is discarded on logout/user changes. No browser token storage or userId subscription parameter is used.

Reconnect uses exponential backoff from 500ms to 10s and resnapshots before opening another connection. Focus, visibility return and browser online events also resynchronize. A 10s snapshot fallback runs while delivery is unavailable; healthy live connections do not poll account snapshots. Failed reads retain the last successful state and retry without acknowledging uncovered events. Order submission, cancellation and demo funding also request immediate refreshes through the shared provider. Funding does not emit an engine event, so funding initiated in another tab is observed on focus or manual refresh.

Local HTTP development defaults to `ws://<localhost-or-127.0.0.1>:3001/ws`. HTTPS deployments default to same-origin `wss://<host>/ws`; proxy that path to the WebSocket service. Set optional `NEXT_PUBLIC_WEBSOCKET_URL=wss://your-host/ws` for a different endpoint and rebuild the frontend, since Next.js embeds public environment variables during build. The browser sends its existing HttpOnly session cookie automatically; the socket host must receive that cookie, and its Origin must match the WebSocket server configuration.

## Public market data

Apply migrations with `bun run db:deploy` and regenerate with `bun run db:generate`, then start `bun run dev:exchange`. No external API key is required. `packages/db/src/market-data.ts` reads one RepeatableRead view of the global engine sequence, active market rules, aggregated OPEN/PARTIALLY_FILLED limit orders, and executed trades. It never reads balances, user inboxes or raw private engine-result payloads.

| Endpoint                                                                   | Response                                                                         |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET /api/market-data`                                                     | `{ data: MARKET_SNAPSHOT }` with all active ticker statistics, up to 100 markets |
| `GET /api/market-data?marketId=BTC_USDC&interval=15m`                      | One market's ticker, up to 50 levels per side, 50 recent trades and 200 candles  |
| `ws://127.0.0.1:3001/market-data`                                          | Guest ticker subscription; send the allowed frontend Origin header in Postman    |
| `ws://127.0.0.1:3001/market-data?marketId=BTC_USDC&interval=15m&group=0.1` | Full replacement market snapshots with optional price grouping                   |

For a selected market, `GET /api/reference-market?marketId=BTC_USDC&interval=1H` loads reference candles and price from Kraken Spot's public USD market. The background worker subscribes to Kraken's public ticker and OHLC WebSocket feeds and relays updates over Redis Pub/Sub to the public market-data WebSocket. Reference markets are USD pairs corresponding to this app's USDC markets; that USD quote does not mean a USD/USDC conversion is applied. External prices are informational and are never persisted or used for local trading. If a Kraken pair is unavailable, the reference chart shows it as unavailable while local market data continues to work.

Intervals are exactly `15m`, `1H`, `4H`, `1D`; default `1H`. Grouping defaults to the price increment, must be positive and an exact multiple of it. Bids group downward and asks upward using exact SQL integer division/remainders. Levels include `[price, remainingQuantity, cumulativeQuantity]`, best first; clicking a grouped level supplies its exact decimal price to the form. Taker BUY/SELL determines public trade color. Public trades expose trade ID/ordinal, price, quantity, side and time, with no user/order identities or request correlation. Unknown/repeated query parameters are rejected. Unknown/inactive markets return HTTP 404; invalid intervals/grouping return 400. Monetary values remain decimal strings.

Candles use UTC epoch-aligned buckets and durable trade ordinals for open/close ordering, including multiple fills with identical timestamps. They contain OHLC, base/quote volume and trade count; only buckets with actual trades are emitted. The rolling 24h ticker uses the most recent execution before the window as its reference, or the first execution in the window for a new market. High/low and volumes include only executions in the window. The last price remains the latest execution even after a quiet day; no executions means null price/high/low, zero volume and an empty chart. Sparklines use actual hourly closes in the last 24h and need at least two points. Market capitalization is omitted because it cannot be derived from local executions.

`apps/websocket/src/public-market.ts` subscribes to Redis Pub/Sub and refreshes shared topics when committed market updates arrive. The BullMQ market clock handles rolling statistics during quiet periods. New/reconnected viewers receive cached/current SQL snapshots; there is no continuous one-second market polling in the running application. Topics, connections and buffered output are bounded; native ping/pong detects dead peers. Public connections need an allowed Origin but no login, cursor or ACK. Private `/ws` authentication/ACK delivery stays separate.

The browser's shared catalog provider updates the markets list, market selector, ticker strip, search and footer. The terminal subscribes to its selected market/interval/group. `lib/exchange/market-client.ts` rejects stale sequence/timestamp responses and responses for another selection, reconnects with backoff, resynchronizes on focus/online, and uses a 10s HTTP fallback while disconnected. A live connection does not poll HTTP snapshots. Charts retain their viewport during live updates. A typed limit price stays fixed when the last price changes.

The default public WebSocket path is `/market-data` alongside `/ws`. Set optional `NEXT_PUBLIC_MARKET_DATA_URL=wss://your-host/market-data` when a proxy uses a different path; rebuild after changing it. In HTTPS deployments proxy both paths to the delivery service. This SQL snapshot design fits the current local/demo engine; high-throughput deployments should materialize candle/ticker projections and distribute incremental book updates rather than recomputing history per topic.

## Check

```sh
bun run check-types
bun run build
bun run test
```

With all five application processes, PostgreSQL and Redis running:

```sh
bun run test:smoke
```

The smoke script targets localhost only and creates a uniquely named test account under `example.test` in the local database. It verifies signup/login/logout, cookie flags, profile updates, origin rejection, protected routes, validation, durable order requests and account reads. Auth unit tests use and remove an isolated temporary database, testing password/session storage, restart persistence, expiration, revocation, throttling, and safe origins/redirects.

## Structure

```text
app/                  Pages, server auth checks, account API endpoints
components/           Trading, markets, portfolio, auth, settings
components/ui/        Editable shadcn-style Radix primitives
lib/auth-store.ts     Password/session persistence
lib/exchange/types.ts Exchange request/response contracts
lib/exchange/market-data.ts  Asset display metadata and formatting
lib/exchange/market-client.ts  Public snapshot and reconnect lifecycle
server/controllers/  Parse requests and format responses
server/services/     Durable order/cancel requests and account/depth reads
server/schemas/      Request validation
server/queues/       Redis Stream producer for exchange:orders
server/utils/        Auth/error wrapper and bounded JSON parsing
tests/                Auth, schema and live account client regression tests
scripts/smoke.mjs     Local HTTP integration checks
```

Auth and schema tests use tsx with Node's test runner and local Redis. HTTP smoke checks exercise authentication, validation, session revocation, body limits, durable order persistence/Streams, retry/conflict handling, reads, ownership and demo funding. They create local test accounts and requests; if demo funding is enabled, they claim a fixed fake grant and verify concurrent requests cannot issue it twice. The engine rejects the initial unfunded request. `bun run engine:test` from the root exercises actual fills, funding, issuance accounting and rollback protection in a temporary PostgreSQL schema.
