# Local background worker

Run `bun run jobs:start`, or `bun run dev:exchange` for the whole demo. BullMQ `emails` jobs create idempotent PostgreSQL `LocalEmail` records. Users can read only their own inbox at `/settings` or `GET /api/exchange/notifications`. There is no SMTP/API email provider, and no external message is sent.

BullMQ `maintenance` runs a five-second `market-clock` scheduler. It publishes a Pub/Sub clock notification for rolling market statistics and records execution in `BackgroundRun`. The worker also connects to Kraken's public Spot WebSocket ticker and OHLC channels and relays USD reference updates through Redis Pub/Sub. These external prices are informational only; they do not enter local matching, settlement, balances, or the ledger. If the provider is unavailable, the worker reconnects with backoff and the rest of the worker remains available.

The scheduler uses BullMQ's [Job Schedulers API](https://docs.bullmq.io/guide/job-schedulers/). Queue and worker connections are constructed explicitly following its [connection guidance](https://docs.bullmq.io/guide/connections).
