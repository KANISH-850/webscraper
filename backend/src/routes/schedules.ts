import { Router } from 'express';
import { prisma } from '../lib/prisma';
import {
  createSchedule,
  updateSchedule,
  setScheduleEnabled,
  deleteSchedule,
  triggerScheduleIfDue,
} from '../services/orchestration/scheduler';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const scraperId = req.query.scraperId ? String(req.query.scraperId) : undefined;
    const schedules = await prisma.scraperSchedule.findMany({
      where: scraperId ? { scraper_id: scraperId } : undefined,
      include: {
        scraper: { select: { id: true, name: true, url: true, status: true } },
      },
      orderBy: { created_at: 'desc' },
    });
    res.json(schedules);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const {
      scraperId,
      name,
      frequencyType,
      intervalMinutes,
      cronExpression,
      timezone,
      enabled,
      overlapPolicy,
      misfirePolicy,
    } = req.body;

    if (!scraperId || !name || !frequencyType) {
      return res.status(400).json({ error: 'scraperId, name, and frequencyType are required.' });
    }

    const schedule = await createSchedule({
      scraperId,
      name,
      frequencyType,
      intervalMinutes: intervalMinutes !== undefined ? Number(intervalMinutes) : undefined,
      cronExpression,
      timezone,
      enabled,
      overlapPolicy,
      misfirePolicy,
    });
    res.status(201).json(schedule);
  } catch (err: any) {
    const status = err?.message === 'SCRAPER_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: err.message });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const schedule = await updateSchedule(String(req.params.id), req.body);
    res.json(schedule);
  } catch (err: any) {
    const status = err?.message === 'SCHEDULE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: err.message });
  }
});

router.post('/:id/pause', async (req, res) => {
  try {
    const schedule = await setScheduleEnabled(String(req.params.id), false);
    res.json(schedule);
  } catch (err: any) {
    const status = err?.message === 'SCHEDULE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: err.message });
  }
});

router.post('/:id/resume', async (req, res) => {
  try {
    const schedule = await setScheduleEnabled(String(req.params.id), true);
    res.json(schedule);
  } catch (err: any) {
    const status = err?.message === 'SCHEDULE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: err.message });
  }
});

router.post('/:id/trigger', async (req, res) => {
  try {
    const result = await triggerScheduleIfDue(String(req.params.id));
    res.json(result);
  } catch (err: any) {
    res.status(err?.status || 400).json({ error: err.message, code: err.code || undefined });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const result = await deleteSchedule(String(req.params.id));
    res.json(result);
  } catch (err: any) {
    const status = err?.message === 'SCHEDULE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: err.message });
  }
});

export default router;
