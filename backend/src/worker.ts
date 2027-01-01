import dotenv from 'dotenv';
dotenv.config();

import { validateRedisOnStartup } from './lib/redis';
import { checkDatabaseHealth } from './lib/prisma';
import { createOrchestrationWorker } from './services/orchestration/worker';
import { ORCHESTRATION_CONFIG } from './services/orchestration/types';

async function startWorker() {
  console.log('Starting HealScrape Background Worker...');
  const dbHealth = await checkDatabaseHealth();
  if (!dbHealth.healthy) {
    console.error(`✗ Database unavailable: ${dbHealth.error}`);
    process.exit(1);
  }
  console.log(`✓ Database ready (${dbHealth.url})`);

  const redisHealth = await validateRedisOnStartup();
  if (!redisHealth.healthy) {
    console.error('Worker cannot start without Redis. Exiting.');
    process.exit(1);
  }

  const { worker, workerId, shutdown } = createOrchestrationWorker({
    concurrency: ORCHESTRATION_CONFIG.workerConcurrency,
  });

  console.log(`✓ Worker ${workerId} listening on queue "${ORCHESTRATION_CONFIG.queuePrefix}:jobs" (concurrency=${ORCHESTRATION_CONFIG.workerConcurrency})`);

  worker.on('completed', (job) => {
    console.log(`[Worker] Completed job ${job.id}`);
  });
  worker.on('failed', (job, err) => {
    console.warn(`[Worker] Job ${job?.id} failed: ${err.message}`);
  });

  const handleSignal = async (sig: string) => {
    console.log(`[Worker] Received ${sig}, shutting down gracefully...`);
    await shutdown();
    process.exit(0);
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

startWorker().catch(err => {
  console.error('[Worker] Fatal startup error:', err);
  process.exit(1);
});
