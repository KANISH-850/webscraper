# Scheduler Implementation Report (Milestone 6)

## Capabilities

Implemented in `backend/src/services/orchestration/scheduler.ts` and exposed via `/api/schedules`:

- **Supported Frequencies**:
  - `INTERVAL_MINUTES` (1–1440 minutes)
  - `HOURLY` (`0 * * * *`)
  - `DAILY` (`0 0 * * *`)
  - `WEEKLY` (`0 0 * * 1`)
  - `CRON` (validated custom cron expressions)
- **Validation**:
  - Cron syntax parsed and verified using `cron-parser` v5 (`CronExpressionParser.parse`).
  - IANA time zones validated via `Intl.DateTimeFormat`.
  - Invalid cron expressions or time zones fail fast with HTTP 400 (`INVALID_CRON`, `INVALID_TIMEZONE`).
- **BullMQ Integration**:
  - Uses BullMQ v5 `upsertJobScheduler` and `removeJobScheduler` when Redis is available.
  - Durable metadata (`next_run_at`, `last_run_at`, `last_status`, `enabled`, `overlap_policy`, `misfire_policy`) stored in `ScraperSchedule`.
- **Lifecycle Safeguards**:
  - Users can create, edit, pause, resume, manually trigger, and delete schedules.
  - Disabled schedules clear `next_run_at` and return `SCHEDULE_DISABLED` without enqueuing jobs.
  - Deleted schedules remove the BullMQ scheduler entry and return `SCHEDULE_DELETED`.
- **Overlap & Misfire Policies**:
  - `overlap_policy: "SKIP"` (default) skips triggering if a `QUEUED`, `RUNNING`, or `RETRYING` job already exists for the same scraper.
  - `misfire_policy: "RUN_ONCE"` / `"SKIP"` stored per schedule for downtime recovery semantics.
  - Minute-granularity idempotency keys (`schedule:<id>:<YYYY-MM-DDTHH:mm>`) prevent duplicate jobs for the same scheduled slot.
