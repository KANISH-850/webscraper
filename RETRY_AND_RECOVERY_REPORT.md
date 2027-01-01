# Retry and Recovery Report (Milestone 6)

## Centralized Failure-Driven Retry Policy

Workers delegate retry decisions to the existing `classifyFailure()` service (`backend/src/services/failureClassifier.ts`):

| Failure Category | Example Codes | Retry Eligible | Healing Eligible | Handling |
| --- | --- | --- | --- | --- |
| Transient network/server | `NETWORK_TIMEOUT`, `WEBSITE_UNAVAILABLE` | Yes | No | Bounded exponential backoff via BullMQ |
| Provider rate limits | `RATE_LIMIT_ERROR` | Yes | No | Bounded exponential backoff via BullMQ |
| Concurrency contention | `CONCURRENT_EXECUTION_PREVENTED`, `DOMAIN_CONCURRENCY_LIMIT` | Yes | No | Deferred retry up to `max_attempts` |
| Auth / config errors | `AUTHENTICATION_ERROR`, `COLLECTOR_NOT_FOUND`, `PROVIDER_CONFIGURATION_ERROR` | **No** | **No** | Terminal `UnrecoverableError` immediately |
| Structural / quality | `SELECTOR_DRIFT`, `SCHEMA_DRIFT`, `EMPTY_EXTRACTION`, `DATA_QUALITY_DEGRADATION` | No | Yes | Quarantined; routed to `orchestrateHealing` |
| AI budget exhaustion | `AI_BUDGET_EXHAUSTED` | No | No | Stopped cleanly; critical alert emitted |

## Bounded Retries & Backoff

- Default `JOB_MAX_ATTEMPTS=3` (configurable per job or env var).
- Exponential backoff delay starting at `JOB_BACKOFF_DELAY_MS=2000`.
- Every attempt is recorded durably in `JobAttempt` with `attempt_number`, `status`, `error_code`, `error_message`, and `duration_ms`.

## Cooperative Cancellation & Timeouts

- `cancelJob()` marks `cancellation_requested=true`, removes queued/delayed jobs from BullMQ immediately, and aborts the active `AbortController` for running jobs.
- Execution duration is bounded by `timeout_ms` (`JOB_TIMEOUT_MS=120000` default); timeouts abort cooperatively and release all locks/semaphores in `finally`.
- Incomplete, cancelled, or timed-out jobs are never marked `COMPLETED`.

## Idempotency & Crash Recovery

- Execution requests and scheduled slots accept `idempotencyKey`, enforced via a unique database constraint on `JobExecution.idempotency_key`.
- `executeScraperLifecycle()` checks existing `ScraperResult` rows inside a Prisma transaction before persisting, preventing duplicate accepted records on worker retries or replays.
