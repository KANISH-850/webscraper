import { PrismaClient } from '@prisma/client';
import { fetchWithBrightData, prepareHtmlForAI } from './brightData';
import { analyzeSchemaDrift } from './aiDiagnosis';
import { ExtractionPlan } from './aiPlanner';
import { executeExtractionPlan } from './cheerioExtractor';
import { validateScrapedData } from './validation';

const prisma = new PrismaClient();

export async function triggerHealingProcess(scraper: any, runId: string) {
  let attempt;
  try {
    const run = await prisma.scraperRun.findUnique({ where: { id: runId } });
    if (!run) throw new Error("Run not found");

    const schemaRecord = await prisma.scraperSchema.findFirst({
        where: { scraper_id: scraper.id },
        orderBy: { created_at: 'desc' }
    });
    if (!schemaRecord) throw new Error("No previous schema exists to heal from.");
    
    const oldPlan = JSON.parse(schemaRecord.expected_schema) as ExtractionPlan;

    attempt = await prisma.healingAttempt.create({
      data: {
        scraper_id: scraper.id,
        run_id: runId,
        status: 'HEALING',
        failure_reason: run.validation_errors || "Unknown structural failure"
      }
    });

    await prisma.scraper.update({
        where: { id: scraper.id },
        data: { status: 'HEALING' }
    });

    // 1. Re-fetch Live HTML
    console.log(`[Healing] Fetching live HTML for ${scraper.url}`);
    const { html: rawHtml, method } = await fetchWithBrightData(scraper.url);
    const normalized = prepareHtmlForAI(rawHtml);

    // 2. AI Diagnosis
    console.log(`[Healing] Analyzing drift...`);
    const { diagnosis, newPlan, confidence } = await analyzeSchemaDrift(
        normalized, 
        oldPlan, 
        run.validation_errors || "", 
        "Recover the original structure"
    );

    // 3. Save new Plan
    // (Note: Removed 'version' from here to match previous schema fix)
    const newSchemaRecord = await prisma.scraperSchema.create({
        data: {
            scraper_id: scraper.id,
            expected_schema: JSON.stringify(newPlan)
        }
    });

    // 4. Re-run Extraction with NEW plan
    console.log(`[Healing] Executing new extraction plan...`);
    const results = executeExtractionPlan(rawHtml, newPlan, scraper.url, method);

    // 5. Validation
    const validationSchema: any = {};
    oldPlan.fields.forEach(f => { validationSchema[f.name] = f.type; });
    const validation = validateScrapedData(results, validationSchema);

    // 6. Finalize
    if (validation.isValid) {
        await prisma.healingAttempt.update({
            where: { id: attempt.id },
            data: {
                status: 'SUCCESS',
                diagnosis: diagnosis,
                repair_strategy: JSON.stringify(newPlan.fields),
                completed_at: new Date()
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
        
        console.log(`[Healing] Successfully healed scraper ${scraper.id}`);
    } else {
        throw new Error(`Repaired plan still failed validation: ${validation.errors.join(' | ')}`);
    }

  } catch (err: any) {
    console.error(`[Healing] Failed:`, err.message);
    if (attempt) {
        await prisma.healingAttempt.update({
            where: { id: attempt.id },
            data: { status: 'FAILED', diagnosis: err.message, completed_at: new Date() }
        });
    }
    await prisma.scraper.update({
        where: { id: scraper.id },
        data: { status: 'FAILED' }
    });
  }
}
