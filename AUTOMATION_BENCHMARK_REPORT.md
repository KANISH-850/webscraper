# Automation Benchmark Report (Milestone 6)

## Environment

- **Node.js**: `v24.18.0`
- **OS**: Windows (`win32`)
- **CPUs**: 12 logical cores
- **Database**: SQLite via Prisma 5.22.0 (`backend/prisma/dev.db`)
- **Redis Available During Run**: `false` (Docker daemon was not running; ran in `in-process-worker-harness` mode using the real `processOrchestrationJob` worker pipeline, real Prisma persistence, and `ConcurrencyCoordinator`)

> Real Redis-backed BullMQ load throughput is NOT claimed here. Run `docker compose up -d redis` and re-run `cd backend && npx tsx src/benchmarks/automationBenchmark.ts` to measure Redis-backed numbers in your target environment.

## Workload

- **Script**: `backend/src/benchmarks/automationBenchmark.ts`
- **Sample size**: `12` concurrent `SCRAPER_EXECUTION` jobs
- **Max concurrent workers**: `4`
- **Simulated extraction latency**: `30 ms` per job

## Run 1 — Distinct Target Domains (`bench-0..11.example.com`)

| Metric | Measured Value |
| --- | --- |
| Total jobs submitted | `12` |
| Completed | `12` |
| Failed | `0` |
| Duplicate accepted results | `0` |
| Peak active workers | `4` |
| Wall-clock time | `2,779 ms` |
| Average job duration | `862 ms` |
| Throughput | `4.32 jobs/sec` |
| Process RSS delta | `+8.6 MB` |

## Run 2 — Same Target Domain (`example.com`, Per-Domain Limit = 2)

| Metric | Measured Value |
| --- | --- |
| Total jobs submitted | `12` |
| Completed | `2` |
| Rejected by `DOMAIN_CONCURRENCY_LIMIT` | `10` |
| Duplicate accepted results | `0` |
| Peak active workers | `4` |
| Wall-clock time | `778 ms` |

This confirms the per-domain semaphore strictly prevents more than `PER_DOMAIN_MAX_CONCURRENCY=2` simultaneous executions against the same target hostname.

## Redis Unavailability Behavior

When Redis is unreachable:
- `GET /api/system/health` returns `status: "degraded"` with `redis: "unavailable"` and clear instructions to run `docker compose up -d redis`.
- `POST /api/jobs` and `POST /api/scrapers/:id/run-async` fail fast with HTTP `503` and `code: "REDIS_UNAVAILABLE"` rather than hanging or silently dropping jobs.
- `backend/src/worker.ts` logs a clear error and exits cleanly with non-zero status.
