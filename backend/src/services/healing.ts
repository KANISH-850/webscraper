import { PrismaClient } from '@prisma/client';
import { fetchWithBrightData, prepareHtmlForAI, diagnoseAndSyncSchema, CURRENT_COLLECTOR_SCHEMA, NON_RECOVERABLE_ERRORS } from './brightData';
import { analyzeSchemaDrift } from './aiDiagnosis';
import { ExtractionPlan } from './aiPlanner';
import { executeExtractionPlan } from './cheerioExtractor';
import { validateScrapedData, sanitizeExpectedSchema } from './validation';

const prisma = new PrismaClient();

export async function triggerHealingProcess(scraper: any, runId: string) {
  let attempt: any;
  try {
    const run = await prisma.scraperRun.findUnique({ where: { id: runId } });
    if (!run) throw new Error("Run not found");

    const failureReason = run.validation_errors || "Unknown structural failure";

    const isNonRecoverable = NON_RECOVERABLE_ERRORS.some(code => failureReason.includes(code));
    if (isNonRecoverable) {
      console.warn(`[Healing] Skipping AI self-healing for non-recoverable provider error: ${failureReason}`);
      await prisma.healingAttempt.create({
        data: {
          run_id: runId,
          status: 'FAILED',
          diagnosis: `Non-recoverable provider error: ${failureReason}`,
          repair_strategy: 'NONE (Provider/configuration error cannot be fixed by AI selector repair)'
        }
      });
      await prisma.scraper.update({
        where: { id: scraper.id },
        data: { status: 'FAILED' }
      });
      return;
    }

    attempt = await prisma.healingAttempt.create({
      data: {
        run_id: runId,
        status: 'PENDING',
        diagnosis: failureReason,
        repair_strategy: 'Evaluating schema vs HTML healing path...'
      }
    });

    await prisma.scraper.update({
      where: { id: scraper.id },
      data: { status: 'HEALING' }
    });

    // -------------------------------------------------------------
    // PATH 1: SCHEMA DIAGNOSIS & RECOVERY (for Bright Data schema issues)
    // -------------------------------------------------------------
    const isSchemaFailure = failureReason.includes('output_schema_incompatible') ||
                            failureReason.includes('input_schema_incompatible') ||
                            failureReason.includes('BRIGHT_DATA_TRIGGER_FAILED') ||
                            failureReason.includes('SCHEMA_VALIDATION_FAILED');

    if (isSchemaFailure) {
      console.log(`[Healing] Identified schema-level issue for ${scraper.url}. Initiating schema synchronization...`);
      
      const apiKey = process.env.BRIGHT_DATA_API_KEY?.trim().replace(/^["']|["']$/g, '') || '';
      const collectorId = scraper.collector_id || process.env.BRIGHT_DATA_COLLECTOR_ID?.split('&')[0]?.trim() || '';

      const syncResult = await diagnoseAndSyncSchema(collectorId, scraper.url, apiKey);
      const synchronizedSchema = syncResult.schema || CURRENT_COLLECTOR_SCHEMA;

      // Update or create schema record in database
      await prisma.scraperSchema.create({
        data: {
          scraper_id: scraper.id,
          expected_schema: JSON.stringify(synchronizedSchema)
        }
      });

      const validation = validateScrapedData(syncResult.records || [], synchronizedSchema);

      if (validation.isValid) {
        await prisma.healingAttempt.update({
          where: { id: attempt.id },
          data: {
            status: 'SUCCESS',
            diagnosis: 'Bright Data collector schema synchronized with output definition (id, title, url as URL). Obsolete links removed.',
            repair_strategy: JSON.stringify(synchronizedSchema)
          }
        });

        const newRun = await prisma.scraperRun.create({
          data: {
            scraper_id: scraper.id,
            status: 'HEALED',
            record_count: (syncResult.records || []).length,
            duration_ms: 0,
            completed_at: new Date()
          }
        });

        await prisma.scraperResult.create({
          data: { run_id: newRun.id, data: JSON.stringify(syncResult.records || []) }
        });

        await prisma.scraper.update({
          where: { id: scraper.id },
          data: { status: 'HEALED', health_score: validation.dataQuality }
        });

        console.log(`[Healing] Successfully healed scraper ${scraper.id} via Schema Synchronization.`);
        return;
      }
    }

    // -------------------------------------------------------------
    // PATH 2: GEMINI HTML & CSS SELECTOR HEALING (for DOM drift)
    // -------------------------------------------------------------
    console.log(`[Healing] Proceeding to Gemini HTML healing for ${scraper.url}`);
    
    const schemaRecord = await prisma.scraperSchema.findFirst({
        where: { scraper_id: scraper.id },
        orderBy: { created_at: 'desc' }
    });

    let oldPlan: ExtractionPlan;
    if (schemaRecord) {
      try {
        oldPlan = JSON.parse(schemaRecord.expected_schema);
      } catch {
        oldPlan = { record_type: 'item', container_selector: 'body', fields: [] };
      }
    } else {
      oldPlan = { record_type: 'item', container_selector: 'body', fields: [] };
    }

    // 1. Re-fetch Live HTML
    const fetchResult = await fetchWithBrightData(scraper.url, scraper.collector_id);
    if (!fetchResult.html) {
      // If direct records returned, validate directly
      if (fetchResult.records) {
        const validation = validateScrapedData(fetchResult.records, CURRENT_COLLECTOR_SCHEMA);
        await prisma.scraperResult.create({
          data: { run_id: run.id, data: JSON.stringify(fetchResult.records) }
        });
        await prisma.scraper.update({
          where: { id: scraper.id },
          data: { status: 'HEALED', health_score: validation.dataQuality }
        });
        return;
      }
      throw new Error("HTML_FETCH_FAILED: Unable to retrieve HTML content for DOM repair.");
    }

    const rawHtml = fetchResult.html;
    const normalized = prepareHtmlForAI(rawHtml);

    // 2. AI Diagnosis with Gemini
    console.log(`[Healing] Analyzing HTML structural drift with Gemini AI...`);
    const { diagnosis, newPlan, confidence } = await analyzeSchemaDrift(
        normalized, 
        oldPlan, 
        run.validation_errors || "", 
        scraper.extraction_prompt || "Recover the original structure"
    );

    // 3. Re-run Extraction with NEW plan (before persisting, so failed repairs don't overwrite working schemas)
    console.log(`[Healing] Executing repaired extraction plan...`);
    const results = executeExtractionPlan(rawHtml, newPlan, scraper.url, fetchResult.method);

    // 4. Validation
    const validationSchema: any = {};
    if (newPlan.fields && Array.isArray(newPlan.fields)) {
      newPlan.fields.forEach(f => { validationSchema[f.name] = f.type; });
    }
    const validation = validateScrapedData(results, validationSchema);

    // 5. Finalize (only persist newPlan if validation succeeds)
    if (validation.isValid) {
        await prisma.scraperSchema.create({
            data: {
                scraper_id: scraper.id,
                expected_schema: JSON.stringify(newPlan)
            }
        });
        await prisma.healingAttempt.update({
            where: { id: attempt.id },
            data: {
                status: 'SUCCESS',
                diagnosis: diagnosis,
                repair_strategy: JSON.stringify(newPlan.fields)
            }
        });

        const newRun = await prisma.scraperRun.create({
            data: {
                scraper_id: scraper.id,
                status: 'HEALED',
                record_count: results.length,
                duration_ms: 0,
                completed_at: new Date()
            }
        });

        await prisma.scraperResult.create({
            data: { run_id: newRun.id, data: JSON.stringify(results) }
        });

        await prisma.scraper.update({
            where: { id: scraper.id },
            data: { status: 'HEALED', health_score: validation.dataQuality }
        });
        
        console.log(`[Healing] Successfully healed scraper ${scraper.id} via Gemini AI HTML repair.`);
    } else {
        throw new Error(`Repaired plan still failed validation: ${validation.errors.join(' | ')}`);
    }

  } catch (err: any) {
    console.error(`[Healing] Failed:`, err.message);
    if (attempt) {
        await prisma.healingAttempt.update({
            where: { id: attempt.id },
            data: { status: 'FAILED', diagnosis: err.message }
        });
    }
    await prisma.scraper.update({
        where: { id: scraper.id },
        data: { status: 'FAILED' }
    });
  }
}
