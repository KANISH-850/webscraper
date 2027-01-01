# HealScrape — AI-Powered Self-Healing Web Scraper

HealScrape is a full-stack web scraping platform that automatically detects, diagnoses, and repairs failing web scrapers. By combining **Bright Data** (or direct HTTP + **Cheerio** for static sites) with **AI-driven extraction planning and diagnosis** (Groq / Google Gemini), HealScrape keeps data pipelines resilient when target websites change their HTML structure.

## Architecture & Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide React, Recharts
- **Backend**: Node.js, Express 5, TypeScript, Cheerio
- **Database**: SQLite with Prisma ORM (`backend/prisma/schema.prisma`)
- **Scraping**: Bright Data (Scraper Studio / Web Unlocker) with configurable direct HTTP fallback (`SCRAPER_ALLOW_DIRECT_FALLBACK=true`)
- **AI**: Groq SDK & Google Generative AI (`@google/generative-ai`)

## Key Features

- **Natural-Language Extraction Planning**: Generates CSS selector extraction plans from HTML and user prompts.
- **Schema Validation & Health Scoring**: Validates extracted records against expected schemas and tracks `health_score` (`N/A` when extraction has not occurred).
- **Self-Healing Workflow**: Detects structural/selector drift, diagnoses failures with AI, validates the repaired plan before persisting, and records `HealingAttempt` history.
- **Failure Classification & Guardrails**: Distinguishes `PROVIDER_CONFIGURATION_ERROR`, `AUTHENTICATION_ERROR`, `COLLECTOR_NOT_FOUND`, `RATE_LIMIT_ERROR`, `NETWORK_ERROR`, `SELECTOR_DRIFT`, `SCHEMA_DRIFT`, and `EMPTY_EXTRACTION`. Non-recoverable provider errors do not trigger AI self-healing.
- **SSRF Protection**: Blocks localhost, loopback (`127.0.0.1`, `::1`), cloud metadata (`169.254.169.254`), private IPv4 ranges, and `.local`/`.internal` hosts.

## Setup & Running Locally

### 1. Backend
```bash
cd backend
npm install
cp .env.example .env
# Configure DATABASE_URL, AI_API_KEY, and BRIGHT_DATA_API_KEY (or SCRAPER_ALLOW_DIRECT_FALLBACK=true)
npx prisma generate
npx prisma db push
npm run dev
```

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```

## Verification & Testing

- **Backend TypeScript**: `cd backend && npx tsc --noEmit`
- **Backend Tests (Milestones 1–6)**:
  ```bash
  cd backend && npx tsx --test src/__tests__/audit.test.ts src/__tests__/milestone2.test.ts src/__tests__/milestone3.test.ts src/__tests__/milestone4.test.ts src/__tests__/milestone5.test.ts src/__tests__/milestone6.test.ts
  ```
- **Automation Benchmark**: `cd backend && npx tsx src/benchmarks/automationBenchmark.ts`
- **Frontend Lint & Build**: `cd frontend && npm run lint && npm run build`

## Milestone 6: Automation, Scheduling & Job Orchestration

### 1. Start Redis via Docker Compose
```bash
docker compose up -d redis
```

### 2. Configure Environment (`backend/.env`)
See `backend/.env.example` for all Milestone 6 variables:
- `REDIS_URL` / `REDIS_HOST` / `REDIS_PORT`
- `QUEUE_PREFIX` (default `healscrape`)
- `WORKER_CONCURRENCY` (default `4`)
- `PER_SCRAPER_MAX_CONCURRENCY` (default `1`)
- `PER_DOMAIN_MAX_CONCURRENCY` (default `2`)
- `BROWSER_MAX_CONCURRENCY` (default `2`)
- `JOB_TIMEOUT_MS` (default `120000`)
- `JOB_MAX_ATTEMPTS` (default `3`)
- `JOB_BACKOFF_DELAY_MS` (default `2000`)
- `NOTIFICATION_DEDUP_WINDOW_SEC` (default `300`)
- `ADMIN_API_KEY` (optional; when set, guards mutating `/api/jobs`, `/api/schedules`, and `/api/notifications` endpoints)

### 3. Run the Background Worker
```bash
cd backend
npm run worker
```

### 4. Key Orchestration APIs
- `POST /api/scrapers/:id/run-async` — Enqueue an asynchronous scraper execution (`202 Accepted`).
- `GET /api/jobs`, `POST /api/jobs`, `GET /api/jobs/:id` — Manage background jobs.
- `POST /api/jobs/:id/cancel`, `POST /api/jobs/:id/retry` — Cancel or retry jobs.
- `GET /api/jobs/:id/stream` (or `/api/jobs/all/stream`) — Real-time SSE progress stream with replay.
- `GET/POST/PUT/DELETE /api/schedules`, `POST /api/schedules/:id/pause|resume|trigger` — Recurring schedules.
- `GET /api/notifications`, `POST /api/notifications/:id/read`, `GET/POST/DELETE /api/notifications/webhooks` — Alerts and signed webhooks.
- `GET /api/system/health`, `GET /api/system/metrics`, `GET /api/system/workers` — System health and operational metrics.

### 5. Frontend Automation Center
Navigate to `/automation` to monitor running/queued/completed/failed jobs, live SSE timeline, recurring schedules, worker/Redis health, and notifications.
