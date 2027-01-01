export const JOB_TYPES = [
  'SCRAPER_EXECUTION',
  'SELF_HEALING',
  'DATA_REVALIDATION',
  'SCHEDULED_EXECUTION',
  'EXPORT',
] as const;

export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = [
  'QUEUED',
  'RUNNING',
  'RETRYING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export interface OrchestrationJobData {
  jobExecutionId: string;
  scraperId: string;
  runId?: string;
  scheduleId?: string;
  jobType: JobType;
  priority: number;
  idempotencyKey?: string;
  timeoutMs: number;
  isDemoFailure?: boolean;
  extractionPromptOverride?: string;
  autoHeal?: boolean;
  htmlOverride?: string;
  exportFormat?: 'json' | 'csv';
}

export interface JobProgressEvent {
  jobId: string;
  eventType: string;
  stage?: string | null;
  message: string;
  progress?: number | null;
  metadata?: Record<string, any> | null;
  timestamp: string;
}

export const ORCHESTRATION_CONFIG = {
  get queuePrefix(): string {
    return process.env.QUEUE_PREFIX || 'healscrape';
  },
  get workerConcurrency(): number {
    return Math.max(1, parseInt(process.env.WORKER_CONCURRENCY || '4', 10));
  },
  get perScraperMaxConcurrency(): number {
    return Math.max(1, parseInt(process.env.PER_SCRAPER_MAX_CONCURRENCY || '1', 10));
  },
  get perDomainMaxConcurrency(): number {
    return Math.max(1, parseInt(process.env.PER_DOMAIN_MAX_CONCURRENCY || '2', 10));
  },
  get browserMaxConcurrency(): number {
    return Math.max(1, parseInt(process.env.BROWSER_MAX_CONCURRENCY || '2', 10));
  },
  get defaultTimeoutMs(): number {
    return Math.max(1000, parseInt(process.env.JOB_TIMEOUT_MS || '120000', 10));
  },
  get defaultMaxAttempts(): number {
    return Math.max(1, parseInt(process.env.JOB_MAX_ATTEMPTS || '3', 10));
  },
  get defaultBackoffDelayMs(): number {
    return Math.max(100, parseInt(process.env.JOB_BACKOFF_DELAY_MS || '2000', 10));
  },
};
