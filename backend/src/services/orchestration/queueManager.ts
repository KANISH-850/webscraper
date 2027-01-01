import { Queue, JobsOptions } from 'bullmq';
import { prisma } from '../../lib/prisma';
import { getRedisConnectionOptions, checkRedisHealth } from '../../lib/redis';
import { JobType, ORCHESTRATION_CONFIG, OrchestrationJobData } from './types';
import { jobEventBus } from './eventBus';

export const MAIN_QUEUE_NAME = 'jobs';

let sharedQueue: Queue<OrchestrationJobData> | null = null;
const activeAbortControllers = new Map<string, AbortController>();

export function registerAbortController(jobExecutionId: string, controller: AbortController) {
  activeAbortControllers.set(jobExecutionId, controller);
}

export function unregisterAbortController(jobExecutionId: string) {
  activeAbortControllers.delete(jobExecutionId);
}

export function getAbortController(jobExecutionId: string): AbortController | undefined {
  return activeAbortControllers.get(jobExecutionId);
}

export function getQueue(prefixOverride?: string): Queue<OrchestrationJobData> {
  if (prefixOverride) {
    return new Queue<OrchestrationJobData>(MAIN_QUEUE_NAME, {
      connection: getRedisConnectionOptions() as any,
      prefix: prefixOverride,
    }) as any;
  }
  if (!sharedQueue) {
    sharedQueue = new Queue<OrchestrationJobData>(MAIN_QUEUE_NAME, {
      connection: getRedisConnectionOptions() as any,
      prefix: ORCHESTRATION_CONFIG.queuePrefix,
    }) as any;
  }
  return sharedQueue!;
}

export async function closeQueue(): Promise<void> {
  if (sharedQueue) {
    await sharedQueue.close().catch(() => {});
    sharedQueue = null;
  }
}

export interface EnqueueJobRequest {
  scraperId: string;
  jobType?: JobType;
  priority?: number; // 1 (highest) to 10 (lowest)
  idempotencyKey?: string;
  scheduleId?: string;
  runId?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  isDemoFailure?: boolean;
  extractionPromptOverride?: string;
  autoHeal?: boolean;
  htmlOverride?: string;
  exportFormat?: 'json' | 'csv';
  queueOverride?: Queue<OrchestrationJobData>;
}

export async function enqueueJob(req: EnqueueJobRequest): Promise<{
  job: any;
  duplicate: boolean;
  queuedInRedis: boolean;
}> {
  const jobType: JobType = req.jobType || 'SCRAPER_EXECUTION';
  const priority = Math.min(10, Math.max(1, req.priority ?? 5));
  const timeoutMs = req.timeoutMs ?? ORCHESTRATION_CONFIG.defaultTimeoutMs;
  const maxAttempts = req.maxAttempts ?? ORCHESTRATION_CONFIG.defaultMaxAttempts;

  // Idempotency check in durable Prisma store
  if (req.idempotencyKey) {
    const existing = await prisma.jobExecution.findUnique({
      where: { idempotency_key: req.idempotencyKey },
    });
    if (existing) {
      return { job: existing, duplicate: true, queuedInRedis: false };
    }
  }

  // Ensure scraper exists
  const scraper = await prisma.scraper.findUnique({ where: { id: req.scraperId } });
  if (!scraper) {
    throw new Error('SCRAPER_NOT_FOUND: Scraper does not exist.');
  }

  // Verify Redis availability BEFORE inserting if using default queue
  if (!req.queueOverride) {
    const redisHealth = await checkRedisHealth(2000);
    if (!redisHealth.healthy) {
      const err: any = new Error(
        `REDIS_UNAVAILABLE: Cannot enqueue job because Redis is unreachable (${redisHealth.host}:${redisHealth.port}). Start Redis with \`docker compose up -d redis\`.`
      );
      err.code = 'REDIS_UNAVAILABLE';
      err.status = 503;
      throw err;
    }
  }

  const created = await prisma.jobExecution.create({
    data: {
      scraper_id: req.scraperId,
      schedule_id: req.scheduleId || null,
      run_id: req.runId || null,
      idempotency_key: req.idempotencyKey || null,
      job_type: jobType,
      status: 'QUEUED',
      priority,
      current_stage: 'QUEUED',
      progress: 0,
      max_attempts: maxAttempts,
      timeout_ms: timeoutMs,
    },
  });

  const payload: OrchestrationJobData = {
    jobExecutionId: created.id,
    scraperId: req.scraperId,
    runId: req.runId,
    scheduleId: req.scheduleId,
    jobType,
    priority,
    idempotencyKey: req.idempotencyKey,
    timeoutMs,
    isDemoFailure: req.isDemoFailure,
    extractionPromptOverride: req.extractionPromptOverride,
    autoHeal: req.autoHeal ?? true,
    htmlOverride: req.htmlOverride,
    exportFormat: req.exportFormat,
  };

  const queue = req.queueOverride || getQueue();
  const bullOpts: JobsOptions = {
    jobId: created.id,
    priority,
    attempts: maxAttempts,
    backoff: {
      type: 'exponential',
      delay: ORCHESTRATION_CONFIG.defaultBackoffDelayMs,
    },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  };

  try {
    const bullJob = await queue.add(jobType, payload, bullOpts);
    const updated = await prisma.jobExecution.update({
      where: { id: created.id },
      data: { bull_job_id: String(bullJob.id || created.id) },
    });

    await jobEventBus.publish({
      jobId: created.id,
      eventType: 'JOB_QUEUED',
      stage: 'QUEUED',
      message: `Job ${jobType} queued with priority ${priority}`,
      progress: 0,
      metadata: { jobType, priority, scraperId: req.scraperId, scheduleId: req.scheduleId },
    });

    return { job: updated, duplicate: false, queuedInRedis: true };
  } catch (err: any) {
    await prisma.jobExecution.update({
      where: { id: created.id },
      data: {
        status: 'FAILED',
        failure_code: 'QUEUE_ENQUEUE_ERROR',
        failure_message: err?.message || 'Failed to add job to Redis queue',
        completed_at: new Date(),
      },
    });
    throw err;
  }
}

export async function cancelJob(jobExecutionId: string, queueOverride?: Queue<OrchestrationJobData>): Promise<{
  job: any;
  cooperative: boolean;
  message: string;
}> {
  const existing = await prisma.jobExecution.findUnique({ where: { id: jobExecutionId } });
  if (!existing) {
    throw new Error('JOB_NOT_FOUND');
  }

  if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(existing.status)) {
    return {
      job: existing,
      cooperative: false,
      message: `Job is already in terminal state ${existing.status}.`,
    };
  }

  const controller = activeAbortControllers.get(jobExecutionId);
  if (controller) {
    controller.abort();
  }

  // Try removing from BullMQ if still waiting/delayed
  try {
    const queue = queueOverride || getQueue();
    const bullJob = await queue.getJob(existing.bull_job_id || jobExecutionId);
    if (bullJob) {
      const state = await bullJob.getState();
      if (state === 'waiting' || state === 'delayed' || state === 'prioritized') {
        await bullJob.remove();
      }
    }
  } catch {
    // Redis may be temporarily unreachable; DB cancellation flag still persists
  }

  const isRunning = existing.status === 'RUNNING' || existing.status === 'RETRYING';
  const updated = await prisma.jobExecution.update({
    where: { id: jobExecutionId },
    data: {
      cancellation_requested: true,
      ...(isRunning
        ? { current_stage: 'CANCELLING' }
        : { status: 'CANCELLED', current_stage: 'CANCELLED', completed_at: new Date() }),
    },
  });

  await jobEventBus.publish({
    jobId: jobExecutionId,
    eventType: isRunning ? 'CANCELLATION_REQUESTED' : 'JOB_CANCELLED',
    stage: isRunning ? 'CANCELLING' : 'CANCELLED',
    message: isRunning
      ? 'Cooperative cancellation requested for running job.'
      : 'Queued job cancelled and removed from queue.',
    progress: isRunning ? existing.progress : 100,
  });

  return {
    job: updated,
    cooperative: isRunning,
    message: isRunning
      ? 'Cancellation signal sent. In-flight network/browser operations abort cooperatively at safe checkpoints.'
      : 'Job cancelled immediately.',
  };
}

export async function retryFailedJob(jobExecutionId: string, queueOverride?: Queue<OrchestrationJobData>) {
  const existing = await prisma.jobExecution.findUnique({ where: { id: jobExecutionId } });
  if (!existing) throw new Error('JOB_NOT_FOUND');
  if (!['FAILED', 'CANCELLED'].includes(existing.status)) {
    throw new Error(`JOB_NOT_RETRYABLE: Job status is ${existing.status}.`);
  }

  return enqueueJob({
    scraperId: existing.scraper_id,
    jobType: existing.job_type as JobType,
    priority: existing.priority,
    scheduleId: existing.schedule_id || undefined,
    timeoutMs: existing.timeout_ms,
    maxAttempts: existing.max_attempts,
    queueOverride,
  });
}

export async function getQueueMetrics(prefixOverride?: string) {
  const redisHealth = await checkRedisHealth(1500);
  let bullCounts: Record<string, number> = {
    waiting: 0,
    active: 0,
    delayed: 0,
    completed: 0,
    failed: 0,
  };

  if (redisHealth.healthy) {
    try {
      const queue = prefixOverride ? getQueue(prefixOverride) : getQueue();
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
      bullCounts = {
        waiting: counts.waiting || 0,
        active: counts.active || 0,
        delayed: counts.delayed || 0,
        completed: counts.completed || 0,
        failed: counts.failed || 0,
      };
      if (prefixOverride) await queue.close();
    } catch {
      // Leave zeros if count fails
    }
  }

  const [
    queuedDb,
    runningDb,
    completedDb,
    failedDb,
    cancelledDb,
    retryingDb,
    recentCompleted,
    scheduledRuns,
    healAttempts,
    aiAgg,
  ] = await Promise.all([
    prisma.jobExecution.count({ where: { status: 'QUEUED' } }),
    prisma.jobExecution.count({ where: { status: 'RUNNING' } }),
    prisma.jobExecution.count({ where: { status: 'COMPLETED' } }),
    prisma.jobExecution.count({ where: { status: 'FAILED' } }),
    prisma.jobExecution.count({ where: { status: 'CANCELLED' } }),
    prisma.jobExecution.count({ where: { status: 'RETRYING' } }),
    prisma.jobExecution.findMany({
      where: { status: 'COMPLETED' },
      select: { queue_wait_ms: true, duration_ms: true, attempt_count: true },
      orderBy: { completed_at: 'desc' },
      take: 100,
    }),
    prisma.jobExecution.findMany({
      where: { job_type: 'SCHEDULED_EXECUTION' },
      select: { status: true },
      take: 200,
    }),
    prisma.healingAttempt.findMany({
      select: { status: true },
      take: 200,
    }),
    prisma.aIUsageLog.aggregate({
      _count: { id: true },
      _sum: { estimated_cost_usd: true, total_tokens: true },
    }),
  ]);

  const waits = recentCompleted.map(j => j.queue_wait_ms).filter((n): n is number => typeof n === 'number');
  const durations = recentCompleted.map(j => j.duration_ms).filter((n): n is number => typeof n === 'number');
  const avgQueueWaitMs = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : 0;
  const avgDurationMs = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0;
  const totalRetries = recentCompleted.reduce((acc, j) => acc + Math.max(0, j.attempt_count - 1), 0);

  const schedTerminal = scheduledRuns.filter(j => ['COMPLETED', 'FAILED'].includes(j.status));
  const scheduledSuccessRate = schedTerminal.length
    ? Math.round((schedTerminal.filter(j => j.status === 'COMPLETED').length / schedTerminal.length) * 100)
    : null;

  const healTerminal = healAttempts.filter(h => ['SUCCESS', 'FAILED'].includes(h.status));
  const healingSuccessRate = healTerminal.length
    ? Math.round((healTerminal.filter(h => h.status === 'SUCCESS').length / healTerminal.length) * 100)
    : null;

  const totalJobs = Math.max(1, completedDb + failedDb + cancelledDb);

  return {
    redis: redisHealth,
    queueDepth: bullCounts.waiting + bullCounts.delayed,
    activeJobs: redisHealth.healthy ? bullCounts.active : runningDb,
    queuedJobs: redisHealth.healthy ? bullCounts.waiting + bullCounts.delayed : queuedDb,
    completedJobs: completedDb,
    failedJobs: failedDb,
    cancelledJobs: cancelledDb,
    retryingJobs: retryingDb,
    retryCount: totalRetries,
    avgQueueWaitMs,
    avgExecutionDurationMs: avgDurationMs,
    scheduledSuccessRate,
    healingSuccessRate,
    aiUsage: {
      totalRequests: aiAgg._count.id,
      totalTokens: aiAgg._sum.total_tokens || 0,
      totalCostUsd: Math.round((aiAgg._sum.estimated_cost_usd || 0) * 1_000_000) / 1_000_000,
      avgRequestsPerJob: Math.round((aiAgg._count.id / totalJobs) * 100) / 100,
    },
    bullCounts,
  };
}
