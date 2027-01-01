import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { prisma, checkDatabaseHealth } from './lib/prisma';
import { validateRedisOnStartup } from './lib/redis';
import scraperRoutes from './routes/scrapers';
import systemRouter from './routes/system';
import aiRouter from './routes/ai';
import qualityRouter from './routes/quality';
import jobsRouter from './routes/jobs';
import schedulesRouter from './routes/schedules';
import notificationsRouter from './routes/notifications';

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

export { prisma };

app.use(cors());
app.use(express.json());

// Optional ADMIN_API_KEY protection for mutating orchestration endpoints when configured
const optionalAdminAuth = (req: Request, res: Response, next: NextFunction) => {
  const adminKey = process.env.ADMIN_API_KEY?.trim();
  if (!adminKey) return next();
  if (req.method === 'GET' || req.path === '/health') return next();
  const provided = req.headers['x-admin-api-key'] || req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (provided !== adminKey) {
    return res.status(401).json({ error: 'Unauthorized: valid ADMIN_API_KEY required.' });
  }
  next();
};

// Startup environment & dependency validation
if (!process.env.BRIGHT_DATA_API_KEY) {
  console.warn("✗ Bright Data missing");
} else {
  console.log("✓ Bright Data configured");
}

if (!process.env.AI_API_KEY) {
  console.warn("✗ AI provider key missing");
} else {
  console.log("✓ AI provider configured");
}

// Routes
app.use('/api/system', systemRouter);
app.use('/api/scrapers', scraperRoutes);
app.use('/api/ai', aiRouter);
app.use('/api/quality', qualityRouter);
app.use('/api/jobs', optionalAdminAuth, jobsRouter);
app.use('/api/schedules', optionalAdminAuth, schedulesRouter);
app.use('/api/notifications', optionalAdminAuth, notificationsRouter);

app.get('/health', async (req, res) => {
  const db = await checkDatabaseHealth();
  res.status(db.healthy ? 200 : 503).json({ status: db.healthy ? 'ok' : 'unhealthy' });
});

app.listen(port, async () => {
  console.log(`Backend listening on port ${port}`);
  await validateRedisOnStartup();
});
