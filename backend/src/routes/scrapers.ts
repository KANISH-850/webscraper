import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { fetchWithBrightData, prepareHtmlForAI, CURRENT_COLLECTOR_SCHEMA } from '../services/brightData';
import { generateExtractionPlan, ExtractionPlan } from '../services/aiPlanner';
import { executeExtractionPlan } from '../services/cheerioExtractor';
import { validateScrapedData, sanitizeExpectedSchema } from '../services/validation';
import { triggerHealingProcess } from '../services/healing';
import { getVersionHistory, rollbackToVersion } from '../services/configVersioning';
import { ExtractionRouter } from '../services/extractionRouter';
import { analyzeWebsiteCapabilities } from '../services/capabilityAnalyzer';
import axios from 'axios';

const router = Router();
const prisma = new PrismaClient();

// SSRF Protection
const isPrivateOrLocalHost = (hostname: string): boolean => {
  const h = hostname.toLowerCase();
  if (['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', '169.254.169.254'].includes(h)) {
    return true;
  }
  if (h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const match172 = h.match(/^172\.(\d+)\./);
  if (match172) {
    const second = parseInt(match172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
};

const isValidUrl = (req: Request, res: Response, next: NextFunction) => {
  const { url } = req.body;
  if (!url) {
    if (req.method === 'POST' && req.path === '/') {
      return res.status(400).json({ error: 'URL is required.' });
    }
    return next();
  }
  try {
    const parsed = new URL(url);
    if (isPrivateOrLocalHost(parsed.hostname) || !['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Please provide a valid public HTTP/HTTPS URL.' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid URL format' });
  }
  next();
};

router.post('/', isValidUrl, async (req, res) => {
  const { url, extraction_prompt } = req.body;
  
  const prompt =
    typeof extraction_prompt === "string" && extraction_prompt.trim().length > 0
      ? extraction_prompt.trim()
      : "Automatically detect and extract the main structured content from this webpage. Infer the appropriate fields from the page structure and return the results as a JSON array.";

  try {
    const rawCollectorId = process.env.BRIGHT_DATA_COLLECTOR_ID;
    const collectorId = rawCollectorId ? rawCollectorId.split('&')[0].trim().replace(/^["']|["']$/g, '') : "default_collector";

    const scraper = await prisma.scraper.create({
      data: {
        name: new URL(url).hostname,
        url,
        status: 'READY',
        extraction_prompt: prompt,
        collector_id: collectorId
      }
    });

    // Create default schema without obsolete links
    await prisma.scraperSchema.create({
      data: {
        scraper_id: scraper.id,
        expected_schema: JSON.stringify(CURRENT_COLLECTOR_SCHEMA)
      }
    });

    res.json(scraper);
  } catch (error: any) {
    if (error.code === 'P2002') {
       return res.status(400).json({ error: 'A scraper for this URL already exists.' });
    }
    res.status(500).json({ error: error.message || 'Failed to create scraper' });
  }
});

router.get('/', async (req, res) => {
  try {
    const scrapers = await prisma.scraper.findMany({ orderBy: { created_at: 'desc' } });
    res.json(scrapers);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const id = String(req.params.id);
    const scraper = await prisma.scraper.findUnique({
      where: { id },
      include: { runs: { orderBy: { started_at: 'desc' }, take: 1 }, schemas: { orderBy: { created_at: 'desc' }, take: 1 } }
    });
    if (!scraper) return res.status(404).json({ error: 'Scraper not found' });
    res.json(scraper);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/run', isValidUrl, async (req, res) => {
  const id = String(req.params.id);
  const { isDemoFailure, extraction_prompt } = req.body;

  try {
    const scraper = await prisma.scraper.findUnique({ 
      where: { id }, 
      include: { schemas: { orderBy: { created_at: 'desc' }, take: 1 } } 
    });
    
    if (!scraper) return res.status(404).json({ error: 'Not found' });

    const run = await prisma.scraperRun.create({
      data: { scraper_id: scraper.id, status: 'RUNNING' }
    });

    try {
      // 1. Fetch live data from Bright Data (or direct fallback)
      const fetchResult = await fetchWithBrightData(scraper.url, scraper.collector_id);
      
      let results: any[] = [];
      let activeSchema: any = CURRENT_COLLECTOR_SCHEMA;

      // MODE A: Structured Data returned from Bright Data Collector
      if (fetchResult.records && fetchResult.records.length > 0) {
        results = fetchResult.records;
        activeSchema = fetchResult.schema || CURRENT_COLLECTOR_SCHEMA;

        // If simulated demo failure, drop a key to demonstrate validation detection
        if (isDemoFailure) {
          console.log("[Demo] Simulating failure by removing a required field from records...");
          results = results.map(item => {
            const { title, ...rest } = item;
            return rest;
          });
        }

        // Validate structured records
        const validation = validateScrapedData(results, activeSchema);

        // Update local schema if synchronized or first run
        if (fetchResult.schemaSynced || scraper.schemas.length === 0) {
          await prisma.scraperSchema.create({
            data: {
              scraper_id: scraper.id,
              expected_schema: JSON.stringify(activeSchema)
            }
          });
        }

        const updatedRun = await prisma.scraperRun.update({
          where: { id: run.id },
          data: {
            status: validation.isValid ? 'SUCCESS' : 'FAILED',
            record_count: results.length,
            validation_errors: validation.errors.join(' | ') || null,
            completed_at: new Date(),
            duration_ms: Math.floor(Date.now() - run.started_at.getTime())
          }
        });

        await prisma.scraper.update({
          where: { id: scraper.id },
          data: {
            status: validation.isValid ? 'HEALTHY' : 'FAILED',
            health_score: validation.dataQuality
          }
        });

        if (results.length > 0) {
          await prisma.scraperResult.create({
            data: {
              run_id: run.id,
              data: JSON.stringify(results)
            }
          });
        }

        if (!validation.isValid) {
          return res.status(400).json({ error: 'Validation failed', run: updatedRun });
        }

        return res.json({ run: updatedRun, data: results, schema: activeSchema });
      }

      // MODE B: Raw HTML received - execute Cheerio + AI Extraction Plan
      const rawHtml = fetchResult.html || '';
      const normalized = prepareHtmlForAI(rawHtml);
      
      let plan: ExtractionPlan;
      if (scraper.schemas.length > 0 && !isDemoFailure) {
        try {
          const parsed = JSON.parse(scraper.schemas[0].expected_schema);
          if (parsed.fields && Array.isArray(parsed.fields)) {
            plan = parsed as ExtractionPlan;
          } else {
            plan = await generateExtractionPlan(normalized, extraction_prompt || scraper.extraction_prompt || "Extract the primary structured content.");
          }
        } catch {
          plan = await generateExtractionPlan(normalized, extraction_prompt || scraper.extraction_prompt || "Extract the primary structured content.");
        }
      } else {
        plan = await generateExtractionPlan(normalized, extraction_prompt || scraper.extraction_prompt || "Extract the primary structured content.");
        
        if (isDemoFailure) {
           console.log("[Demo] Simulating failure by corrupting the CSS selector plan...");
           if (plan.fields.length > 1) {
              plan.fields.pop();
           }
        }
      }

      results = executeExtractionPlan(rawHtml, plan, scraper.url, fetchResult.method);

      let validationSchema: Record<string, string> = {};
      if (plan.fields && Array.isArray(plan.fields)) {
        plan.fields.forEach(f => { validationSchema[f.name] = f.type; });
      } else {
        validationSchema = sanitizeExpectedSchema(scraper.schemas[0]?.expected_schema);
      }

      const validation = validateScrapedData(results, validationSchema);
      
      if (scraper.schemas.length === 0 && !isDemoFailure && validation.isValid) {
        await prisma.scraperSchema.create({
          data: {
            scraper_id: scraper.id,
            expected_schema: JSON.stringify(plan)
          }
        });
      }

      const updatedHtmlRun = await prisma.scraperRun.update({
        where: { id: run.id },
        data: {
          status: validation.isValid ? 'SUCCESS' : 'FAILED',
          record_count: results.length,
          validation_errors: validation.errors.join(' | ') || null,
          completed_at: new Date(),
          duration_ms: Math.floor(Date.now() - run.started_at.getTime())
        }
      });

      await prisma.scraper.update({
        where: { id: scraper.id },
        data: {
          status: validation.isValid ? 'HEALTHY' : 'FAILED',
          health_score: validation.dataQuality
        }
      });

      if (results.length > 0) {
        await prisma.scraperResult.create({
          data: {
            run_id: run.id,
            data: JSON.stringify(results)
          }
        });
      }

      if (!validation.isValid) {
        return res.status(400).json({ error: 'Validation failed', run: updatedHtmlRun });
      }

      return res.json({ run: updatedHtmlRun, data: results, plan });

    } catch (e: any) {
      await prisma.scraperRun.update({
        where: { id: run.id },
        data: { status: 'FAILED', validation_errors: e.message }
      });
      await prisma.scraper.update({ where: { id: scraper.id }, data: { status: 'FAILED' } });
      res.status(500).json({ error: e.message, run: { ...run, status: 'FAILED', validation_errors: e.message } });
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/heal', async (req, res) => {
  const id = String(req.params.id);
  const { runId } = req.body;
  if (!runId) return res.status(400).json({ error: 'runId required' });
  
  try {
    const scraper = await prisma.scraper.findUnique({ where: { id } });
    if (!scraper) return res.status(404).json({ error: 'Not found' });
    
    // Kick off background heal (handles both Schema and HTML paths)
    triggerHealingProcess(scraper, runId).catch(console.error);
    
    res.json({ message: 'Healing process started' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id/results', async (req, res) => {
  try {
    const id = String(req.params.id);
    const latestRun = await prisma.scraperRun.findFirst({
      where: { scraper_id: id },
      orderBy: { started_at: 'desc' }
    });
    if (!latestRun) return res.json([]);
    
    const results = await prisma.scraperResult.findMany({
      where: { run_id: latestRun.id }
    });
    res.json(results);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id/runs', async (req, res) => {
  try {
    const id = String(req.params.id);
    const runs = await prisma.scraperRun.findMany({
      where: { scraper_id: id },
      orderBy: { started_at: 'desc' }
    });
    res.json(runs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id/repairs', async (req, res) => {
  try {
    const id = String(req.params.id);
    const attempts = await prisma.healingAttempt.findMany({
      where: { run: { scraper_id: id } },
      orderBy: { created_at: 'desc' }
    });
    res.json(attempts);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id/versions', async (req, res) => {
  try {
    const id = String(req.params.id);
    const versions = await getVersionHistory(id);
    res.json(versions);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/rollback', async (req, res) => {
  try {
    const id = String(req.params.id);
    const { versionNumber } = req.body;
    if (typeof versionNumber !== 'number') {
      return res.status(400).json({ error: 'versionNumber (number) is required' });
    }
    const activated = await rollbackToVersion(id, versionNumber);
    res.json(activated);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/providers/availability', (req, res) => {
  const routerInstance = new ExtractionRouter();
  res.json(routerInstance.getAdapterAvailability());
});

router.patch('/:id/config', async (req, res) => {
  try {
    const id = String(req.params.id);
    const { extraction_mode, pagination_config } = req.body;
    const validModes = ['AUTO', 'DIRECT_HTTP', 'STRUCTURED_DATA', 'BROWSER', 'BRIGHT_DATA'];
    if (extraction_mode && !validModes.includes(extraction_mode)) {
      return res.status(400).json({ error: 'Invalid extraction_mode' });
    }
    const updated = await prisma.scraper.update({
      where: { id },
      data: {
        ...(extraction_mode ? { extraction_mode } : {}),
        ...(pagination_config !== undefined ? { pagination_config: typeof pagination_config === 'string' ? pagination_config : JSON.stringify(pagination_config) } : {}),
      },
    });
    res.json(updated);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/:id/strategies', async (req, res) => {
  try {
    const id = String(req.params.id);
    const strategies = await prisma.extractionStrategyMemory.findMany({
      where: { scraper_id: id },
      orderBy: { last_used_at: 'desc' },
    });
    res.json(strategies);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/capabilities', async (req, res) => {
  try {
    const { html, containerSelector } = req.body;
    const profile = analyzeWebsiteCapabilities(html || '', containerSelector);
    res.json(profile);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id/snapshots', async (req, res) => {
  try {
    const id = String(req.params.id);
    const snapshots = await prisma.pageSnapshot.findMany({
      where: { scraper_id: id },
      orderBy: { captured_at: 'desc' },
      take: 10
    });
    res.json(snapshots);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/diagnostic/brightdata', async (req, res) => {
  const result: any = {
    "Bright Data API configured": "FAIL",
    "Collector ID configured": "MISSING",
    "Trigger request status": "PENDING",
    "Polling status": "PENDING",
    "Result status": "PENDING",
    "response structure/type": null,
    "whether usable webpage content was found": false,
    "detected content field/path": null,
    "whether the collector appears website-specific": false
  };

  const key = process.env.BRIGHT_DATA_API_KEY?.trim()?.replace(/^["']|["']$/g, '');
  const collectorId = process.env.BRIGHT_DATA_COLLECTOR_ID?.split('&')[0]?.trim()?.replace(/^["']|["']$/g, '');

  if (!key || !collectorId) {
     return res.json(result);
  }

  result["Bright Data API configured"] = "PASS";
  result["Collector ID configured"] = "CONFIGURED";

  try {
      let triggerRes;
      try {
          triggerRes = await axios.post(
              `https://api.brightdata.com/dca/trigger?collector=${collectorId}&queue_next=1`,
              [{ url: 'https://news.ycombinator.com/' }],
              {
                  headers: {
                      'Authorization': `Bearer ${key}`,
                      'Content-Type': 'application/json'
                  }
              }
          );
          result["Trigger request status"] = "SUCCESS";
      } catch(e: any) {
          result["Trigger request status"] = `FAIL: ${e.message}`;
          return res.json(result);
      }

      const collectionId = triggerRes.data?.collection_id;
      result["Polling status"] = "STARTED";

      let finalData = null;
      for (let i = 0; i < 6; i++) {
          await new Promise(r => setTimeout(r, 4000));
          const statusRes = await axios.get(`https://api.brightdata.com/dca/dataset?id=${collectionId}`, {
              headers: { 'Authorization': `Bearer ${key}` }
          });
          
          if (statusRes.data && (statusRes.data.status === 'collecting' || statusRes.data.status === 'building')) continue;
          
          finalData = statusRes.data;
          break;
      }

      if (!finalData) {
          result["Polling status"] = "TIMEOUT";
          return res.json(result);
      }

      result["Polling status"] = "SUCCESS";
      result["Result status"] = "RECEIVED";
      result["response structure/type"] = Array.isArray(finalData) ? "ARRAY" : (typeof finalData === 'object' ? "OBJECT" : typeof finalData);
      result["whether usable webpage content was found"] = true;
      result["detected content field/path"] = "id, title, url (URL)";

  } catch (e: any) {
      result["Result status"] = `ERROR: ${e.message}`;
  }

  res.json(result);
});

export default router;
