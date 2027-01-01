import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { enqueueJob, cancelJob, retryFailedJob } from '../services/orchestration/queueManager';
import { jobEventBus } from '../services/orchestration/eventBus';
import { JOB_TYPES, JobType } from '../services/orchestration/types';

const router = Router();

// Create / enqueue a new background job
router.post('/', async (req, res) => {
  try {
    const {
      scraperId,
      jobType = 'SCRAPER_EXECUTION',
      priority = 5,
      idempotencyKey,
      timeoutMs,
      maxAttempts,
      isDemoFailure,
      autoHeal,
      exportFormat,
    } = req.body;

    if (!scraperId || typeof scraperId !== 'string') {
      return res.status(400).json({ error: 'scraperId is required.' });
    }
    if (!JOB_TYPES.includes(jobType as JobType)) {
      return res.status(400).json({ error: `Invalid jobType. Allowed: ${JOB_TYPES.join(', ')}` });
    }

    const result = await enqueueJob({
      scraperId,
      jobType: jobType as JobType,
      priority: Number(priority),
      idempotencyKey,
      timeoutMs: timeoutMs ? Number(timeoutMs) : undefined,
      maxAttempts: maxAttempts ? Number(maxAttempts) : undefined,
      isDemoFailure: Boolean(isDemoFailure),
      autoHeal: autoHeal !== false,
      exportFormat,
    });

    res.status(result.duplicate ? 200 : 202).json(result);
  } catch (err: any) {
    const status = err?.status || (err?.message?.includes('NOT_FOUND') ? 404 : 500);
    res.status(status).json({ error: err.message, code: err.code || undefined });
  }
});

// List jobs (filterable by status, scraperId, jobType)
router.get('/', async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const scraperId = req.query.scraperId ? String(req.query.scraperId) : undefined;
    const jobType = req.query.jobType ? String(req.query.jobType).toUpperCase() : undefined;
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '50'), 10)));

    const jobs = await prisma.jobExecution.findMany({
      where: {
        ...(status ? { status: { in: status.split(',') } } : {}),
        ...(scraperId ? { scraper_id: scraperId } : {}),
        ...(jobType ? { job_type: jobType } : {}),
      },
      include: {
        scraper: { select: { id: true, name: true, url: true } },
      },
      orderBy: [{ priority: 'asc' }, { created_at: 'desc' }],
      take: limit,
    });

    res.json(jobs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get job details with attempts & events
router.get('/:id', async (req, res) => {
  try {
    const job = await prisma.jobExecution.findUnique({
      where: { id: String(req.params.id) },
      include: {
        scraper: { select: { id: true, name: true, url: true, status: true } },
        schedule: { select: { id: true, name: true, cron_expression: true } },
        attempts: { orderBy: { attempt_number: 'asc' } },
        events: { orderBy: { created_at: 'asc' }, take: 200 },
      },
    });
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(job);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get job events (replay)
router.get('/:id/events', async (req, res) => {
  try {
    const jobId = String(req.params.id);
    const since = req.query.since ? String(req.query.since) : undefined;
    const events = await jobEventBus.replay(jobId, since);
    res.json(events);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Server-Sent Events (SSE) stream for real-time job execution updates
router.get('/:id/stream', async (req, res) => {
  const jobId = String(req.params.id);
  const since = (req.headers['last-event-id'] || req.query.since) as string | undefined;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  // Send historical replay first so reconnects never lose state
  const history = await jobEventBus.replay(jobId, since).catch(() => []);
  for (const evt of history) {
    res.write(`id: ${evt.timestamp}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  }

  const listener = (evt: any) => {
    res.write(`id: ${evt.timestamp}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };

  const heartbeat = setInterval(() => {
    res.write(`: heartbeat ${Date.now()}\n\n`);
  }, 15_000);

  if (jobId === 'all') {
    jobEventBus.on('job:*', listener);
  } else {
    jobEventBus.on(`job:${jobId}`, listener);
  }

  req.on('close', () => {
    clearInterval(heartbeat);
    if (jobId === 'all') {
      jobEventBus.off('job:*', listener);
    } else {
      jobEventBus.off(`job:${jobId}`, listener);
    }
    res.end();
  });
});

// Cancel a queued or running job
router.post('/:id/cancel', async (req, res) => {
  try {
    const result = await cancelJob(String(req.params.id));
    res.json(result);
  } catch (err: any) {
    const status = err?.message === 'JOB_NOT_FOUND' ? 404 : 500;
    res.status(status).json({ error: err.message });
  }
});

// Retry an eligible failed or cancelled job
router.post('/:id/retry', async (req, res) => {
  try {
    const result = await retryFailedJob(String(req.params.id));
    res.status(202).json(result);
  } catch (err: any) {
    const status = err?.status || (err?.message === 'JOB_NOT_FOUND' ? 404 : 400);
    res.status(status).json({ error: err.message, code: err.code || undefined });
  }
});

export default router;
