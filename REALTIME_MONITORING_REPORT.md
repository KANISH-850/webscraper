# Real-Time Monitoring Report (Milestone 6)

## Architecture Choice: Server-Sent Events (SSE)

SSE was selected over WebSockets because job progress updates are unidirectional (server -> browser), work over standard HTTP/1.1 without extra dependencies, and natively support browser reconnection (`EventSource` + `Last-Event-ID`).

## Implementation

- **Event Bus (`backend/src/services/orchestration/eventBus.ts`)**:
  - Persists every emitted event to `JobEvent` in Prisma.
  - Sanitizes metadata recursively, stripping any keys matching `/api[-_]?key|secret|token|password|authorization|cookie|credential/i` and truncating oversized strings.
  - Broadcasts live events to `job:<id>` and `job:*` subscribers.
- **Endpoints (`backend/src/routes/jobs.ts`)**:
  - `GET /api/jobs/:id/stream`: SSE stream with historical replay (`Last-Event-ID` or `?since=` query parameter) and 15-second keepalive heartbeats.
  - `GET /api/jobs/all/stream`: Multiplexed SSE stream powering the Automation Center timeline.
  - `GET /api/jobs/:id/events`: JSON replay endpoint.

## Published Lifecycle Events

`JOB_QUEUED`, `WORKER_STARTED`, `EXECUTION_STARTED`, `EXTRACTION_METHOD_SELECTED`, `PAGE_EXTRACTED`, `VALIDATION_STARTED`, `QUALITY_ISSUE_DETECTED`, `DATASET_QUARANTINED`, `HEALING_INITIATED`, `REPAIR_CANDIDATE_VALIDATED`, `RESULTS_PERSISTED`, `JOB_RETRYING`, `CANCELLATION_REQUESTED`, `JOB_CANCELLED`, `JOB_TIMED_OUT`, `JOB_COMPLETED`, `JOB_FAILED`.

## System Health & Operational Metrics

- `GET /api/system/health`: Reports independent statuses for `database`, `redis`, `workers`, `brightData`, `gemini`, and `groq`. Returns `healthy`, `degraded` (when Redis is down but DB is up), or `unhealthy` (DB down, HTTP 503).
- `GET /api/system/metrics`: Returns real queue depth, active/queued/completed/failed/cancelled counts, retry counts, average queue wait, average execution duration, scheduled success rate, healing success rate, and AI usage per job.
- `GET /api/system/workers`: Lists live worker heartbeats and concurrency settings.
