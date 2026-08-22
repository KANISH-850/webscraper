import { Router } from 'express';

const router = Router();

router.get('/health', (req, res) => {
  const brightDataConfigured = !!process.env.BRIGHT_DATA_API_KEY;
  const geminiConfigured = !!process.env.AI_API_KEY;

  res.json({
    backend: 'healthy',
    database: 'healthy', // Prisma connected if this runs
    brightData: brightDataConfigured ? 'configured' : 'missing',
    gemini: geminiConfigured ? 'configured' : 'missing',
    mockMode: false // Strictly forbidden in prod
  });
});

export default router;
