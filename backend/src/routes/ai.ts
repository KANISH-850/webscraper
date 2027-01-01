import { Router } from 'express';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

router.get('/usage', async (req, res) => {
  try {
    const logs = await prisma.aIUsageLog.findMany({
      orderBy: { created_at: 'desc' },
      take: 100,
    });
    const totalRequests = logs.length;
    const cacheHits = logs.filter(l => l.cache_status === 'HIT').length;
    const totalTokens = logs.reduce((acc, l) => acc + (l.total_tokens || 0), 0);
    const totalCostUsd = logs.reduce((acc, l) => acc + (l.estimated_cost_usd || 0), 0);
    res.json({ totalRequests, cacheHits, totalTokens, totalCostUsd, logs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/providers', async (req, res) => {
  try {
    const health = await prisma.providerHealth.findMany();
    res.json({
      configured: {
        groq: Boolean(process.env.AI_API_KEY?.trim()),
        gemini: Boolean(process.env.GEMINI_API_KEY?.trim() || process.env.AI_API_KEY?.trim()),
      },
      health,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/budget', async (req, res) => {
  try {
    const budgets = await prisma.aIBudget.findMany();
    res.json(budgets);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/budget', async (req, res) => {
  try {
    const { scope = 'GLOBAL', daily_budget_usd, monthly_budget_usd, max_requests_per_run } = req.body;
    const updated = await prisma.aIBudget.upsert({
      where: { scope },
      create: {
        scope,
        daily_budget_usd: daily_budget_usd ?? 5.0,
        monthly_budget_usd: monthly_budget_usd ?? 50.0,
        max_requests_per_run: max_requests_per_run ?? 3,
      },
      update: {
        ...(daily_budget_usd !== undefined ? { daily_budget_usd } : {}),
        ...(monthly_budget_usd !== undefined ? { monthly_budget_usd } : {}),
        ...(max_requests_per_run !== undefined ? { max_requests_per_run } : {}),
      },
    });
    res.json(updated);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/cache/stats', async (req, res) => {
  try {
    const count = await prisma.aIResponseCache.count();
    const agg = await prisma.aIResponseCache.aggregate({ _sum: { hit_count: true } });
    res.json({ entries: count, totalHits: agg._sum.hit_count || 0 });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
