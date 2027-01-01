# Job Orchestration Architecture (Milestone 6)

## Overview

HealScrape separates HTTP serving, recurring scheduling, queue storage, background worker execution, and durable business history without introducing unnecessary microservices:

- **API Server (`backend/src/index.ts`)**: Express 5 HTTP server exposing REST APIs and SSE event streams. Non-blocking execution via `POST /api/scrapers/:id/run-async` and `/api/jobs`.
- **Queue Layer (`backend/src/services/orchestration/queueManager.ts`)**: BullMQ + Redis (`healscrape:jobs` queue prefix configurable via `QUEUE_PREFIX`). Handles priority ordering, bounded retries, exponential backoff, and delayed execution.
- **Scheduler (`backend/src/services/orchestration/scheduler.ts`)**: Validates cron expressions (`cron-parser` v5) and IANA time zones, syncs recurring schedules with BullMQ `upsertJobScheduler` / `removeJobScheduler`, and persists schedule definitions in Prisma (`ScraperSchedule`).
- **Background Worker (`backend/src/services/orchestration/worker.ts`, `backend/src/worker.ts`)**: Configurable standalone worker process executing the full extraction, data quality, quarantine, healing, revalidation, idempotent persistence, and notification lifecycle.
- **Durable History (`backend/prisma/schema.prisma`)**: SQLite via Prisma 5.22.0 with a single shared database resolver (`backend/src/lib/prisma.ts`) ensuring API, scheduler, and worker always target the same database file regardless of working directory.

## Job Types & Lifecycle

Supported job types:
- `SCRAPER_EXECUTION`
- `SELF_HEALING`
- `DATA_REVALIDATION`
- `SCHEDULED_EXECUTION`
- `EXPORT`

Lifecycle states:
`QUEUED` -> `RUNNING` -> (`RETRYING` -> `RUNNING`)* -> `COMPLETED` | `FAILED` | `CANCELLED`

Authoritative records:
- **Redis / BullMQ**: Active queue execution state, locks, semaphores, and retry timers.
- **Prisma (`JobExecution`, `JobAttempt`, `JobEvent`)**: User-facing durable job history, attempt audit log, and sanitized event timeline.
- **Prisma (`ScraperRun`, `ScraperResult`)**: Remains the authoritative extraction run and accepted result record.

## Backward Compatibility

- Existing `POST /api/scrapers/:id/run` remains intact and returns the same contract (`{ run, data, plan, schema }`) while now executing through the verified `executeScraperLifecycle` pipeline (`ExtractionRouter` -> `evaluateDataQuality` -> `QuarantinedDataset`).
- New asynchronous execution uses `POST /api/scrapers/:id/run-async` (HTTP `202 Accepted`) returning `{ jobId, status, duplicate, streamUrl }`.
