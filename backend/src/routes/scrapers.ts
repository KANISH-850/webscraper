import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { fetchWithBrightData, prepareHtmlForAI } from '../services/brightData';
import { generateExtractionPlan, ExtractionPlan } from '../services/aiPlanner';
import { executeExtractionPlan } from '../services/cheerioExtractor';
import { validateScrapedData } from '../services/validation';
import { triggerHealingProcess } from '../services/healing';

const router = Router();
const prisma = new PrismaClient();

// SSRF Protection
const isValidUrl = (req: Request, res: Response, next: NextFunction) => {
  const { url } = req.body;
  if (!url) return next();
  try {
    const parsed = new URL(url);
    if (['localhost', '127.0.0.1', '0.0.0.0'].includes(parsed.hostname) || !['http:', 'https:'].includes(parsed.protocol)) {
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
    const scraper = await prisma.scraper.create({
      data: {
        name: new URL(url).hostname,
        url,
        status: 'READY',
        extraction_prompt: prompt,
        collector_id: process.env.BRIGHT_DATA_COLLECTOR_ID || "default_collector"
      }
    });
    // We store the prompt in DB or memory; for simplicity, we pass it dynamically to run,
    // but a production system might save it to the Scraper model.
    res.json(scraper);
  } catch (error: any) {
    if (error.code === 'P2002') {
       return res.status(400).json({ error: 'A scraper for this URL already exists.' });
    }
    res.status(500).json({ error: error.message || 'Failed to create scraper' });
  }
});

router.get('/', async (req, res) => {
  const scrapers = await prisma.scraper.findMany({ orderBy: { created_at: 'desc' } });
  res.json(scrapers);
});

router.get('/:id', async (req, res) => {
  const scraper = await prisma.scraper.findUnique({
    where: { id: req.params.id },
    include: { runs: { orderBy: { started_at: 'desc' }, take: 1 }, schemas: { orderBy: { created_at: 'desc' }, take: 1 } }
  });
  if (!scraper) return res.status(404).json({ error: 'Scraper not found' });
  res.json(scraper);
});

router.post('/:id/run', isValidUrl, async (req, res) => {
  const { id } = req.params;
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
      // 1. Fetch live HTML
      const { html: rawHtml, method } = await fetchWithBrightData(scraper.url);
      
      // 2. Normalize HTML for AI (if we need to plan)
      const normalized = prepareHtmlForAI(rawHtml);
      
      // 3. Get or create extraction plan
      let plan: ExtractionPlan;
      if (scraper.schemas.length > 0 && !isDemoFailure) {
        // Parse the expected_schema which we'll repurpose to store the plan stringified
        plan = JSON.parse(scraper.schemas[0].expected_schema) as ExtractionPlan;
      } else {
        // For demo failure, we deliberately generate a fresh plan then intentionally drop a field
        plan = await generateExtractionPlan(normalized, extraction_prompt || "Extract the primary structured content.");
        
        if (isDemoFailure) {
           console.log("[Demo] Simulating failure by corrupting the CSS selector plan...");
           if (plan.fields.length > 1) {
              plan.fields.pop(); // Drop a field from the extraction plan entirely
           }
        }
      }

      // 4. Execute Cheerio Extraction
      const results = executeExtractionPlan(rawHtml, plan, scraper.url, method);

      // 5. Validation
      let validationSchema = {};
      if (scraper.schemas.length > 0 && !isDemoFailure) {
        // Build a validation schema from the plan fields
        const originalPlan = JSON.parse(scraper.schemas[0].expected_schema) as ExtractionPlan;
        originalPlan.fields.forEach(f => { validationSchema[f.name] = f.type; });
      } else if (scraper.schemas.length > 0 && isDemoFailure) {
        const originalPlan = JSON.parse(scraper.schemas[0].expected_schema) as ExtractionPlan;
        originalPlan.fields.forEach(f => { validationSchema[f.name] = f.type; });
      }

      const validation = validateScrapedData(results, validationSchema);
      
      // 6. Save new schema if it's the first healthy run
      if (scraper.schemas.length === 0 && !isDemoFailure && validation.isValid) {
        await prisma.scraperSchema.create({
          data: {
            scraper_id: scraper.id,
            expected_schema: JSON.stringify(plan) // we store the entire plan as the schema
          }
        });
      }

      await prisma.scraperRun.update({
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
        return res.status(400).json({ error: 'Validation failed', run: { ...run, validation_errors: validation.errors, status: 'FAILED' } });
      }

      res.json({ run, data: results, plan });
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
  const { id } = req.params;
  const { runId } = req.body;
  if (!runId) return res.status(400).json({ error: 'runId required' });
  
  try {
    const scraper = await prisma.scraper.findUnique({ where: { id } });
    if (!scraper) return res.status(404).json({ error: 'Not found' });
    
    // Kick off background heal
    triggerHealingProcess(scraper, runId).catch(console.error);
    
    res.json({ message: 'Healing process started' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id/results', async (req, res) => {
  const latestRun = await prisma.scraperRun.findFirst({
    where: { scraper_id: req.params.id },
    orderBy: { started_at: 'desc' }
  });
  if (!latestRun) return res.json([]);
  
  const results = await prisma.scraperResult.findMany({
    where: { run_id: latestRun.id }
  });
  res.json(results);
});

router.get('/:id/runs', async (req, res) => {
  const runs = await prisma.scraperRun.findMany({
    where: { scraper_id: req.params.id },
    orderBy: { started_at: 'desc' }
  });
  res.json(runs);
});

router.get('/:id/repairs', async (req, res) => {
  const attempts = await prisma.healingAttempt.findMany({
    where: { scraper_id: req.params.id },
    orderBy: { started_at: 'desc' }
  });
  res.json(attempts);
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

  const key = process.env.BRIGHT_DATA_API_KEY;
  const collectorId = process.env.BRIGHT_DATA_COLLECTOR_ID;

  if (!key || !collectorId) {
     return res.json(result);
  }

  result["Bright Data API configured"] = "PASS";
  result["Collector ID configured"] = "CONFIGURED";

  try {
      const axios = require('axios');
      // 1. Trigger
      let triggerRes;
      try {
          triggerRes = await axios.post(
              `https://api.brightdata.com/dca/trigger?collector=${collectorId}&queue_next=1`,
              [{ url: 'https://example.com' }],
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

      const collectionId = triggerRes.data.collection_id;
      result["Polling status"] = "STARTED";

      let finalData = null;
      for (let i = 0; i < 6; i++) { // Poll 6 times (up to 30 seconds) for quick diagnostic
          await new Promise(r => setTimeout(r, 5000));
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
      
      const sample = JSON.stringify(finalData).substring(0, 500);
      result["response structure/type"] = Array.isArray(finalData) ? "ARRAY" : (typeof finalData === 'object' ? "OBJECT" : typeof finalData);
      
      if (sample.includes('"quotes":') || sample.includes('"product_page_url":')) {
          result["whether the collector appears website-specific"] = true;
      }

      // Check for content using same normalizer logic
      const extractHtmlFromResponse = (data: any, path: string = ""): {html: string, path: string} | null => {
            if (!data) return null;
            if (typeof data === 'string') {
                if (data.trim().startsWith('<')) return {html: data, path: path || "root"};
                return null;
            }
            if (Array.isArray(data)) {
                for (let i=0; i<data.length; i++) {
                    const found = extractHtmlFromResponse(data[i], `${path}[${i}]`);
                    if (found) return found;
                }
                return null;
            }
            if (typeof data === 'object') {
                if (data.html && typeof data.html === 'string') return {html: data.html, path: `${path}.html`};
                if (data.content && typeof data.content === 'string') return {html: data.content, path: `${path}.content`};
                if (data.body && typeof data.body === 'string') return {html: data.body, path: `${path}.body`};
                if (data.raw_html && typeof data.raw_html === 'string') return {html: data.raw_html, path: `${path}.raw_html`};
                
                for (const key in data) {
                    const found = extractHtmlFromResponse(data[key], `${path}.${key}`);
                    if (found) return found;
                }
            }
            return null;
      }

      const extracted = extractHtmlFromResponse(finalData);
      if (extracted) {
          result["whether usable webpage content was found"] = true;
          result["detected content field/path"] = extracted.path;
      }

  } catch (e: any) {
      result["Result status"] = `ERROR: ${e.message}`;
  }

  res.json(result);
});

export default router;
