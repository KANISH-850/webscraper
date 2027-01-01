import { CronExpressionParser } from 'cron-parser';
import { prisma } from '../../lib/prisma';
import { checkRedisHealth } from '../../lib/redis';
import { getQueue, enqueueJob } from './queueManager';
import { ORCHESTRATION_CONFIG } from './types';

export type FrequencyType = 'INTERVAL_MINUTES' | 'HOURLY' | 'DAILY' | 'WEEKLY' | 'CRON';

export function buildCronExpression(input: {
  frequencyType: FrequencyType;
  intervalMinutes?: number;
  cronExpression?: string;
}): string {
  switch (input.frequencyType) {
    case 'INTERVAL_MINUTES': {
      const mins = Number(input.intervalMinutes || 0);
      if (!Number.isInteger(mins) || mins < 1 || mins > 1440) {
        throw new Error('INVALID_INTERVAL: intervalMinutes must be an integer between 1 and 1440.');
      }
      if (mins < 60) return `*/${mins} * * * *`;
      const hours = Math.floor(mins / 60);
      return `0 */${Math.max(1, Math.min(23, hours))} * * *`;
    }
    case 'HOURLY':
      return '0 * * * *';
    case 'DAILY':
      return '0 0 * * *';
    case 'WEEKLY':
      return '0 0 * * 1';
    case 'CRON': {
      if (!input.cronExpression || typeof input.cronExpression !== 'string') {
        throw new Error('INVALID_CRON: cronExpression is required for CRON frequency.');
      }
      return input.cronExpression.trim();
    }
    default:
      throw new Error(`INVALID_FREQUENCY: Unsupported frequencyType "${input.frequencyType}"`);
  }
}

export function validateTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function validateAndComputeNextRun(cronExpr: string, timezone = 'UTC'): Date {
  if (!validateTimezone(timezone)) {
    throw new Error(`INVALID_TIMEZONE: "${timezone}" is not a valid IANA time zone.`);
  }
  try {
    const expr = CronExpressionParser.parse(cronExpr, { tz: timezone });
    const next = expr.next();
    return typeof next.toDate === 'function' ? next.toDate() : new Date(String(next));
  } catch (err: any) {
    throw new Error(`INVALID_CRON: "${cronExpr}" is invalid (${err?.message || 'parse error'}).`);
  }
}

async function syncScheduleWithBullMQ(schedule: any): Promise<void> {
  const redisHealth = await checkRedisHealth(1500);
  if (!redisHealth.healthy) return;

  const queue = getQueue();
  const schedulerId = `sched-${schedule.id}`;

  if (!schedule.enabled) {
    if (typeof (queue as any).removeJobScheduler === 'function') {
      await (queue as any).removeJobScheduler(schedulerId).catch(() => {});
    }
    return;
  }

  if (typeof (queue as any).upsertJobScheduler === 'function') {
    await (queue as any).upsertJobScheduler(
      schedulerId,
      {
        pattern: schedule.cron_expression,
        tz: schedule.timezone,
      },
      {
        name: 'SCHEDULED_EXECUTION',
        data: {
          jobExecutionId: `sched-pending-${schedule.id}`,
          scraperId: schedule.scraper_id,
          scheduleId: schedule.id,
          jobType: 'SCHEDULED_EXECUTION',
          priority: 5,
          timeoutMs: ORCHESTRATION_CONFIG.defaultTimeoutMs,
          autoHeal: true,
        },
        opts: {
          attempts: ORCHESTRATION_CONFIG.defaultMaxAttempts,
          backoff: { type: 'exponential', delay: ORCHESTRATION_CONFIG.defaultBackoffDelayMs },
        },
      }
    ).catch(() => {});
  }
}

export async function createSchedule(input: {
  scraperId: string;
  name: string;
  frequencyType: FrequencyType;
  intervalMinutes?: number;
  cronExpression?: string;
  timezone?: string;
  enabled?: boolean;
  overlapPolicy?: 'SKIP' | 'QUEUE';
  misfirePolicy?: 'RUN_ONCE' | 'SKIP';
}) {
  const scraper = await prisma.scraper.findUnique({ where: { id: input.scraperId } });
  if (!scraper) throw new Error('SCRAPER_NOT_FOUND');

  const timezone = input.timezone || 'UTC';
  const cronExpr = buildCronExpression(input);
  const nextRunAt = validateAndComputeNextRun(cronExpr, timezone);
  const enabled = input.enabled ?? true;

  const schedule = await prisma.scraperSchedule.create({
    data: {
      scraper_id: input.scraperId,
      name: input.name.trim(),
      frequency_type: input.frequencyType,
      cron_expression: cronExpr,
      interval_minutes: input.intervalMinutes ?? null,
      timezone,
      enabled,
      overlap_policy: input.overlapPolicy || 'SKIP',
      misfire_policy: input.misfirePolicy || 'RUN_ONCE',
      next_run_at: enabled ? nextRunAt : null,
    },
  });

  const updated = await prisma.scraperSchedule.update({
    where: { id: schedule.id },
    data: { bull_repeat_key: `sched-${schedule.id}` },
  });

  await syncScheduleWithBullMQ(updated);
  return updated;
}

export async function updateSchedule(
  id: string,
  patch: {
    name?: string;
    frequencyType?: FrequencyType;
    intervalMinutes?: number;
    cronExpression?: string;
    timezone?: string;
    enabled?: boolean;
    overlapPolicy?: 'SKIP' | 'QUEUE';
    misfirePolicy?: 'RUN_ONCE' | 'SKIP';
  }
) {
  const existing = await prisma.scraperSchedule.findUnique({ where: { id } });
  if (!existing) throw new Error('SCHEDULE_NOT_FOUND');

  const frequencyType = (patch.frequencyType || existing.frequency_type) as FrequencyType;
  const timezone = patch.timezone || existing.timezone;
  const cronExpr =
    patch.frequencyType || patch.cronExpression !== undefined || patch.intervalMinutes !== undefined
      ? buildCronExpression({
          frequencyType,
          intervalMinutes: patch.intervalMinutes ?? existing.interval_minutes ?? undefined,
          cronExpression: patch.cronExpression ?? existing.cron_expression,
        })
      : existing.cron_expression;

  const nextRunAt = validateAndComputeNextRun(cronExpr, timezone);
  const enabled = patch.enabled ?? existing.enabled;

  const updated = await prisma.scraperSchedule.update({
    where: { id },
    data: {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      frequency_type: frequencyType,
      cron_expression: cronExpr,
      interval_minutes: patch.intervalMinutes !== undefined ? patch.intervalMinutes : existing.interval_minutes,
      timezone,
      enabled,
      overlap_policy: patch.overlapPolicy || existing.overlap_policy,
      misfire_policy: patch.misfirePolicy || existing.misfire_policy,
      next_run_at: enabled ? nextRunAt : null,
    },
  });

  await syncScheduleWithBullMQ(updated);
  return updated;
}

export async function setScheduleEnabled(id: string, enabled: boolean) {
  return updateSchedule(id, { enabled });
}

export async function deleteSchedule(id: string) {
  const existing = await prisma.scraperSchedule.findUnique({ where: { id } });
  if (!existing) throw new Error('SCHEDULE_NOT_FOUND');

  await syncScheduleWithBullMQ({ ...existing, enabled: false });
  await prisma.scraperSchedule.delete({ where: { id } });
  return { deleted: true, id };
}

/**
 * Evaluates due schedules and enqueues non-overlapping SCHEDULED_EXECUTION jobs.
 * Never generates jobs for disabled or deleted schedules.
 */
export async function triggerScheduleIfDue(scheduleId: string, now = new Date()): Promise<{
  triggered: boolean;
  reason?: string;
  job?: any;
}> {
  const schedule = await prisma.scraperSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) return { triggered: false, reason: 'SCHEDULE_DELETED' };
  if (!schedule.enabled) return { triggered: false, reason: 'SCHEDULE_DISABLED' };

  if (schedule.overlap_policy === 'SKIP') {
    const active = await prisma.jobExecution.findFirst({
      where: {
        scraper_id: schedule.scraper_id,
        status: { in: ['QUEUED', 'RUNNING', 'RETRYING'] },
      },
    });
    if (active) {
      return { triggered: false, reason: 'OVERLAPPING_EXECUTION_SKIPPED' };
    }
  }

  const slotKey = `schedule:${schedule.id}:${now.toISOString().slice(0, 16)}`;
  const enqueued = await enqueueJob({
    scraperId: schedule.scraper_id,
    scheduleId: schedule.id,
    jobType: 'SCHEDULED_EXECUTION',
    priority: 5,
    idempotencyKey: slotKey,
    autoHeal: true,
  });

  const nextRunAt = validateAndComputeNextRun(schedule.cron_expression, schedule.timezone);
  await prisma.scraperSchedule.update({
    where: { id: schedule.id },
    data: { last_run_at: now, next_run_at: nextRunAt },
  });

  return { triggered: !enqueued.duplicate, reason: enqueued.duplicate ? 'DUPLICATE_SLOT' : undefined, job: enqueued.job };
}
