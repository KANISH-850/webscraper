import { EventEmitter } from 'events';
import { prisma } from '../../lib/prisma';
import { JobProgressEvent } from './types';

const SENSITIVE_KEY_PATTERN = /api[-_]?key|secret|token|password|authorization|cookie|credential/i;

function sanitizeMetadata(meta?: Record<string, any>): Record<string, any> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    if (typeof val === 'string' && val.length > 500) {
      clean[key] = `${val.slice(0, 500)}…`;
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      clean[key] = sanitizeMetadata(val);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

class JobEventBus extends EventEmitter {
  async publish(event: {
    jobId: string;
    eventType: string;
    stage?: string;
    message: string;
    progress?: number;
    metadata?: Record<string, any>;
  }): Promise<JobProgressEvent> {
    const sanitizedMeta = sanitizeMetadata(event.metadata);
    const createdAt = new Date();

    await prisma.jobEvent.create({
      data: {
        job_id: event.jobId,
        event_type: event.eventType,
        stage: event.stage || null,
        message: event.message,
        progress: event.progress ?? null,
        metadata: sanitizedMeta ? JSON.stringify(sanitizedMeta) : null,
        created_at: createdAt,
      },
    }).catch(() => {});

    const payload: JobProgressEvent = {
      jobId: event.jobId,
      eventType: event.eventType,
      stage: event.stage || null,
      message: event.message,
      progress: event.progress ?? null,
      metadata: sanitizedMeta || null,
      timestamp: createdAt.toISOString(),
    };

    this.emit(`job:${event.jobId}`, payload);
    this.emit('job:*', payload);
    return payload;
  }

  async replay(jobId: string, sinceIso?: string): Promise<JobProgressEvent[]> {
    const where: any = { job_id: jobId };
    if (sinceIso) {
      const sinceDate = new Date(sinceIso);
      if (!isNaN(sinceDate.getTime())) {
        where.created_at = { gt: sinceDate };
      }
    }
    const rows = await prisma.jobEvent.findMany({
      where,
      orderBy: { created_at: 'asc' },
      take: 200,
    });

    return rows.map(r => ({
      jobId: r.job_id,
      eventType: r.event_type,
      stage: r.stage,
      message: r.message,
      progress: r.progress,
      metadata: r.metadata ? JSON.parse(r.metadata) : null,
      timestamp: r.created_at.toISOString(),
    }));
  }
}

export const jobEventBus = new JobEventBus();
jobEventBus.setMaxListeners(100);
