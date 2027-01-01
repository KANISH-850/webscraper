import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../lib/prisma';
import { checkRedisHealth } from '../lib/redis';
import { ConcurrencyCoordinator } from '../services/orchestration/concurrency';
import { enqueueJob, cancelJob } from '../services/orchestration/queueManager';
import { processOrchestrationJob } from '../services/orchestration/worker';
import {
  buildCronExpression,
  validateTimezone,
  validateAndComputeNextRun,
  createSchedule,
  setScheduleEnabled,
  deleteSchedule,
  triggerScheduleIfDue,
} from '../services/orchestration/scheduler';
import { jobEventBus } from '../services/orchestration/eventBus';
import {
  validateWebhookUrl,
  signWebhookPayload,
  emitNotification,
} from '../services/notificationService';
import { executeScraperLifecycle } from '../services/executionLifecycle';
import { ExtractionRouter } from '../services/extractionRouter';
import { createConfigVersion } from '../services/configVersioning';

// Controlled mock adapter helper for deterministic lifecycle tests
function makeMockRouter(records: any[], options?: { status?: 'SUCCESS' | 'FAILED'; html?: string; failureCode?: any; errorMessage?: string }) {
  const mockAdapter: any = {
    method: 'DIRECT_HTTP' as const,
    isAvailable: () => true,
    execute: async () => ({
      status: options?.status || 'SUCCESS',
      method: 'DIRECT_HTTP' as const,
      sourceUrl: 'https://example.com/m6',
      finalUrl: 'https://example.com/m6',
      html: options?.html,
      records,
      durationMs: 12,
      failureCode: options?.failureCode,
      errorMessage: options?.errorMessage,
      provenance: { adapter: 'DIRECT_HTTP', fetchedAt: new Date().toISOString() },
      retryEligible: false,
    }),
  };
  return new ExtractionRouter({
    DIRECT_HTTP: mockAdapter,
    STRUCTURED_DATA: { ...mockAdapter, method: 'STRUCTURED_DATA', isAvailable: () => false },
    BROWSER: { ...mockAdapter, method: 'BROWSER', isAvailable: () => false },
    BRIGHT_DATA: { ...mockAdapter, method: 'BRIGHT_DATA', isAvailable: () => false },
  });
}

function makeFakeQueue() {
  const added: any[] = [];
  const store = new Map<string, any>();
  return {
    added,
    add: async (name: string, data: any, opts: any) => {
      const id = opts?.jobId || `fake-${added.length + 1}`;
      const job = {
        id,
        name,
        data,
        opts,
        getState: async () => 'waiting',
        remove: async () => { store.delete(id); },
      };
      added.push(job);
      store.set(id, job);
      return job;
    },
    getJob: async (id: string) => store.get(id) || null,
  } as any;
}

test('M6 Scheduler: validates cron expressions, intervals, and IANA timezones', () => {
  assert.equal(buildCronExpression({ frequencyType: 'INTERVAL_MINUTES', intervalMinutes: 15 }), '*/15 * * * *');
  assert.equal(buildCronExpression({ frequencyType: 'HOURLY' }), '0 * * * *');
  assert.equal(buildCronExpression({ frequencyType: 'DAILY' }), '0 0 * * *');
  assert.equal(buildCronExpression({ frequencyType: 'WEEKLY' }), '0 0 * * 1');
  assert.equal(buildCronExpression({ frequencyType: 'CRON', cronExpression: '30 9 * * 1-5' }), '30 9 * * 1-5');

  assert.throws(() => buildCronExpression({ frequencyType: 'INTERVAL_MINUTES', intervalMinutes: 0 }));
  assert.equal(validateTimezone('UTC'), true);
  assert.equal(validateTimezone('Asia/Kolkata'), true);
  assert.equal(validateTimezone('Mars/Phobos'), false);

  const next = validateAndComputeNextRun('0 * * * *', 'UTC');
  assert.ok(next instanceof Date && next.getTime() > Date.now());
  assert.throws(() => validateAndComputeNextRun('invalid cron', 'UTC'));
});

test('M6 Scheduler: create, pause, resume, delete, and prevent disabled schedule execution', async () => {
  const scraper = await prisma.scraper.create({
    data: {
      url: `https://example.com/m6-sched-${Date.now()}`,
      name: 'M6 Schedule Test',
      extraction_prompt: 'Extract items',
      collector_id: 'test_collector',
    },
  });

  const sched = await createSchedule({
    scraperId: scraper.id,
    name: 'Hourly Sync',
    frequencyType: 'HOURLY',
    timezone: 'UTC',
  });
  assert.equal(sched.enabled, true);
  assert.ok(sched.next_run_at);

  const paused = await setScheduleEnabled(sched.id, false);
  assert.equal(paused.enabled, false);
  assert.equal(paused.next_run_at, null);

  const blocked = await triggerScheduleIfDue(sched.id);
  assert.equal(blocked.triggered, false);
  assert.equal(blocked.reason, 'SCHEDULE_DISABLED');

  const resumed = await setScheduleEnabled(sched.id, true);
  assert.equal(resumed.enabled, true);
  assert.ok(resumed.next_run_at);

  const del = await deleteSchedule(sched.id);
  assert.equal(del.deleted, true);

  const afterDel = await triggerScheduleIfDue(sched.id);
  assert.equal(afterDel.triggered, false);
  assert.equal(afterDel.reason, 'SCHEDULE_DELETED');

  await prisma.scraper.delete({ where: { id: scraper.id } });
});

test('M6 Concurrency: per-scraper lock and per-domain/browser semaphores prevent overlap', async () => {
  const coord = new ConcurrencyCoordinator(null, 'm6test');
  const lock1 = await coord.acquireScraperLock('scraper-1', 5000);
  assert.ok(lock1);
  const lock2 = await coord.acquireScraperLock('scraper-1', 5000);
  assert.equal(lock2, null, 'Overlapping lock for same scraper must be rejected');
  await lock1.release();

  const lock3 = await coord.acquireScraperLock('scraper-1', 5000);
  assert.ok(lock3, 'Lock must be acquirable after release');
  await lock3.release();

  const s1 = await coord.acquireDomainSlot('example.com', 2, 5000);
  const s2 = await coord.acquireDomainSlot('example.com', 2, 5000);
  const s3 = await coord.acquireDomainSlot('example.com', 2, 5000);
  assert.ok(s1 && s2);
  assert.equal(s3, null, 'Domain semaphore must enforce limit');
  await s1.release();
  await s2.release();
});

test('M6 Queue & Idempotency: duplicate idempotencyKey returns existing job without double enqueue', async () => {
  const scraper = await prisma.scraper.create({
    data: {
      url: `https://example.com/m6-idem-${Date.now()}`,
      name: 'M6 Idempotency Test',
      extraction_prompt: 'Extract items',
      collector_id: 'test_collector',
    },
  });

  const fakeQueue = makeFakeQueue();
  const key = `idem-key-${Date.now()}`;

  const first = await enqueueJob({
    scraperId: scraper.id,
    jobType: 'SCRAPER_EXECUTION',
    priority: 2,
    idempotencyKey: key,
    queueOverride: fakeQueue,
  });
  const second = await enqueueJob({
    scraperId: scraper.id,
    jobType: 'SCRAPER_EXECUTION',
    priority: 2,
    idempotencyKey: key,
    queueOverride: fakeQueue,
  });

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(first.job.id, second.job.id);
  assert.equal(fakeQueue.added.length, 1, 'BullMQ queue should only receive one job');

  // Test cancellation of queued job
  const cancelled = await cancelJob(first.job.id, fakeQueue);
  assert.equal(cancelled.job.status, 'CANCELLED');

  await prisma.scraper.delete({ where: { id: scraper.id } });
});

test('M6 Lifecycle: hybrid router -> quality gate -> quarantine -> healing -> AI budget enforcement', async () => {
  const scraper = await prisma.scraper.create({
    data: {
      url: `https://example.com/m6-lifecycle-${Date.now()}`,
      name: 'M6 Lifecycle Test',
      extraction_prompt: 'Extract quotes',
      collector_id: 'test_collector',
    },
  });

  await createConfigVersion({
    scraperId: scraper.id,
    plan: {
      record_type: 'quote',
      container_selector: '.quote',
      fields: [{ name: 'text', description: 'Quote text', selector: '.text', type: 'string' }],
    },
    repairMethod: 'INITIAL',
    validationOutcome: 'VALID',
    activate: true,
  });

  await prisma.dataQualityPolicy.create({
    data: {
      scraper_id: scraper.id,
      rules_json: JSON.stringify([{ id: 'REQ_TEXT', field: 'text', type: 'required', severity: 'CRITICAL' }]),
      weights_json: JSON.stringify({}),
      min_accept_score: 70,
    },
  });

  // 1. Valid dataset should be accepted & persisted idempotently
  const okRouter = makeMockRouter([{ text: 'Hello world', _provenance: { adapter: 'DIRECT_HTTP' } }]);
  const okOutcome = await executeScraperLifecycle({
    scraperId: scraper.id,
    router: okRouter,
    autoHeal: false,
  });
  assert.equal(okOutcome.accepted, true);
  assert.equal(okOutcome.data.length, 1);

  // Re-running same runId must prevent duplicate result persistence
  const replayOutcome = await executeScraperLifecycle({
    scraperId: scraper.id,
    runId: okOutcome.run.id,
    router: okRouter,
    autoHeal: false,
  });
  assert.equal(replayOutcome.duplicatePrevented, true);
  const resultCount = await prisma.scraperResult.count({ where: { run_id: okOutcome.run.id } });
  assert.equal(resultCount, 1);

  // 2. Rejected dataset must be quarantined & NOT persisted in ScraperResult
  const badRouter = makeMockRouter([{ wrongField: 'missing text' }], { html: '<html><body><div>no match</div></body></html>' });
  await prisma.aIBudget.upsert({
    where: { scope: `scraper:${scraper.id}` },
    create: { scope: `scraper:${scraper.id}`, daily_budget_usd: 0.01, daily_spent_usd: 1.0, monthly_budget_usd: 10, monthly_spent_usd: 1.0 },
    update: { daily_budget_usd: 0.01, daily_spent_usd: 1.0 },
  });

  let aiCalled = false;
  const badOutcome = await executeScraperLifecycle({
    scraperId: scraper.id,
    router: badRouter,
    autoHeal: true,
    aiAnalyzer: async () => {
      aiCalled = true;
      throw new Error('Should not be called when AI budget is exhausted');
    },
  });

  assert.equal(badOutcome.accepted, false);
  assert.ok(badOutcome.quarantinedId, 'Rejected dataset must be quarantined');
  const badAcceptedCount = await prisma.scraperResult.count({ where: { run_id: badOutcome.run.id } });
  assert.equal(badAcceptedCount, 0, 'Rejected dataset must never be persisted as accepted ScraperResult');
  assert.equal(aiCalled, false, 'AI analyzer must not run when AI budget is exhausted');
  assert.equal(badOutcome.healingResult?.stage, 'AI_BUDGET_EXHAUSTED');

  await prisma.aIBudget.deleteMany({ where: { scope: `scraper:${scraper.id}` } });
  await prisma.aIUsageLog.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.quarantinedDataset.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.dataQualityPolicy.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.dataQualityReport.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.datasetProfile.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.scraperRun.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.scraper.delete({ where: { id: scraper.id } });
});

test('M6 Worker: processes job, persists JobAttempt & JobEvent, sanitizes secrets, handles permanent failure', async () => {
  const scraper = await prisma.scraper.create({
    data: {
      url: `https://example.com/m6-worker-${Date.now()}`,
      name: 'M6 Worker Test',
      extraction_prompt: 'Extract items',
      collector_id: 'test_collector',
    },
  });

  const fakeQueue = makeFakeQueue();
  const { job } = await enqueueJob({
    scraperId: scraper.id,
    jobType: 'SCRAPER_EXECUTION',
    priority: 1,
    queueOverride: fakeQueue,
  });

  const okRes = await processOrchestrationJob(
    {
      jobExecutionId: job.id,
      scraperId: scraper.id,
      jobType: 'SCRAPER_EXECUTION',
      priority: 1,
      timeoutMs: 10_000,
      autoHeal: false,
    },
    {
      attemptNumber: 1,
      workerId: 'test-worker-1',
      routerOverride: makeMockRouter([{ title: 'Record 1', url: 'https://example.com/1', id: '1', _provenance: { adapter: 'DIRECT_HTTP' } }]),
    }
  );
  assert.equal(okRes.status, 'COMPLETED');

  const events = await jobEventBus.replay(job.id);
  assert.ok(events.length >= 3);

  // Verify secret sanitization in JobEvent
  await jobEventBus.publish({
    jobId: job.id,
    eventType: 'SANITIZE_CHECK',
    message: 'Check redaction',
    metadata: { safe: 'ok', apiKey: 'SUPER_SECRET', token: 'ABC123' },
  });
  const latest = (await jobEventBus.replay(job.id)).pop();
  assert.equal(latest?.metadata?.safe, 'ok');
  assert.equal(latest?.metadata?.apiKey, undefined);
  assert.equal(latest?.metadata?.token, undefined);

  // Verify permanent failure (AUTHENTICATION_ERROR) is non-retryable (UnrecoverableError)
  const { job: failJob } = await enqueueJob({
    scraperId: scraper.id,
    jobType: 'SCRAPER_EXECUTION',
    priority: 3,
    queueOverride: fakeQueue,
  });
  await assert.rejects(
    () =>
      processOrchestrationJob(
        {
          jobExecutionId: failJob.id,
          scraperId: scraper.id,
          jobType: 'SCRAPER_EXECUTION',
          priority: 3,
          timeoutMs: 10_000,
          autoHeal: false,
        },
        {
          attemptNumber: 1,
          workerId: 'test-worker-1',
          routerOverride: makeMockRouter([], {
            status: 'FAILED',
            failureCode: 'AUTHENTICATION_ERROR',
            errorMessage: '401 Unauthorized',
          }),
        }
      ),
    /AUTHENTICATION_ERROR/
  );
  const failedRow = await prisma.jobExecution.findUnique({ where: { id: failJob.id } });
  assert.equal(failedRow?.status, 'FAILED');
  assert.equal(failedRow?.failure_code, 'AUTHENTICATION_ERROR');

  await prisma.notification.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.dataQualityReport.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.datasetProfile.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.scraperRun.deleteMany({ where: { scraper_id: scraper.id } });
  await prisma.scraper.delete({ where: { id: scraper.id } });
});

test('M6 Notifications & Webhooks: deduplicates alerts, blocks SSRF URLs, signs payloads', async () => {
  assert.equal(validateWebhookUrl('https://hooks.example.com/notify').valid, true);
  assert.equal(validateWebhookUrl('http://127.0.0.1:8080/hook').valid, false);
  assert.equal(validateWebhookUrl('http://169.254.169.254/latest/meta-data').valid, false);

  const sig1 = signWebhookPayload('{"hello":"world"}', 'secret');
  const sig2 = signWebhookPayload('{"hello":"world"}', 'secret');
  assert.equal(sig1, sig2);
  assert.equal(sig1.length, 64);

  const dedupKey = `m6-notif-test-${Date.now()}`;
  const n1 = await emitNotification({
    eventType: 'SCRAPER_FAILURE',
    severity: 'ERROR',
    title: 'Test Failure',
    message: 'First occurrence',
    dedupKey,
  });
  const n2 = await emitNotification({
    eventType: 'SCRAPER_FAILURE',
    severity: 'ERROR',
    title: 'Test Failure',
    message: 'Duplicate within window',
    dedupKey,
  });

  assert.equal(n1.created, true);
  assert.equal(n2.created, false);
  assert.equal(n2.deduplicated, true);

  await prisma.notification.deleteMany({ where: { dedup_key: dedupKey } });
});

test('M6 Redis Health Check: reports availability clearly without crashing', async () => {
  const health = await checkRedisHealth(800);
  assert.ok(['connected', 'unavailable', 'error'].includes(health.status));
  assert.equal(typeof health.healthy, 'boolean');
});
