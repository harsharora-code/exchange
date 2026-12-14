# Axiom Exchange

The current target is a **local full-flow demo**. Start with [the local testing/Postman guide](docs/LOCAL_TESTING.md). Run `bun run demo:setup`, then `bun run dev:exchange`. The launcher starts web, an in-memory matching engine, DB worker, WebSocket service and BullMQ background worker. `bun run build && bun run test:flow` runs an isolated end-to-end test and writes `.test-results/full-flow.json`.

The application lives in `apps/web`, with Next.js serving both the frontend and API. The UI includes a Backpack-inspired terminal, markets/watchlists, portfolio, account settings, and server-backed email/password authentication. The dedicated spot engine in `apps/engine` implements matching, reservations, settlement, cancellation, and durable command recovery.

Use Node.js 24+ and Bun. From this repository:

```sh
bun install
docker compose up -d postgres redis
# Configure root .env from .env.example if needed.
bun run db:deploy
bun run db:seed
bun run dev:exchange
```

Open `http://localhost:3000`. This starts web, matching engine, DB worker, background worker and WebSocket together. HTTP orchestration lives in `apps/web/server/services/exchange-service.ts`; matching and accounting live in `apps/engine/src`. See [the engine guide](apps/engine/README.md), [the consumer guide](apps/result-consumer/README.md) and [the WebSocket/Postman guide](apps/websocket/README.md).

Prisma/PostgreSQL setup is now in [packages/db](packages/db/README.md). Its [schema](packages/db/prisma/schema.prisma) contains exchange records and accounting tables. Start PostgreSQL and apply the initial migration before using Prisma queries; users/passwords remain in SQLite and active sessions use Redis.

Order submission atomically saves a PENDING request and durable SQL command, then publishes to Redis Stream `exchange:orders`. The matching engine chooses fills from its in-memory order book and emits journaled plans to `exchange:persistence`. The DB worker validates and settles each plan atomically, publishes immutable results to `exchange:trades`/`exchange:balances`, and stores private inbox events. Failed command publication is recovered from the SQL request outbox. Sessions use Redis TTL cache; BullMQ handles local inbox notifications and scheduled jobs. No customer funds are minted on signup. See [the transport mapping](packages/redis/README.md).

For local practice, set `DEMO_FUNDING_ENABLED=true` in the root `.env`, sign in, open `/portfolio`, and click **Add demo funds**. Each account can claim 10,000 USDC, 0.1 BTC, 1 ETH and 10 SOL once. The fixed grant is recorded in a balanced ledger transaction against a system demo-issuance account; retries do not issue more funds. This opt-in is for a dedicated demo database, with no cash value. Leave it unset/false in any real-funds environment. See [the funding implementation](apps/web/server/services/demo-funding-service.ts).

---

The result consumer validates stream entries, commits deduplication receipts and private user inbox updates, then acknowledges Redis. Inspect consumed results with authenticated `GET /api/exchange/events?after=0&limit=50`; use nextCursor for the next page. `bun run consumer:start` runs only this worker; `bun run consumer:test` checks recovery/privacy. `apps/websocket` delivers that inbox at `ws://127.0.0.1:3001/ws?after=0` using the existing session cookie and an allowed Origin. The frontend shares one connection per signed-in tab across account views: events refresh a consistent `GET /api/exchange/account` snapshot before acknowledgement. It resynchronizes on reconnect/focus, retries temporary failures, and clears private state on logout or session expiry. `bun run ws:smoke` checks actual HTTP-to-WebSocket delivery, ACK/resume and logout. Settlement stays in the engine; see [the frontend integration guide](apps/web/README.md#live-account-integration).

Exchange-local public market data is available at unauthenticated `GET /api/market-data` and `ws://127.0.0.1:3001/market-data`. Add `?marketId=BTC_USDC&interval=15m` for book, trades and candles; omit parameters for all ticker statistics. Redis Pub/Sub triggers shared current snapshots using committed resting orders and executed trades. The chart and order book also have a clearly labeled client-side Demo view with 200 simulated candles and synthetic depth per market; these never enter exchange data or order submission. Separately, the chart can show Kraken Spot USD reference prices and candles via `GET /api/reference-market`; the background worker relays updates through Redis Pub/Sub. Demo and reference prices are not used for matching, settlement or balances. See [the public market-data guide](apps/web/README.md#public-market-data).

## Original workspace information

This Turborepo starter is maintained by the Turborepo core team.

## Using this example

Run the following command:

```sh
npx create-turbo@latest
```

## What's inside?

This Turborepo includes the following packages/apps:

### Apps and Packages

- `docs`: a [Next.js](https://nextjs.org/) app
- `web`: another [Next.js](https://nextjs.org/) app
- `@repo/ui`: a stub React component library shared by both `web` and `docs` applications
- `@repo/eslint-config`: `eslint` configurations (includes `@next/eslint-plugin-next` and `eslint-config-prettier`)
- `@repo/typescript-config`: `tsconfig.json`s used throughout the monorepo

Each package/app is 100% [TypeScript](https://www.typescriptlang.org/).

### Utilities

This Turborepo has some additional tools already setup for you:

- [TypeScript](https://www.typescriptlang.org/) for static type checking
- [ESLint](https://eslint.org/) for code linting
- [Prettier](https://prettier.io) for code formatting

### Build

To build all apps and packages, run the following command:

With [global `turbo`](https://turborepo.dev/docs/getting-started/installation#global-installation) installed (recommended):

```sh
cd my-turborepo
turbo build
```

Without global `turbo`, use your package manager:

```sh
cd my-turborepo
npx turbo build
bun exec turbo build
bun exec turbo build
```

You can build a specific package by using a [filter](https://turborepo.dev/docs/crafting-your-repository/running-tasks#using-filters):

With [global `turbo`](https://turborepo.dev/docs/getting-started/installation#global-installation) installed:

```sh
turbo build --filter=docs
```

Without global `turbo`:

```sh
npx turbo build --filter=docs
bun exec turbo build --filter=docs
bun exec turbo build --filter=docs
```

### Develop

To develop all apps and packages, run the following command:

With [global `turbo`](https://turborepo.dev/docs/getting-started/installation#global-installation) installed (recommended):

```sh
cd my-turborepo
turbo dev
```

Without global `turbo`, use your package manager:

```sh
cd my-turborepo
npx turbo dev
bun exec turbo dev
bun exec turbo dev
```

You can develop a specific package by using a [filter](https://turborepo.dev/docs/crafting-your-repository/running-tasks#using-filters):

With [global `turbo`](https://turborepo.dev/docs/getting-started/installation#global-installation) installed:

```sh
turbo dev --filter=web
```

Without global `turbo`:

```sh
npx turbo dev --filter=web
bun exec turbo dev --filter=web
bun exec turbo dev --filter=web
```

### Remote Caching

> [!TIP]
> Vercel Remote Cache is free for all plans. Get started today at [vercel.com](https://vercel.com/signup?utm_source=remote-cache-sdk&utm_campaign=free_remote_cache).

Turborepo can use a technique known as [Remote Caching](https://turborepo.dev/docs/core-concepts/remote-caching) to share cache artifacts across machines, enabling you to share build caches with your team and CI/CD pipelines.

By default, Turborepo will cache locally. To enable Remote Caching you will need an account with Vercel. If you don't have an account you can [create one](https://vercel.com/signup?utm_source=turborepo-examples), then enter the following commands:

With [global `turbo`](https://turborepo.dev/docs/getting-started/installation#global-installation) installed (recommended):

```sh
cd my-turborepo
turbo login
```

Without global `turbo`, use your package manager:

```sh
cd my-turborepo
npx turbo login
bun exec turbo login
bun exec turbo login
```

This will authenticate the Turborepo CLI with your [Vercel account](https://vercel.com/docs/concepts/personal-accounts/overview).

Next, you can link your Turborepo to your Remote Cache by running the following command from the root of your Turborepo:

With [global `turbo`](https://turborepo.dev/docs/getting-started/installation#global-installation) installed:

```sh
turbo link
```

Without global `turbo`:

```sh
npx turbo link
bun exec turbo link
bun exec turbo link
```

## Useful Links

Learn more about the power of Turborepo:

- [Tasks](https://turborepo.dev/docs/crafting-your-repository/running-tasks)
- [Caching](https://turborepo.dev/docs/crafting-your-repository/caching)
- [Remote Caching](https://turborepo.dev/docs/core-concepts/remote-caching)
- [Filtering](https://turborepo.dev/docs/crafting-your-repository/running-tasks#using-filters)
- [Configuration Options](https://turborepo.dev/docs/reference/configuration)
- [CLI Usage](https://turborepo.dev/docs/reference/command-line-reference)
