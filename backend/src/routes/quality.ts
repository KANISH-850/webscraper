import { Router } from 'express';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

router.get('/policies/:scraperId', async (req, res) => {
  try {
    const policy = await prisma.dataQualityPolicy.findUnique({
      where: { scraper_id: String(req.params.scraperId) },
    });
    if (!policy) return res.status(404).json({ error: 'Policy not found' });
    res.json(policy);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/policies/:scraperId', async (req, res) => {
  try {
    const scraperId = String(req.params.scraperId);
    const { rules, weights, min_accept_score } = req.body;
    const policy = await prisma.dataQualityPolicy.upsert({
      where: { scraper_id: scraperId },
      create: {
        scraper_id: scraperId,
        rules_json: JSON.stringify(rules || []),
        weights_json: JSON.stringify(weights || {}),
        min_accept_score: min_accept_score ?? 70,
      },
      update: {
        ...(rules ? { rules_json: JSON.stringify(rules) } : {}),
        ...(weights ? { weights_json: JSON.stringify(weights) } : {}),
        ...(min_accept_score !== undefined ? { min_accept_score } : {}),
      },
    });
    res.json(policy);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/reports/:scraperId', async (req, res) => {
  try {
    const reports = await prisma.dataQualityReport.findMany({
      where: { scraper_id: String(req.params.scraperId) },
      orderBy: { created_at: 'desc' },
      take: 20,
    });
    res.json(reports);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/quarantine/:scraperId', async (req, res) => {
  try {
    const items = await prisma.quarantinedDataset.findMany({
      where: { scraper_id: String(req.params.scraperId) },
      orderBy: { created_at: 'desc' },
    });
    res.json(items);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/quarantine/:id/review', async (req, res) => {
  try {
    const { status } = req.body;
    if (!['APPROVED', 'REJECTED'].includes(status)) {
      return res.status(400).json({ error: 'status must be APPROVED or REJECTED' });
    }
    const updated = await prisma.quarantinedDataset.update({
      where: { id: String(req.params.id) },
      data: { review_status: status },
    });
    res.json(updated);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
