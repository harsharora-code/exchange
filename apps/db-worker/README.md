# Local database worker

Run `bun run db-worker:start` from the root or use `bun run dev:exchange` for all services. This worker consumes `exchange:persistence` plans, validates them against `EngineCommand.plan` and the expected engine sequence, and commits matching results, reservations, balances and ledger records in one transaction. The financial routines live in `apps/engine/src/engine.ts`; the running engine itself only prepares in-memory fills and emits plans.

After commit, this worker publishes the SQL outbox to `exchange:trades` and `exchange:balances`, publishes sanitized market snapshots over Pub/Sub, and runs the existing private result projection consumer. It enqueues local trade-email jobs using BullMQ. Delivery and retries are idempotent; malformed or mismatched persistence messages are quarantined. A stale plan is invalidated and prepared again against the current sequence.

Use `bun run test:flow` for the real-process integration test. See [the local testing guide](../../docs/LOCAL_TESTING.md). Do not start the old standalone result-consumer entry point alongside this worker for the same group.
