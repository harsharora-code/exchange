# Local exchange Redis transports

| Purpose                             | Redis mechanism | Name                              |
| ----------------------------------- | --------------- | --------------------------------- |
| Create/cancel commands              | Streams         | `exchange:orders`                 |
| Prepared fills/database persistence | Streams         | `exchange:persistence`            |
| Execution results                   | Streams         | `exchange:trades`                 |
| Balance results                     | Streams         | `exchange:balances`               |
| Live public prices/depth            | Pub/Sub         | `exchange:market-data`            |
| Active sessions                     | Cache with TTL  | `session:<token hash>`            |
| Local emails/scheduled jobs         | BullMQ          | `bull:emails`, `bull:maintenance` |

`enqueueOrder` uses deduplicated XADD publication after the API saves its SQL request/outbox. The engine uses consumer groups, pending recovery and XACK after persistence. No runtime order path uses LPUSH/BRPOP. The DB worker commits prepared fills and ledger entries, then publishes result outboxes and public snapshots. The result projection consumer saves private inbox rows/receipts before XACK.

Command and persistence Streams use generated Redis IDs plus stable deduplication keys. Result Streams use `<engine sequence>-0` and compare/add publication. Duplicate delivery cannot settle twice because command processing and its result commit in one SQL transaction. Public Pub/Sub intentionally has no replay/ACK; initial and reconnect snapshots come from committed SQL.

`@repo/redis/client` shares a lazy nonblocking connection per process. Pub/Sub owns a dedicated duplicate connection. BullMQ uses explicitly constructed ioredis connections from `@repo/jobs/queues`. `REDIS_NAMESPACE` prefixes test keys/channels; isolated full-flow tests set it automatically.

From the root, run `bun run demo:setup`, `bun run dev:exchange`, and `bun run test:flow`. The setup preserves legacy list/history keys rather than deleting them. Tests remove only their unique namespace, never the shared database. See [the full testing and Postman guide](../../docs/LOCAL_TESTING.md).
