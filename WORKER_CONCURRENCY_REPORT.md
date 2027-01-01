# Worker Concurrency Report (Milestone 6)

## Distributed Coordination (`backend/src/services/orchestration/concurrency.ts`)

`ConcurrencyCoordinator` enforces multi-level limits using Redis atomic primitives (Lua scripts for safe token-checked lock release and semaphore acquire/release), with an atomic in-memory fallback for isolated unit testing without Redis:

| Limit | Default Env Var | Default | Purpose |
| --- | --- | --- | --- |
| Global worker concurrency | `WORKER_CONCURRENCY` | `4` | Max simultaneous jobs per worker process |
| Per-scraper lock | `PER_SCRAPER_MAX_CONCURRENCY` | `1` | Prevents overlapping executions of the same scraper |
| Per-domain semaphore | `PER_DOMAIN_MAX_CONCURRENCY` | `2` | Prevents excessive simultaneous requests to one target domain |
| Browser semaphore | `BROWSER_MAX_CONCURRENCY` | `2` | Caps simultaneous Playwright browser instances |
| Healing lock | (per scraper) | `1` | Prevents duplicate simultaneous healing runs |

## Worker Execution Pipeline

Each worker (`backend/src/services/orchestration/worker.ts`) runs:
1. Check cancellation flag prior to starting.
2. Acquire distributed per-scraper lock and per-domain semaphore.
3. Record `JobAttempt` and transition `JobExecution` to `RUNNING`.
4. Load scraper configuration and active versioned plan.
5. Select and run extraction via `ExtractionRouter`.
6. Evaluate data quality (`evaluateDataQuality`), profile dataset, and quarantine rejected results.
7. Trigger eligible self-healing (`orchestrateHealing`) with AI budget enforcement (`GLOBAL` and `scraper:<id>`).
8. Persist accepted results idempotently in a Prisma transaction.
9. Publish final status (`COMPLETED`, `FAILED`, `RETRYING`, or `CANCELLED`) and `JobEvent` stream entries.
10. Emit deduplicated notifications out-of-band.

## Graceful Shutdown & Resource Cleanup

`backend/src/worker.ts` traps `SIGINT` and `SIGTERM`, clears heartbeat timers, closes the BullMQ worker gracefully so in-flight jobs finish or release locks cleanly, and disconnects Redis connections.
