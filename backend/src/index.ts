import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import scraperRoutes from './routes/scrapers';
import systemRouter from './routes/system';
import aiRouter from './routes/ai';
import qualityRouter from './routes/quality';

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

export const prisma = new PrismaClient();

app.use(cors());
app.use(express.json());

// Strict API Key Validation at startup
if (!process.env.BRIGHT_DATA_API_KEY) {
  console.warn("✗ Bright Data missing");
} else {
  console.log("✓ Bright Data configured");
}

if (!process.env.AI_API_KEY) {
  console.warn("✗ Gemini missing");
} else {
  console.log("✓ Gemini configured");
}

// Routes
app.use('/api/system', systemRouter);
app.use('/api/scrapers', scraperRoutes);
app.use('/api/ai', aiRouter);
app.use('/api/quality', qualityRouter);

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.listen(port, () => {
  console.log(`Backend listening on port ${port}`);
});
