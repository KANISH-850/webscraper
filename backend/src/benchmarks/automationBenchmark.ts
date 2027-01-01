import { prisma } from '../lib/prisma';
import { checkRedisHealth } from '../lib/redis';
import { ConcurrencyCoordinator } from '../services/orchestration/concurrency';
import { processOrchestrationJob } from '../services/orchestration/worker';
import { enqueueJob } from '../services/orchestration/queueManager';
import { ExtractionRouter } from '../services/extractionRouter';
import os from 'os';

function makeFastFixtureRouter(delayMs = 25) {
  const adapter: any = {
    method: 'DIRECT_HTTP' as const,
    isAvailable: () => true,
    execute: async () => {
      await new Promise(r => setTimeout(r, delayMs));
      return {
        status: 'SUCCESS' as const,
        method: 'DIRECT_HTTP' as const,
        sourceUrl: 'https://example.com/bench',
        finalUrl: 'https://example.com/bench',
        records: [{ id: '1', title: 'Bench Item', url: 'https://example.com/bench/1', _provenance: { adapter: 'DIRECT_HTTP' } }],
        durationMs: delayMs,
        provenance: { adapter: 'DIRECT_HTTP', fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    },
  };
  return new ExtractionRouter({
    DIRECT_HTTP: adapter,
    STRUCTURED_DATA: { ...adapter, method: 'STRUCTURED_DATA', isAvailable: () => false },
    BROWSER: { ...adapter, method: 'BROWSER', isAvailable: () => false },
    BRIGHT_DATA: { ...adapter, method: 'BRIGHT_DATA', isAvailable: () => false },
  });
}

async function runBenchmark() {
  const totalJobs = 12;
  const maxWorkers = 4;
  const redisHealth = await checkRedisHealth(1000);
  const coord = new ConcurrencyCoordinator(null, 'bench');
  const fakeQueue = {
    add: async (_n: string, _d: any, opts: any) => ({ id: opts.jobId }),
    getJob: async () => null,
  } as any;

  const scrapers = [];
  for (let i = 0; i < totalJobs; i++) {
    scrapers.push(
      await prisma.scraper.create({
        data: {
          url: `https://bench-${i}.example.com/items?ts=${Date.now()}`,
          name: `Bench Scraper ${i}`,
          extraction_prompt: 'Benchmark extraction',
          collector_id: 'bench_collector',
        },
      })
    );
  }

  const jobs = [];
  for (const s of scrapers) {
    const { job } = await enqueueJob({
      scraperId: s.id,
      jobType: 'SCRAPER_EXECUTION',
      priority: 5,
      queueOverride: fakeQueue,
    });
    jobs.push({ job, scraper: s });
  }

  const start = Date.now();
  const memBefore = process.memoryUsage().rss;
  let active = 0;
  let peakActive = 0;
  let completed = 0;
  let failed = 0;
  let duplicateResults = 0;
  const durations: number[] = [];

  const router = makeFastFixtureRouter(30);
  const queueIdx = [...jobs];

  await Promise.all(
    Array.from({ length: maxWorkers }, async (_, workerNum) => {
      while (queueIdx.length > 0) {
        const item = queueIdx.shift();
        if (!item) break;
        active++;
        peakActive = Math.max(peakActive, active);
        const t0 = Date.now();
        try {
          const res = await processOrchestrationJob(
            {
              jobExecutionId: item.job.id,
              scraperId: item.scraper.id,
              jobType: 'SCRAPER_EXECUTION',
              priority: 5,
              timeoutMs: 10_000,
              autoHeal: false,
            },
            {
              attemptNumber: 1,
              workerId: `bench-worker-${workerNum}`,
              coordinator: coord,
              routerOverride: router,
            }
          );
          if (res.status === 'COMPLETED') completed++;
          if (res.runId) {
            const count = await prisma.scraperResult.count({ where: { run_id: res.runId } });
            if (count > 1) duplicateResults += count - 1;
          }
        } catch {
          failed++;
        } finally {
          durations.push(Date.now() - t0);
          active--;
        }
      }
    })
  );

  const wallMs = Date.now() - start;
  const memAfter = process.memoryUsage().rss;
  const avgDurationMs = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
  const throughputPerSec = Math.round((completed / (wallMs / 1000)) * 100) / 100;

  console.log(
    JSON.stringify(
      {
        environment: {
          node: process.version,
          platform: os.platform(),
          cpus: os.cpus().length,
          redisAvailable: redisHealth.healthy,
          mode: redisHealth.healthy ? 'redis' : 'in-process-worker-harness',
        },
        workload: { totalJobs, maxWorkers, simulatedExtractionMs: 30 },
        results: {
          wallTimeMs: wallMs,
          completed,
          failed,
          duplicateResults,
          peakActiveWorkers: peakActive,
          avgDurationMs,
          throughputJobsPerSec: throughputPerSec,
          rssDeltaMb: Math.round(((memAfter - memBefore) / (1024 * 1024)) * 100) / 100,
        },
      },
      null,
      2
    )
  );

  // Clean up benchmark records
  for (const s of scrapers) {
    await prisma.dataQualityReport.deleteMany({ where: { scraper_id: s.id } });
    await prisma.datasetProfile.deleteMany({ where: { scraper_id: s.id } });
    await prisma.notification.deleteMany({ where: { scraper_id: s.id } });
    await prisma.scraperRun.deleteMany({ where: { scraper_id: s.id } });
    await prisma.scraper.delete({ where: { id: s.id } });
  }
  await prisma.$disconnect();
}

runBenchmark().catch(err => {
  console.error(err);
  process.exit(1);
});
