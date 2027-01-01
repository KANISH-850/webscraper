import { prisma } from '../lib/prisma';
import { ExtractionRouter, AttemptLog } from './extractionRouter';
import { ExtractionMode } from './adapters/types';
import { ExtractionPlan } from './aiPlanner';
import { evaluateDataQuality, QualityRule, QualityEvaluationResult } from './quality/qualityEngine';
import { profileDataset } from './quality/dataProfiler';
import { classifyFailure, StructuredDiagnosis } from './failureClassifier';
import { orchestrateHealing, OrchestrationResult } from './healingOrchestrator';
import { getActiveConfigVersion } from './configVersioning';
import { savePageSnapshot } from './snapshotManager';
import { CURRENT_COLLECTOR_SCHEMA } from './brightData';

export type LifecycleEventType =
  | 'EXECUTION_STARTED'
  | 'EXTRACTION_METHOD_SELECTED'
  | 'PAGE_EXTRACTED'
  | 'VALIDATION_STARTED'
  | 'QUALITY_ISSUE_DETECTED'
  | 'DATASET_QUARANTINED'
  | 'HEALING_INITIATED'
  | 'REPAIR_CANDIDATE_VALIDATED'
  | 'RESULTS_PERSISTED'
  | 'EXECUTION_COMPLETED'
  | 'EXECUTION_FAILED'
  | 'EXECUTION_CANCELLED';

export interface LifecycleEvent {
  type: LifecycleEventType;
  stage: string;
  message: string;
  progress?: number;
  metadata?: Record<string, any>;
}

export interface ExecutionLifecycleOptions {
  scraperId: string;
  runId?: string;
  extractionPromptOverride?: string;
  isDemoFailure?: boolean;
  executionMode?: 'LIVE' | 'DEMO' | 'TEST';
  autoHeal?: boolean;
  htmlOverride?: string;
  router?: ExtractionRouter;
  aiAnalyzer?: any;
  signal?: AbortSignal;
  onEvent?: (event: LifecycleEvent) => Promise<void> | void;
}

export interface ExecutionLifecycleResult {
  run: any;
  accepted: boolean;
  data: any[];
  plan?: ExtractionPlan;
  schema?: any;
  extractionMethod: string;
  attemptHistory: AttemptLog[];
  qualityReport: QualityEvaluationResult;
  quarantinedId?: string;
  healingResult?: OrchestrationResult;
  diagnosis?: StructuredDiagnosis;
  duplicatePrevented?: boolean;
}

function deriveRulesFromSchema(schemaObj: any): QualityRule[] {
  const rules: QualityRule[] = [];
  if (schemaObj?.fields && Array.isArray(schemaObj.fields)) {
    for (const f of schemaObj.fields) {
      rules.push({
        id: `REQ_${f.name}`,
        field: f.name,
        type: 'required',
        severity: 'CRITICAL',
      });
    }
  } else if (schemaObj && typeof schemaObj === 'object') {
    for (const [field, type] of Object.entries(schemaObj)) {
      if (field === 'links') continue;
      rules.push({
        id: `REQ_${field}`,
        field,
        type: 'required',
        severity: 'CRITICAL',
      });
      if (typeof type === 'string') {
        rules.push({
          id: `TYPE_${field}`,
          field,
          type: 'datatype',
          severity: 'WARNING',
          params: { dataType: type },
        });
      }
    }
  }
  return rules;
}

export async function executeScraperLifecycle(
  options: ExecutionLifecycleOptions
): Promise<ExecutionLifecycleResult> {
  const { scraperId, signal, onEvent } = options;
  const emit = async (event: LifecycleEvent) => {
    if (onEvent) await onEvent(event);
  };

  if (signal?.aborted) {
    throw new Error('CANCELLED: Execution cancelled before start.');
  }

  const scraper = await prisma.scraper.findUnique({
    where: { id: scraperId },
    include: { schemas: { orderBy: { created_at: 'desc' }, take: 1 } },
  });
  if (!scraper) {
    throw new Error('SCRAPER_NOT_FOUND: Scraper does not exist.');
  }

  // Create or reuse ScraperRun record
  let run = options.runId
    ? await prisma.scraperRun.findUnique({ where: { id: options.runId } })
    : null;

  if (!run) {
    run = await prisma.scraperRun.create({
      data: {
        ...(options.runId ? { id: options.runId } : {}),
        scraper_id: scraper.id,
        status: 'RUNNING',
        execution_mode: options.executionMode || 'LIVE',
      },
    });
  } else if (run.status === 'SUCCESS' || run.status === 'HEALED') {
    // Idempotency guard: if run already finalized with accepted results, return them
    const existingResults = await prisma.scraperResult.findFirst({
      where: { run_id: run.id },
    });
    if (existingResults) {
      const parsed = JSON.parse(existingResults.data);
      return {
        run,
        accepted: true,
        data: parsed,
        extractionMethod: run.extraction_method || 'UNKNOWN',
        attemptHistory: run.attempt_history ? JSON.parse(run.attempt_history) : [],
        qualityReport: {
          overallScore: run.data_quality,
          decision: 'ACCEPTED',
          dimensionScores: {
            completeness: run.data_quality,
            schemaValidity: run.data_quality,
            uniqueness: run.data_quality,
            consistency: run.data_quality,
            provenanceQuality: run.data_quality,
          },
          issues: [],
        },
        duplicatePrevented: true,
      };
    }
  }

  const startTime = Date.now();
  await emit({
    type: 'EXECUTION_STARTED',
    stage: 'INIT',
    message: `Starting execution for ${scraper.name || scraper.url}`,
    progress: 10,
    metadata: { runId: run.id, scraperId: scraper.id },
  });

  // Load active plan from config versions or fallback to ScraperSchema
  let activePlan: ExtractionPlan | undefined;
  let activeSchemaObj: any = CURRENT_COLLECTOR_SCHEMA;
  const activeVersion = await getActiveConfigVersion(scraper.id).catch(() => null);
  if (activeVersion) {
    try {
      activePlan = JSON.parse(activeVersion.extraction_config) as ExtractionPlan;
      activeSchemaObj = activePlan;
    } catch {
      activePlan = undefined;
    }
  } else if (scraper.schemas.length > 0) {
    try {
      const parsed = JSON.parse(scraper.schemas[0].expected_schema);
      if (parsed?.fields && Array.isArray(parsed.fields)) {
        activePlan = parsed as ExtractionPlan;
      }
      activeSchemaObj = parsed;
    } catch {
      activeSchemaObj = CURRENT_COLLECTOR_SCHEMA;
    }
  }

  if (options.isDemoFailure && activePlan && activePlan.fields.length > 1) {
    activePlan = {
      ...activePlan,
      fields: activePlan.fields.slice(0, activePlan.fields.length - 1),
    };
  }

  // 1. Route and execute extraction via hybrid ExtractionRouter
  const router = options.router || new ExtractionRouter();
  const mode = (scraper.extraction_mode as ExtractionMode) || 'AUTO';

  await emit({
    type: 'EXTRACTION_METHOD_SELECTED',
    stage: 'EXTRACTING',
    message: `Routing extraction in mode ${mode}`,
    progress: 25,
    metadata: { mode },
  });

  const routed = await router.routeAndExecute(mode, {
    url: scraper.url,
    plan: activePlan,
    collectorId: scraper.collector_id,
    scraperId: scraper.id,
  });

  if (signal?.aborted) {
    await prisma.scraperRun.update({
      where: { id: run.id },
      data: {
        status: 'CANCELLED',
        completed_at: new Date(),
        duration_ms: Date.now() - startTime,
        extraction_method: routed.result.method,
        attempt_history: JSON.stringify(routed.attempts),
      },
    });
    await emit({
      type: 'EXECUTION_CANCELLED',
      stage: 'CANCELLED',
      message: 'Execution cancelled after extraction.',
      progress: 100,
    });
    throw new Error('CANCELLED: Execution cancelled after extraction.');
  }

  let records = routed.result.records || [];
  if (options.isDemoFailure && records.length > 0) {
    records = records.map(({ title, ...rest }) => rest);
  }

  await emit({
    type: 'PAGE_EXTRACTED',
    stage: 'EXTRACTED',
    message: `Extracted ${records.length} record(s) via ${routed.result.method}`,
    progress: 50,
    metadata: { method: routed.result.method, recordCount: records.length, status: routed.result.status },
  });

  // 2. If extraction itself failed with a non-healing error, classify and exit
  if (routed.result.status === 'FAILED' && records.length === 0) {
    const diagnosis = classifyFailure(
      routed.result.errorMessage || routed.result.failureCode || 'Extraction failed',
      { recordCount: 0 }
    );

    const updatedRun = await prisma.scraperRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        record_count: 0,
        data_quality: 0,
        extraction_method: routed.result.method,
        attempt_history: JSON.stringify(routed.attempts),
        validation_errors: `${diagnosis.errorCode}: ${diagnosis.evidence}`,
        completed_at: new Date(),
        duration_ms: Date.now() - startTime,
      },
    });

    await prisma.scraper.update({
      where: { id: scraper.id },
      data: { status: 'FAILED' },
    });

    await emit({
      type: 'EXECUTION_FAILED',
      stage: 'FAILED',
      message: `Extraction failed: ${diagnosis.errorCode}`,
      progress: 100,
      metadata: { errorCode: diagnosis.errorCode, retryEligible: diagnosis.retryEligible },
    });

    return {
      run: updatedRun,
      accepted: false,
      data: [],
      plan: activePlan,
      schema: activeSchemaObj,
      extractionMethod: routed.result.method,
      attemptHistory: routed.attempts,
      qualityReport: evaluateDataQuality([], [], { extractionOccurred: false }),
      diagnosis,
    };
  }

  // 3. Evaluate Data Quality
  await emit({
    type: 'VALIDATION_STARTED',
    stage: 'VALIDATING',
    message: `Validating ${records.length} record(s) through data quality engine`,
    progress: 65,
  });

  const policy = await prisma.dataQualityPolicy.findUnique({
    where: { scraper_id: scraper.id },
  }).catch(() => null);

  let rules: QualityRule[] = [];
  if (policy) {
    try {
      rules = JSON.parse(policy.rules_json);
    } catch {
      rules = [];
    }
  }
  if (rules.length === 0) {
    rules = deriveRulesFromSchema(activePlan || activeSchemaObj);
  }

  const qualityReport = evaluateDataQuality(records, rules, {
    extractionOccurred: true,
    minAcceptScore: policy?.min_accept_score ?? 70,
  });

  // Persist DataQualityReport & DatasetProfile
  await prisma.dataQualityReport.create({
    data: {
      scraper_id: scraper.id,
      run_id: run.id,
      overall_score: qualityReport.overallScore,
      decision: qualityReport.decision,
      dimension_scores: JSON.stringify(qualityReport.dimensionScores),
      issues_json: JSON.stringify(qualityReport.issues),
    },
  });

  const profile = profileDataset(records);
  await prisma.datasetProfile.create({
    data: {
      scraper_id: scraper.id,
      run_id: run.id,
      total_records: profile.totalRecords,
      profile_json: JSON.stringify(profile.fields),
    },
  });

  if (qualityReport.issues.length > 0) {
    await emit({
      type: 'QUALITY_ISSUE_DETECTED',
      stage: 'VALIDATING',
      message: `Detected ${qualityReport.issues.length} quality issue(s) (score: ${qualityReport.overallScore ?? 'N/A'})`,
      progress: 70,
      metadata: { decision: qualityReport.decision, score: qualityReport.overallScore },
    });
  }

  // 4. Reject & quarantine datasets that fail quality gate (NEVER persist as accepted ScraperResult)
  if (qualityReport.decision === 'REJECTED') {
    const failedSummary = qualityReport.issues.map(i => i.message).join(' | ');
    const quarantine = await prisma.quarantinedDataset.create({
      data: {
        scraper_id: scraper.id,
        run_id: run.id,
        rejection_reason: failedSummary || 'Data quality below acceptance threshold.',
        failed_rules_json: JSON.stringify(qualityReport.issues),
        raw_data_json: JSON.stringify(records),
        review_status: 'PENDING',
      },
    });

    await emit({
      type: 'DATASET_QUARANTINED',
      stage: 'QUARANTINED',
      message: `Rejected dataset quarantined (${quarantine.id})`,
      progress: 75,
      metadata: { quarantineId: quarantine.id },
    });

    const diagnosis = classifyFailure(failedSummary || 'DATA_QUALITY_DEGRADATION', {
      recordCount: records.length,
      dataQuality: qualityReport.overallScore ?? 0,
      qualityThreshold: policy?.min_accept_score ?? 70,
    });

    await prisma.scraperRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        record_count: records.length,
        data_quality: qualityReport.overallScore ?? 0,
        extraction_method: routed.result.method,
        attempt_history: JSON.stringify(routed.attempts),
        validation_errors: failedSummary || diagnosis.evidence,
        completed_at: new Date(),
        duration_ms: Date.now() - startTime,
      },
    });

    await prisma.scraper.update({
      where: { id: scraper.id },
      data: {
        status: 'FAILED',
        health_score: qualityReport.overallScore ?? 0,
      },
    });

    // 5. Trigger self-healing orchestrator if eligible and enabled
    let healingResult: OrchestrationResult | undefined;
    if (options.autoHeal !== false && diagnosis.healingEligible) {
      await emit({
        type: 'HEALING_INITIATED',
        stage: 'HEALING',
        message: `Triggering self-healing for ${diagnosis.errorCode}`,
        progress: 82,
        metadata: { errorCode: diagnosis.errorCode },
      });

      healingResult = await orchestrateHealing({
        scraper,
        runId: run.id,
        htmlOverride: options.htmlOverride ?? routed.result.html,
        aiAnalyzer: options.aiAnalyzer,
        signal,
      });

      if (healingResult.healed) {
        await emit({
          type: 'REPAIR_CANDIDATE_VALIDATED',
          stage: 'HEALED',
          message: `Healing succeeded at ${healingResult.stage} (v${healingResult.versionNumber})`,
          progress: 95,
          metadata: { stage: healingResult.stage, aiUsed: healingResult.aiUsed },
        });
      }
    }

    const finalRun = await prisma.scraperRun.findUnique({ where: { id: run.id } });
    await emit({
      type: healingResult?.healed ? 'EXECUTION_COMPLETED' : 'EXECUTION_FAILED',
      stage: healingResult?.healed ? 'HEALED' : 'FAILED',
      message: healingResult?.healed
        ? `Recovered via self-healing (${healingResult.stage})`
        : `Dataset rejected and quarantined`,
      progress: 100,
    });

    return {
      run: finalRun,
      accepted: Boolean(healingResult?.healed),
      data: [], // Rejected raw data is ONLY in QuarantinedDataset, never returned as accepted
      plan: activePlan,
      schema: activeSchemaObj,
      extractionMethod: routed.result.method,
      attemptHistory: routed.attempts,
      qualityReport,
      quarantinedId: quarantine.id,
      healingResult,
      diagnosis,
    };
  }

  // 6. Accepted dataset: idempotent transactional persistence
  const updatedRun = await prisma.$transaction(async (tx) => {
    const existing = await tx.scraperResult.findFirst({
      where: { run_id: run!.id },
    });
    if (!existing && records.length > 0) {
      await tx.scraperResult.create({
        data: {
          run_id: run!.id,
          data: JSON.stringify(records),
        },
      });
    }

    const r = await tx.scraperRun.update({
      where: { id: run!.id },
      data: {
        status: 'SUCCESS',
        record_count: records.length,
        data_quality: qualityReport.overallScore ?? 100,
        extraction_method: routed.result.method,
        attempt_history: JSON.stringify(routed.attempts),
        validation_errors: qualityReport.issues.length > 0
          ? qualityReport.issues.map(i => i.message).join(' | ')
          : null,
        completed_at: new Date(),
        duration_ms: Date.now() - startTime,
      },
    });

    await tx.scraper.update({
      where: { id: scraper.id },
      data: {
        status: qualityReport.decision === 'ACCEPTED_WITH_WARNINGS' ? 'WARNING' : 'HEALTHY',
        health_score: qualityReport.overallScore ?? 100,
      },
    });

    return r;
  });

  if (routed.result.html) {
    await savePageSnapshot({
      scraperId: scraper.id,
      runId: updatedRun.id,
      html: routed.result.html,
      activeVersion: activeVersion?.version_number || 1,
      recordCount: records.length,
      dataQuality: qualityReport.overallScore ?? 100,
      isBaseline: true,
    }).catch(() => {});
  }

  await emit({
    type: 'RESULTS_PERSISTED',
    stage: 'PERSISTED',
    message: `Persisted ${records.length} accepted record(s)`,
    progress: 95,
    metadata: { recordCount: records.length, score: qualityReport.overallScore },
  });

  await emit({
    type: 'EXECUTION_COMPLETED',
    stage: 'COMPLETED',
    message: `Execution completed successfully (score: ${qualityReport.overallScore ?? 100}%)`,
    progress: 100,
  });

  return {
    run: updatedRun,
    accepted: true,
    data: records,
    plan: activePlan,
    schema: activeSchemaObj,
    extractionMethod: routed.result.method,
    attemptHistory: routed.attempts,
    qualityReport,
  };
}
