import { Worker, Job, UnrecoverableError } from 'bullmq';
import os from 'os';
import { prisma } from '../../lib/prisma';
import { getRedisConnectionOptions, createRedisClient } from '../../lib/redis';
import { ORCHESTRATION_CONFIG, OrchestrationJobData } from './types';
import { MAIN_QUEUE_NAME, registerAbortController, unregisterAbortController } from './queueManager';
import { jobEventBus } from './eventBus';
import { ConcurrencyCoordinator } from './concurrency';
import { executeScraperLifecycle } from '../executionLifecycle';
import { orchestrateHealing } from '../healingOrchestrator';
import { classifyFailure } from '../failureClassifier';
import { emitNotification } from '../notificationService';
import { evaluateDataQuality } from '../quality/qualityEngine';

const workerHeartbeats = new Map<string, { workerId: string; status: string; activeJobs: number; lastSeen: string; concurrency: number }>();

export function getActiveWorkersInfo() {
  const cutoff = Date.now() - 30_000;
  return Array.from(workerHeartbeats.values()).filter(w => new Date(w.lastSeen).getTime() >= cutoff);
}

export async function processOrchestrationJob(
  data: OrchestrationJobData,
  options: {
    attemptNumber: number;
    workerId: string;
    coordinator?: ConcurrencyCoordinator;
    routerOverride?: any;
    aiAnalyzerOverride?: any;
  }
): Promise<{ status: string; runId?: string; summary: Record<string, any> }> {
  const { jobExecutionId, scraperId, jobType, timeoutMs } = data;
  const { attemptNumber, workerId } = options;
  const coordinator = options.coordinator || new ConcurrencyCoordinator(null);

  const jobRecord = await prisma.jobExecution.findUnique({ where: { id: jobExecutionId } });
  if (!jobRecord) {
    throw new UnrecoverableError(`JobExecution ${jobExecutionId} not found.`);
  }

  if (jobRecord.cancellation_requested || jobRecord.status === 'CANCELLED') {
    await prisma.jobExecution.update({
      where: { id: jobExecutionId },
      data: { status: 'CANCELLED', current_stage: 'CANCELLED', completed_at: new Date() },
    });
    return { status: 'CANCELLED', summary: { reason: 'Cancelled before worker started.' } };
  }

  // Acquire distributed per-scraper lock to prevent overlapping executions
  const scraperLock = await coordinator.acquireScraperLock(scraperId, timeoutMs + 10_000);
  if (!scraperLock) {
    throw new Error(`CONCURRENT_EXECUTION_PREVENTED: Scraper ${scraperId} is already running.`);
  }

  let domainLease: any = null;
  let attemptRow: any = null;
  const controller = new AbortController();
  registerAbortController(jobExecutionId, controller);

  const timeoutHandle = setTimeout(() => {
    controller.abort(new Error(`EXECUTION_TIMEOUT: Exceeded ${timeoutMs}ms limit.`));
  }, timeoutMs);

  const startTime = Date.now();
  const queueWaitMs = jobRecord.started_at
    ? jobRecord.queue_wait_ms
    : Math.max(0, startTime - jobRecord.created_at.getTime());

  try {
    // Load scraper config
    const scraper = await prisma.scraper.findUnique({ where: { id: scraperId } });
    if (!scraper) {
      throw new UnrecoverableError(`SCRAPER_NOT_FOUND: ${scraperId}`);
    }

    // Domain concurrency slot
    try {
      const domain = new URL(scraper.url).hostname;
      domainLease = await coordinator.acquireDomainSlot(domain, ORCHESTRATION_CONFIG.perDomainMaxConcurrency, timeoutMs + 10_000);
      if (!domainLease) {
        throw new Error(`DOMAIN_CONCURRENCY_LIMIT: Too many concurrent requests to ${domain}.`);
      }
    } catch (e: any) {
      if (e?.message?.startsWith('DOMAIN_CONCURRENCY_LIMIT')) throw e;
    }

    // Record JobAttempt & update JobExecution -> RUNNING
    attemptRow = await prisma.jobAttempt.upsert({
      where: { job_id_attempt_number: { job_id: jobExecutionId, attempt_number: attemptNumber } },
      create: {
        job_id: jobExecutionId,
        attempt_number: attemptNumber,
        status: 'RUNNING',
        worker_id: workerId,
      },
      update: {
        status: 'RUNNING',
        worker_id: workerId,
        started_at: new Date(),
      },
    });

    await prisma.jobExecution.update({
      where: { id: jobExecutionId },
      data: {
        status: 'RUNNING',
        worker_id: workerId,
        current_stage: 'WORKER_STARTED',
        attempt_count: attemptNumber,
        started_at: jobRecord.started_at || new Date(),
        queue_wait_ms: queueWaitMs,
      },
    });

    await jobEventBus.publish({
      jobId: jobExecutionId,
      eventType: 'WORKER_STARTED',
      stage: 'WORKER_STARTED',
      message: `Worker ${workerId} started ${jobType} (attempt ${attemptNumber}/${jobRecord.max_attempts})`,
      progress: 5,
      metadata: { workerId, attemptNumber, queueWaitMs },
    });

    let summary: Record<string, any> = {};
    let associatedRunId: string | undefined = data.runId || jobRecord.run_id || undefined;

    if (jobType === 'SELF_HEALING') {
      const healLock = await coordinator.acquireHealingLock(scraperId, timeoutMs);
      if (!healLock) {
        throw new Error('CONCURRENT_HEALING_PREVENTED: Healing already in progress.');
      }
      try {
        if (!associatedRunId) {
          const latestRun = await prisma.scraperRun.findFirst({
            where: { scraper_id: scraperId },
            orderBy: { started_at: 'desc' },
          });
          associatedRunId = latestRun?.id;
        }
        if (!associatedRunId) {
          throw new UnrecoverableError('NO_RUN_FOR_HEALING: No previous run found.');
        }

        const healRes = await orchestrateHealing({
          scraper,
          runId: associatedRunId,
          htmlOverride: data.htmlOverride,
          aiAnalyzer: options.aiAnalyzerOverride,
          signal: controller.signal,
        });
        summary = healRes;

        await emitNotification({
          eventType: healRes.healed ? 'HEAL_SUCCESS' : 'HEAL_FAILED',
          severity: healRes.healed ? 'INFO' : 'ERROR',
          title: healRes.healed ? `Self-healing succeeded (${scraper.name || scraper.url})` : `Self-healing failed (${scraper.name || scraper.url})`,
          message: healRes.diagnosis,
          scraperId,
          jobId: jobExecutionId,
          runId: associatedRunId,
        });
      } finally {
        await healLock.release();
      }
    } else if (jobType === 'DATA_REVALIDATION') {
      const latestRun = associatedRunId
        ? await prisma.scraperRun.findUnique({ where: { id: associatedRunId } })
        : await prisma.scraperRun.findFirst({ where: { scraper_id: scraperId }, orderBy: { started_at: 'desc' } });

      if (!latestRun) throw new UnrecoverableError('NO_RUN_TO_REVALIDATE');
      associatedRunId = latestRun.id;

      const resultsRow = await prisma.scraperResult.findFirst({ where: { run_id: latestRun.id } });
      const records = resultsRow ? JSON.parse(resultsRow.data) : [];
      const policy = await prisma.dataQualityPolicy.findUnique({ where: { scraper_id: scraperId } }).catch(() => null);
      const rules = policy ? JSON.parse(policy.rules_json) : [];
      const report = evaluateDataQuality(records, rules, { minAcceptScore: policy?.min_accept_score ?? 70 });

      await prisma.dataQualityReport.create({
        data: {
          scraper_id: scraperId,
          run_id: latestRun.id,
          overall_score: report.overallScore,
          decision: report.decision,
          dimension_scores: JSON.stringify(report.dimensionScores),
          issues_json: JSON.stringify(report.issues),
        },
      });
      summary = { decision: report.decision, score: report.overallScore, issueCount: report.issues.length };
    } else if (jobType === 'EXPORT') {
      const latestRun = associatedRunId
        ? await prisma.scraperRun.findUnique({ where: { id: associatedRunId } })
        : await prisma.scraperRun.findFirst({
            where: { scraper_id: scraperId, status: { in: ['SUCCESS', 'HEALED'] } },
            orderBy: { started_at: 'desc' },
          });
      if (!latestRun) throw new UnrecoverableError('NO_ACCEPTED_RUN_TO_EXPORT');
      associatedRunId = latestRun.id;
      const resultsRow = await prisma.scraperResult.findFirst({ where: { run_id: latestRun.id } });
      const records = resultsRow ? JSON.parse(resultsRow.data) : [];
      summary = { format: data.exportFormat || 'json', recordCount: records.length, runId: latestRun.id };
    } else {
      // SCRAPER_EXECUTION or SCHEDULED_EXECUTION
      const outcome = await executeScraperLifecycle({
        scraperId,
        runId: data.runId,
        isDemoFailure: data.isDemoFailure,
        extractionPromptOverride: data.extractionPromptOverride,
        executionMode: jobType === 'SCHEDULED_EXECUTION' ? 'LIVE' : (data.isDemoFailure ? 'DEMO' : 'LIVE'),
        autoHeal: data.autoHeal ?? true,
        htmlOverride: data.htmlOverride,
        router: options.routerOverride,
        aiAnalyzer: options.aiAnalyzerOverride,
        signal: controller.signal,
        onEvent: async (evt) => {
          await prisma.jobExecution.update({
            where: { id: jobExecutionId },
            data: { current_stage: evt.stage, ...(evt.progress !== undefined ? { progress: evt.progress } : {}) },
          }).catch(() => {});
          await jobEventBus.publish({
            jobId: jobExecutionId,
            eventType: evt.type,
            stage: evt.stage,
            message: evt.message,
            progress: evt.progress,
            metadata: evt.metadata,
          });
        },
      });

      associatedRunId = outcome.run?.id;
      summary = {
        accepted: outcome.accepted,
        recordCount: outcome.data.length,
        extractionMethod: outcome.extractionMethod,
        qualityScore: outcome.qualityReport.overallScore,
        qualityDecision: outcome.qualityReport.decision,
        quarantinedId: outcome.quarantinedId,
        healed: outcome.healingResult?.healed ?? false,
        duplicatePrevented: outcome.duplicatePrevented ?? false,
      };

      // Update schedule last_run_at & last_status if triggered by schedule
      if (data.scheduleId) {
        await prisma.scraperSchedule.update({
          where: { id: data.scheduleId },
          data: {
            last_run_at: new Date(),
            last_status: outcome.accepted ? 'COMPLETED' : 'FAILED',
          },
        }).catch(() => {});
      }

      // Emit appropriate alerts (out-of-band)
      if (outcome.quarantinedId) {
        await emitNotification({
          eventType: 'DATASET_QUARANTINED',
          severity: 'WARNING',
          title: `Dataset quarantined (${scraper.name || scraper.url})`,
          message: `Run ${associatedRunId} failed data quality validation and was quarantined.`,
          scraperId,
          jobId: jobExecutionId,
          runId: associatedRunId,
        });
      }

      if (outcome.healingResult?.stage === 'AI_BUDGET_EXHAUSTED') {
        await emitNotification({
          eventType: 'AI_BUDGET_EXHAUSTED',
          severity: 'CRITICAL',
          title: `AI budget exhausted (${scraper.name || scraper.url})`,
          message: outcome.healingResult.diagnosis,
          scraperId,
          jobId: jobExecutionId,
          runId: associatedRunId,
        });
      } else if (outcome.healingResult?.healed) {
        await emitNotification({
          eventType: 'HEAL_SUCCESS',
          severity: 'INFO',
          title: `Automatic healing succeeded (${scraper.name || scraper.url})`,
          message: `Recovered via ${outcome.healingResult.stage}.`,
          scraperId,
          jobId: jobExecutionId,
          runId: associatedRunId,
        });
      }

      if (!outcome.accepted) {
        const diag = outcome.diagnosis || classifyFailure(outcome.run?.validation_errors || 'Execution failed');
        if (diag.retryEligible && attemptNumber < jobRecord.max_attempts) {
          throw new Error(`${diag.errorCode}: ${diag.evidence}`);
        }
        await emitNotification({
          eventType: 'SCRAPER_FAILURE',
          severity: 'ERROR',
          title: `Scraper execution failed (${scraper.name || scraper.url})`,
          message: diag.evidence,
          scraperId,
          jobId: jobExecutionId,
          runId: associatedRunId,
        });
        if (!diag.retryEligible) {
          // Mark terminal failure without retrying non-retryable errors
          const durationMs = Date.now() - startTime;
          await prisma.jobAttempt.update({
            where: { id: attemptRow.id },
            data: { status: 'FAILED', error_code: diag.errorCode, error_message: diag.evidence, duration_ms: durationMs, completed_at: new Date() },
          });
          await prisma.jobExecution.update({
            where: { id: jobExecutionId },
            data: {
              status: 'FAILED',
              run_id: associatedRunId || null,
              current_stage: 'FAILED',
              progress: 100,
              failure_code: diag.errorCode,
              failure_message: diag.evidence,
              outcome_summary: JSON.stringify(summary),
              duration_ms: durationMs,
              completed_at: new Date(),
            },
          });
          throw new UnrecoverableError(`${diag.errorCode}: ${diag.evidence}`);
        }
      } else if (jobType === 'SCHEDULED_EXECUTION') {
        await emitNotification({
          eventType: 'SCHEDULED_SUCCESS',
          severity: 'INFO',
          title: `Scheduled run completed (${scraper.name || scraper.url})`,
          message: `Extracted ${outcome.data.length} record(s) with quality score ${outcome.qualityReport.overallScore ?? 100}%.`,
          scraperId,
          jobId: jobExecutionId,
          runId: associatedRunId,
        });
      }
    }

    const durationMs = Date.now() - startTime;
    await prisma.jobAttempt.update({
      where: { id: attemptRow.id },
      data: { status: 'SUCCEEDED', duration_ms: durationMs, completed_at: new Date() },
    });

    await prisma.jobExecution.update({
      where: { id: jobExecutionId },
      data: {
        status: 'COMPLETED',
        run_id: associatedRunId || null,
        current_stage: 'COMPLETED',
        progress: 100,
        outcome_summary: JSON.stringify(summary),
        duration_ms: durationMs,
        completed_at: new Date(),
      },
    });

    await jobEventBus.publish({
      jobId: jobExecutionId,
      eventType: 'JOB_COMPLETED',
      stage: 'COMPLETED',
      message: `${jobType} completed in ${durationMs}ms`,
      progress: 100,
      metadata: summary,
    });

    return { status: 'COMPLETED', runId: associatedRunId, summary };
  } catch (err: any) {
    if (err instanceof UnrecoverableError) {
      throw err;
    }

    const durationMs = Date.now() - startTime;
    const msg = err?.message || 'Worker error';
    const isCancelled = controller.signal.aborted && /CANCELLED/i.test(msg);
    const isTimeout = /EXECUTION_TIMEOUT/i.test(msg) || (controller.signal.aborted && !isCancelled);

    if (isCancelled || isTimeout) {
      const code = isTimeout ? 'EXECUTION_TIMEOUT' : 'CANCELLED';
      if (attemptRow) {
        await prisma.jobAttempt.update({
          where: { id: attemptRow.id },
          data: { status: 'CANCELLED', error_code: code, error_message: msg, duration_ms: durationMs, completed_at: new Date() },
        }).catch(() => {});
      }
      await prisma.jobExecution.update({
        where: { id: jobExecutionId },
        data: {
          status: isTimeout ? 'FAILED' : 'CANCELLED',
          current_stage: isTimeout ? 'TIMEOUT' : 'CANCELLED',
          progress: 100,
          failure_code: code,
          failure_message: msg,
          duration_ms: durationMs,
          completed_at: new Date(),
        },
      }).catch(() => {});
      await jobEventBus.publish({
        jobId: jobExecutionId,
        eventType: isTimeout ? 'JOB_TIMED_OUT' : 'JOB_CANCELLED',
        stage: isTimeout ? 'TIMEOUT' : 'CANCELLED',
        message: msg,
        progress: 100,
      });
      throw new UnrecoverableError(msg);
    }

    const diagnosis = classifyFailure(msg);
    const willRetry =
      (diagnosis.retryEligible || /CONCURRENT_EXECUTION_PREVENTED|DOMAIN_CONCURRENCY_LIMIT/.test(msg)) &&
      attemptNumber < jobRecord.max_attempts;

    if (attemptRow) {
      await prisma.jobAttempt.update({
        where: { id: attemptRow.id },
        data: {
          status: 'FAILED',
          error_code: diagnosis.errorCode,
          error_message: msg,
          duration_ms: durationMs,
          completed_at: new Date(),
        },
      }).catch(() => {});
    }

    await prisma.jobExecution.update({
      where: { id: jobExecutionId },
      data: {
        status: willRetry ? 'RETRYING' : 'FAILED',
        current_stage: willRetry ? 'RETRYING' : 'FAILED',
        failure_code: diagnosis.errorCode,
        failure_message: msg,
        duration_ms: durationMs,
        ...(willRetry ? {} : { completed_at: new Date(), progress: 100 }),
      },
    }).catch(() => {});

    await jobEventBus.publish({
      jobId: jobExecutionId,
      eventType: willRetry ? 'JOB_RETRYING' : 'JOB_FAILED',
      stage: willRetry ? 'RETRYING' : 'FAILED',
      message: willRetry
        ? `Attempt ${attemptNumber} failed (${diagnosis.errorCode}); scheduling retry.`
        : `Job failed terminally (${diagnosis.errorCode}): ${msg}`,
      metadata: { errorCode: diagnosis.errorCode, retryEligible: willRetry },
    });

    if (!willRetry) {
      throw new UnrecoverableError(msg);
    }
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
    unregisterAbortController(jobExecutionId);
    if (domainLease) await domainLease.release();
    await scraperLock.release();
  }
}

export function createOrchestrationWorker(options?: {
  prefix?: string;
  concurrency?: number;
  workerId?: string;
}) {
  const prefix = options?.prefix || ORCHESTRATION_CONFIG.queuePrefix;
  const concurrency = options?.concurrency || ORCHESTRATION_CONFIG.workerConcurrency;
  const workerId = options?.workerId || `worker-${os.hostname()}-${process.pid}`;
  const coordRedis = createRedisClient();
  const coordinator = new ConcurrencyCoordinator(coordRedis, prefix);

  let activeCount = 0;
  const heartbeat = setInterval(() => {
    workerHeartbeats.set(workerId, {
      workerId,
      status: 'healthy',
      activeJobs: activeCount,
      lastSeen: new Date().toISOString(),
      concurrency,
    });
  }, 5000);
  workerHeartbeats.set(workerId, {
    workerId,
    status: 'healthy',
    activeJobs: 0,
    lastSeen: new Date().toISOString(),
    concurrency,
  });

  const worker = new Worker<OrchestrationJobData>(
    MAIN_QUEUE_NAME,
    async (job: Job<OrchestrationJobData>) => {
      activeCount++;
      try {
        return await processOrchestrationJob(job.data, {
          attemptNumber: job.attemptsMade + 1,
          workerId,
          coordinator,
        });
      } finally {
        activeCount = Math.max(0, activeCount - 1);
      }
    },
    {
      connection: getRedisConnectionOptions() as any,
      prefix,
      concurrency,
      lockDuration: 60_000,
    }
  );

  const shutdown = async () => {
    clearInterval(heartbeat);
    workerHeartbeats.delete(workerId);
    await worker.close();
    coordRedis.disconnect();
  };

  return { worker, workerId, shutdown, coordinator };
}
