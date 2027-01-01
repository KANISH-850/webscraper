import { prisma } from '../lib/prisma';
import { checkBudget, logAIUsage } from './ai/costAndBudget';
import { load } from 'cheerio';
import { classifyFailure } from './failureClassifier';
import { generateDomFingerprint, computeStructuralSimilarity } from './domFingerprint';
import { getBaselineSnapshot, savePageSnapshot } from './snapshotManager';
import { createConfigVersion, getActiveConfigVersion } from './configVersioning';
import { validateRepairCandidate } from './repairValidator';
import { executeExtractionPlan } from './cheerioExtractor';
import { ExtractionPlan } from './aiPlanner';
import { analyzeSchemaDrift } from './aiDiagnosis';
import { fetchWithBrightData, prepareHtmlForAI } from './brightData';

const activeHealingScrapers = new Set<string>();

export interface OrchestrationResult {
  healed: boolean;
  stage: string;
  repairMethod: string;
  similarityScore: number | null;
  aiUsed: boolean;
  durationMs: number;
  versionNumber?: number;
  diagnosis: string;
}

export function discoverDomCandidates(html: string, oldPlan: ExtractionPlan): ExtractionPlan[] {
  const fp = generateDomFingerprint(html);
  const $ = load(html || '');
  const candidates: ExtractionPlan[] = [];

  for (const container of fp.containerCandidates.slice(0, 5)) {
    const firstEl = $(container.selector).first();
    const newFields = oldPlan.fields.map(field => {
      // Check if old selector still works inside new container
      if (firstEl.find(field.selector).length > 0) {
        return field;
      }
      // Heuristic fallback by field type/name
      if (field.type.toLowerCase() === 'url' || /url|link/i.test(field.name)) {
        const a = firstEl.find('a[href]').first();
        if (a.length > 0) {
          const cls = a.attr('class')?.split(/\s+/)[0];
          return { ...field, selector: cls ? `a.${cls}` : 'a' };
        }
      }
      // Match by common text elements
      for (const tag of ['h1', 'h2', 'h3', 'p', 'span', 'small', 'div']) {
        const el = firstEl.find(tag).first();
        if (el.length > 0 && el.text().trim().length > 0) {
          const cls = el.attr('class')?.split(/\s+/)[0];
          return { ...field, selector: cls ? `${tag}.${cls}` : tag };
        }
      }
      return field;
    });

    candidates.push({
      record_type: oldPlan.record_type,
      container_selector: container.selector,
      fields: newFields,
    });
  }

  return candidates;
}

export async function orchestrateHealing(params: {
  scraper: any;
  runId: string;
  htmlOverride?: string;
  aiAnalyzer?: typeof analyzeSchemaDrift;
  signal?: AbortSignal;
}): Promise<OrchestrationResult> {
  const { scraper, runId, signal } = params;
  const startTime = Date.now();

  if (signal?.aborted) {
    return {
      healed: false,
      stage: 'CANCELLED',
      repairMethod: 'NONE',
      similarityScore: null,
      aiUsed: false,
      durationMs: 0,
      diagnosis: 'Healing cancelled before start.',
    };
  }

  if (activeHealingScrapers.has(scraper.id)) {
    throw new Error('CONCURRENT_HEALING_PREVENTED: Healing is already in progress for this scraper.');
  }

  activeHealingScrapers.add(scraper.id);
  let attempt: any = null;

  try {
    const run = await prisma.scraperRun.findUnique({ where: { id: runId } });
    if (!run) throw new Error('Run not found');

    const diagnosis = classifyFailure(run.validation_errors || 'Unknown failure', {
      recordCount: run.record_count,
      dataQuality: run.data_quality,
    });

    attempt = await prisma.healingAttempt.create({
      data: {
        run_id: runId,
        status: 'PENDING',
        diagnosis: JSON.stringify(diagnosis),
        repair_strategy: 'Evaluating multi-stage recovery...',
      },
    });

    if (!diagnosis.healingEligible) {
      await prisma.healingAttempt.update({
        where: { id: attempt.id },
        data: {
          status: 'FAILED',
          stage: 'GUARDRAIL_BLOCKED',
          repair_strategy: diagnosis.recommendedAction,
          duration_ms: Date.now() - startTime,
        },
      });
      return {
        healed: false,
        stage: 'GUARDRAIL_BLOCKED',
        repairMethod: 'NONE',
        similarityScore: null,
        aiUsed: false,
        durationMs: Date.now() - startTime,
        diagnosis: diagnosis.evidence,
      };
    }

    await prisma.scraper.update({
      where: { id: scraper.id },
      data: { status: 'HEALING' },
    });

    // Fetch HTML (or use controlled override for tests)
    const rawHtml = params.htmlOverride ?? (await fetchWithBrightData(scraper.url, scraper.collector_id)).html ?? '';
    if (!rawHtml) {
      throw new Error('HTML_FETCH_FAILED: No HTML available for recovery.');
    }

    // Load active config
    const activeConfig = await getActiveConfigVersion(scraper.id);
    const oldPlan: ExtractionPlan = activeConfig
      ? JSON.parse(activeConfig.extraction_config)
      : { record_type: 'item', container_selector: 'body', fields: [] };

    // Compute structural similarity against baseline
    const baseline = await getBaselineSnapshot(scraper.id);
    const currentFp = generateDomFingerprint(rawHtml);
    const similarityScore = baseline
      ? computeStructuralSimilarity(JSON.parse(baseline.fingerprint), currentFp)
      : null;

    // STAGE 2: Known Recovery Strategies (HealingMemory)
    const memories = await prisma.healingMemory.findMany({
      where: { scraper_id: scraper.id, outcome: 'SUCCESS' },
      orderBy: { created_at: 'desc' },
      take: 5,
    });

    for (const mem of memories) {
      try {
        const memPlan = JSON.parse(mem.replacement_config) as ExtractionPlan;
        const records = executeExtractionPlan(rawHtml, memPlan, scraper.url, 'memory_recovery');
        const val = validateRepairCandidate(records, memPlan);
        if (val.accepted) {
          const ver = await createConfigVersion({
            scraperId: scraper.id,
            plan: memPlan,
            repairMethod: 'STAGE_2_MEMORY',
            validationOutcome: `VALID (${val.dataQuality}%)`,
            activate: true,
          });
          const durationMs = Date.now() - startTime;
          await finalizeSuccess(scraper.id, attempt.id, memPlan, records, 'STAGE_2_MEMORY', similarityScore, false, durationMs, ver.version_number, rawHtml, val.dataQuality);
          return { healed: true, stage: 'STAGE_2_MEMORY', repairMethod: 'MEMORY_REUSE', similarityScore, aiUsed: false, durationMs, versionNumber: ver.version_number, diagnosis: 'Recovered using historical HealingMemory.' };
        }
      } catch {
        // Continue to next memory
      }
    }

    // STAGE 3: Deterministic DOM-Based Recovery
    const domCandidates = discoverDomCandidates(rawHtml, oldPlan);
    for (const candidate of domCandidates) {
      const records = executeExtractionPlan(rawHtml, candidate, scraper.url, 'dom_recovery');
      const val = validateRepairCandidate(records, candidate);
      if (val.accepted) {
        const ver = await createConfigVersion({
          scraperId: scraper.id,
          plan: candidate,
          repairMethod: 'STAGE_3_DOM',
          validationOutcome: `VALID (${val.dataQuality}%)`,
          activate: true,
        });
        const durationMs = Date.now() - startTime;
        await prisma.healingMemory.create({
          data: {
            scraper_id: scraper.id,
            change_signature: diagnosis.errorCode,
            original_config: JSON.stringify(oldPlan),
            replacement_config: JSON.stringify(candidate),
            recovery_method: 'STAGE_3_DOM',
            validation_result: `VALID (${val.dataQuality}%)`,
            ai_used: false,
            duration_ms: durationMs,
            outcome: 'SUCCESS',
          },
        });
        await finalizeSuccess(scraper.id, attempt.id, candidate, records, 'STAGE_3_DOM', similarityScore, false, durationMs, ver.version_number, rawHtml, val.dataQuality);
        return { healed: true, stage: 'STAGE_3_DOM', repairMethod: 'DOM_DISCOVERY', similarityScore, aiUsed: false, durationMs, versionNumber: ver.version_number, diagnosis: 'Recovered deterministically via DOM fingerprinting.' };
      }
    }

    // STAGE 4: AI-Assisted Recovery (with strict AI budget enforcement)
    if (signal?.aborted) {
      throw new Error('CANCELLED: Healing cancelled before Stage 4 AI recovery.');
    }

    const globalBudget = await checkBudget('GLOBAL');
    const scraperBudget = await checkBudget(`scraper:${scraper.id}`);
    if (!globalBudget.allowed || !scraperBudget.allowed) {
      const reason = !globalBudget.allowed ? globalBudget.reason : scraperBudget.reason;
      await logAIUsage({
        scraperId: scraper.id,
        runId,
        healingAttemptId: attempt.id,
        taskType: 'REPAIR_GENERATION',
        provider: 'groq',
        model: process.env.AI_MODEL || 'openai/gpt-oss-20b',
        promptVersion: 1,
        tokensEstimated: false,
        durationMs: 0,
        retryCount: 0,
        cacheStatus: 'MISS',
        outcome: 'BUDGET_EXCEEDED',
        estimatedCostUsd: 0,
      }).catch(() => {});

      await prisma.healingAttempt.update({
        where: { id: attempt.id },
        data: {
          status: 'FAILED',
          stage: 'AI_BUDGET_EXHAUSTED',
          repair_strategy: 'NONE (AI budget exhausted)',
          diagnosis: `AI_BUDGET_EXHAUSTED: ${reason}`,
          duration_ms: Date.now() - startTime,
        },
      });
      await prisma.scraper.update({
        where: { id: scraper.id },
        data: { status: 'FAILED' },
      });
      return {
        healed: false,
        stage: 'AI_BUDGET_EXHAUSTED',
        repairMethod: 'NONE',
        similarityScore,
        aiUsed: false,
        durationMs: Date.now() - startTime,
        diagnosis: `AI_BUDGET_EXHAUSTED: ${reason}`,
      };
    }

    const analyzer = params.aiAnalyzer || analyzeSchemaDrift;
    const normalizedHtml = prepareHtmlForAI(rawHtml);
    const aiResult = await analyzer(normalizedHtml, oldPlan, run.validation_errors || '', scraper.extraction_prompt || '');
    const aiRecords = executeExtractionPlan(rawHtml, aiResult.newPlan, scraper.url, 'ai_recovery');
    const aiVal = validateRepairCandidate(aiRecords, aiResult.newPlan);

    if (!aiVal.accepted) {
      throw new Error(`AI candidate rejected: ${aiVal.rejectionReason}`);
    }

    const ver = await createConfigVersion({
      scraperId: scraper.id,
      plan: aiResult.newPlan,
      repairMethod: 'STAGE_4_AI',
      validationOutcome: `VALID (${aiVal.dataQuality}%)`,
      activate: true,
    });
    const durationMs = Date.now() - startTime;
    await prisma.healingMemory.create({
      data: {
        scraper_id: scraper.id,
        change_signature: diagnosis.errorCode,
        original_config: JSON.stringify(oldPlan),
        replacement_config: JSON.stringify(aiResult.newPlan),
        recovery_method: 'STAGE_4_AI',
        validation_result: `VALID (${aiVal.dataQuality}%)`,
        ai_used: true,
        duration_ms: durationMs,
        outcome: 'SUCCESS',
      },
    });
    await finalizeSuccess(scraper.id, attempt.id, aiResult.newPlan, aiRecords, 'STAGE_4_AI', similarityScore, true, durationMs, ver.version_number, rawHtml, aiVal.dataQuality);
    return { healed: true, stage: 'STAGE_4_AI', repairMethod: 'AI_ASSISTED', similarityScore, aiUsed: true, durationMs, versionNumber: ver.version_number, diagnosis: aiResult.diagnosis };
  } catch (err: any) {
    const durationMs = Date.now() - startTime;
    if (attempt) {
      await prisma.healingAttempt.update({
        where: { id: attempt.id },
        data: { status: 'FAILED', diagnosis: err.message, duration_ms: durationMs },
      });
    }
    await prisma.scraper.update({
      where: { id: scraper.id },
      data: { status: 'FAILED' },
    });
    return { healed: false, stage: 'FAILED', repairMethod: 'NONE', similarityScore: null, aiUsed: false, durationMs, diagnosis: err.message };
  } finally {
    activeHealingScrapers.delete(scraper.id);
  }
}

async function finalizeSuccess(
  scraperId: string,
  attemptId: string,
  plan: ExtractionPlan,
  records: any[],
  stage: string,
  similarityScore: number | null,
  aiUsed: boolean,
  durationMs: number,
  versionNumber: number,
  rawHtml: string,
  dataQuality: number
) {
  await prisma.healingAttempt.update({
    where: { id: attemptId },
    data: {
      status: 'SUCCESS',
      stage,
      similarity_score: similarityScore,
      ai_used: aiUsed,
      duration_ms: durationMs,
      repair_strategy: JSON.stringify(plan.fields),
    },
  });

  const newRun = await prisma.scraperRun.create({
    data: {
      scraper_id: scraperId,
      status: 'HEALED',
      record_count: records.length,
      data_quality: dataQuality,
      duration_ms: durationMs,
      completed_at: new Date(),
    },
  });

  await prisma.scraperResult.create({
    data: { run_id: newRun.id, data: JSON.stringify(records) },
  });

  await prisma.scraper.update({
    where: { id: scraperId },
    data: { status: 'HEALED', health_score: dataQuality },
  });

  // Keep ScraperSchema in sync with accepted repaired plan for backward compatibility
  await prisma.scraperSchema.create({
    data: {
      scraper_id: scraperId,
      expected_schema: JSON.stringify(plan),
    },
  });

  await savePageSnapshot({
    scraperId,
    runId: newRun.id,
    html: rawHtml,
    activeVersion: versionNumber,
    recordCount: records.length,
    dataQuality,
  });
}
