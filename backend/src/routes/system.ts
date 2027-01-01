import { Router } from 'express';
import { checkDatabaseHealth } from '../lib/prisma';
import { checkRedisHealth } from '../lib/redis';
import { getQueueMetrics } from '../services/orchestration/queueManager';
import { getActiveWorkersInfo } from '../services/orchestration/worker';

const router = Router();

router.get('/health', async (req, res) => {
  const [dbHealth, redisHealth] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(1500),
  ]);
  const workers = getActiveWorkersInfo();

  const brightDataConfigured = Boolean(process.env.BRIGHT_DATA_API_KEY);
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY || process.env.AI_API_KEY);
  const groqConfigured = Boolean(process.env.AI_API_KEY);

  const overallStatus = dbHealth.healthy
    ? (redisHealth.healthy ? 'healthy' : 'degraded')
    : 'unhealthy';

  res.status(dbHealth.healthy ? 200 : 503).json({
    status: overallStatus,
    backend: 'healthy',
    database: dbHealth.healthy ? 'healthy' : 'unavailable',
    databaseDetail: dbHealth,
    redis: redisHealth.healthy ? 'healthy' : 'unavailable',
    redisDetail: redisHealth,
    workers: {
      activeCount: workers.length,
      items: workers,
    },
    brightData: brightDataConfigured ? 'configured' : 'missing',
    gemini: geminiConfigured ? 'configured' : 'missing',
    groq: groqConfigured ? 'configured' : 'missing',
    mockMode: false,
  });
});

router.get('/metrics', async (req, res) => {
  try {
    const metrics = await getQueueMetrics();
    const workers = getActiveWorkersInfo();
    res.json({
      ...metrics,
      workers: {
        activeCount: workers.length,
        available: workers.length > 0,
        items: workers,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/workers', (req, res) => {
  const workers = getActiveWorkersInfo();
  res.json({
    activeCount: workers.length,
    workers,
    timestamp: new Date().toISOString(),
  });
});

export default router;
