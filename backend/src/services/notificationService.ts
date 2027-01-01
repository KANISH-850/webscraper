import crypto from 'crypto';
import axios from 'axios';
import { prisma } from '../lib/prisma';

export type NotificationEventType =
  | 'SCHEDULED_SUCCESS'
  | 'SCRAPER_FAILURE'
  | 'HEAL_SUCCESS'
  | 'HEAL_FAILED'
  | 'QUALITY_DEGRADATION'
  | 'DATASET_QUARANTINED'
  | 'AI_BUDGET_EXHAUSTED'
  | 'REPEATED_PROVIDER_FAILURE';

export type NotificationSeverity = 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

export interface CreateNotificationInput {
  eventType: NotificationEventType;
  severity: NotificationSeverity;
  title: string;
  message: string;
  scraperId?: string;
  jobId?: string;
  runId?: string;
  dedupKey?: string;
  metadata?: Record<string, any>;
}

const isPrivateWebhookHost = (hostname: string): boolean => {
  const h = hostname.toLowerCase();
  if (['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', '169.254.169.254'].includes(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m = h.match(/^172\.(\d+)\./);
  if (m) {
    const second = parseInt(m[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
};

export function validateWebhookUrl(urlStr: string): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(urlStr);
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      return { valid: false, reason: 'Webhook URL must use http or https protocol.' };
    }
    if (isPrivateWebhookHost(parsed.hostname)) {
      return { valid: false, reason: 'Webhook URL cannot target private or loopback addresses.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Invalid webhook URL format.' };
  }
}

export function signWebhookPayload(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Persists an in-app notification with configurable deduplication window
 * and dispatches matching webhooks out-of-band so webhook failures never
 * fail scraping jobs.
 */
export async function emitNotification(input: CreateNotificationInput): Promise<{ created: boolean; notification?: any; deduplicated?: boolean }> {
  const dedupWindowSec = parseInt(process.env.NOTIFICATION_DEDUP_WINDOW_SEC || '300', 10);
  const dedupKey = input.dedupKey || `${input.eventType}:${input.scraperId || 'global'}`;

  if (dedupWindowSec > 0) {
    const cutoff = new Date(Date.now() - dedupWindowSec * 1000);
    const recent = await prisma.notification.findFirst({
      where: {
        dedup_key: dedupKey,
        created_at: { gte: cutoff },
      },
      orderBy: { created_at: 'desc' },
    }).catch(() => null);

    if (recent) {
      return { created: false, deduplicated: true, notification: recent };
    }
  }

  const notification = await prisma.notification.create({
    data: {
      event_type: input.eventType,
      severity: input.severity,
      title: input.title,
      message: input.message,
      scraper_id: input.scraperId || null,
      job_id: input.jobId || null,
      run_id: input.runId || null,
      dedup_key: dedupKey,
      metadata_json: input.metadata ? JSON.stringify(input.metadata) : null,
    },
  });

  // Fire-and-forget webhook delivery so notification errors never break jobs
  dispatchWebhooks(notification).catch(err => {
    console.warn('[Notifications] Webhook dispatch error:', err?.message);
  });

  return { created: true, notification };
}

export async function dispatchWebhooks(notification: any): Promise<number> {
  const subs = await prisma.webhookSubscription.findMany({ where: { enabled: true } });
  let deliveredCount = 0;

  for (const sub of subs) {
    let events: string[] = [];
    try {
      events = JSON.parse(sub.events_json);
    } catch {
      continue;
    }
    if (!events.includes('*') && !events.includes(notification.event_type)) {
      continue;
    }

    const validation = validateWebhookUrl(sub.target_url);
    if (!validation.valid) {
      await prisma.webhookDelivery.create({
        data: {
          subscription_id: sub.id,
          notification_id: notification.id,
          event_type: notification.event_type,
          status: 'FAILED',
          attempt_count: 1,
          error_message: validation.reason,
        },
      });
      continue;
    }

    const payloadObj = {
      id: notification.id,
      eventType: notification.event_type,
      severity: notification.severity,
      title: notification.title,
      message: notification.message,
      scraperId: notification.scraper_id,
      jobId: notification.job_id,
      runId: notification.run_id,
      timestamp: notification.created_at,
    };
    const payloadStr = JSON.stringify(payloadObj);
    const signature = signWebhookPayload(payloadStr, sub.secret);

    let delivered = false;
    let lastStatus: number | undefined;
    let lastErr: string | undefined;
    let attempts = 0;

    for (let i = 0; i < 3; i++) {
      attempts++;
      try {
        const res = await axios.post(sub.target_url, payloadStr, {
          headers: {
            'Content-Type': 'application/json',
            'X-HealScrape-Signature': `sha256=${signature}`,
            'X-HealScrape-Event': notification.event_type,
          },
          timeout: 5000,
        });
        lastStatus = res.status;
        if (res.status >= 200 && res.status < 300) {
          delivered = true;
          deliveredCount++;
          break;
        }
        lastErr = `HTTP ${res.status}`;
      } catch (err: any) {
        lastStatus = err?.response?.status;
        lastErr = err?.message || 'Delivery failed';
        if (i < 2) await new Promise(r => setTimeout(r, 300 * Math.pow(2, i)));
      }
    }

    await prisma.webhookDelivery.create({
      data: {
        subscription_id: sub.id,
        notification_id: notification.id,
        event_type: notification.event_type,
        status: delivered ? 'DELIVERED' : 'FAILED',
        http_status: lastStatus ?? null,
        attempt_count: attempts,
        error_message: delivered ? null : lastErr,
        delivered_at: delivered ? new Date() : null,
      },
    });
  }

  return deliveredCount;
}
