import { Router } from 'express';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { validateWebhookUrl } from '../services/notificationService';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const unreadOnly = req.query.unreadOnly === 'true';
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '50'), 10)));
    const notifications = await prisma.notification.findMany({
      where: unreadOnly ? { is_read: false } : undefined,
      orderBy: { created_at: 'desc' },
      take: limit,
    });
    const unreadCount = await prisma.notification.count({ where: { is_read: false } });
    res.json({ notifications, unreadCount });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/read', async (req, res) => {
  try {
    const updated = await prisma.notification.update({
      where: { id: String(req.params.id) },
      data: { is_read: true },
    });
    res.json(updated);
  } catch (err: any) {
    res.status(404).json({ error: 'Notification not found' });
  }
});

router.post('/read-all', async (req, res) => {
  try {
    const result = await prisma.notification.updateMany({
      where: { is_read: false },
      data: { is_read: true },
    });
    res.json({ updated: result.count });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Webhook Subscriptions
router.get('/webhooks', async (req, res) => {
  try {
    const subs = await prisma.webhookSubscription.findMany({
      select: {
        id: true,
        name: true,
        target_url: true,
        events_json: true,
        enabled: true,
        created_at: true,
        updated_at: true,
        deliveries: { orderBy: { created_at: 'desc' }, take: 10 },
      },
      orderBy: { created_at: 'desc' },
    });
    res.json(subs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/webhooks', async (req, res) => {
  try {
    const { name, targetUrl, events = ['*'], secret } = req.body;
    if (!name || !targetUrl) {
      return res.status(400).json({ error: 'name and targetUrl are required.' });
    }
    const validation = validateWebhookUrl(targetUrl);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason });
    }
    const signingSecret = secret || crypto.randomBytes(24).toString('hex');
    const created = await prisma.webhookSubscription.create({
      data: {
        name: String(name),
        target_url: String(targetUrl),
        secret: signingSecret,
        events_json: JSON.stringify(Array.isArray(events) ? events : ['*']),
        enabled: true,
      },
    });
    res.status(201).json({
      id: created.id,
      name: created.name,
      target_url: created.target_url,
      events: JSON.parse(created.events_json),
      enabled: created.enabled,
      signingSecretHint: `${signingSecret.slice(0, 6)}…`,
      created_at: created.created_at,
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/webhooks/:id', async (req, res) => {
  try {
    await prisma.webhookSubscription.delete({ where: { id: String(req.params.id) } });
    res.json({ deleted: true });
  } catch {
    res.status(404).json({ error: 'Webhook subscription not found' });
  }
});

export default router;
