import { isTypeCompatible } from '../validation';

export type RuleSeverity = 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';
export type AcceptanceDecision = 'ACCEPTED' | 'ACCEPTED_WITH_WARNINGS' | 'REJECTED';

export interface QualityRule {
  id: string;
  field: string;
  type: 'required' | 'datatype' | 'range' | 'length' | 'regex' | 'allowedValues' | 'unique';
  severity: RuleSeverity;
  params?: {
    dataType?: string;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    allowedValues?: any[];
  };
}

export interface DataQualityIssue {
  ruleId: string;
  field: string;
  severity: RuleSeverity;
  message: string;
  affectedRecords: number[];
}

export interface QualityEvaluationResult {
  overallScore: number | null;
  decision: AcceptanceDecision;
  dimensionScores: {
    completeness: number | null;
    schemaValidity: number | null;
    uniqueness: number | null;
    consistency: number | null;
    provenanceQuality: number | null;
  };
  issues: DataQualityIssue[];
}

export function evaluateDataQuality(
  records: any[],
  rules: QualityRule[],
  options?: { extractionOccurred?: boolean; minAcceptScore?: number }
): QualityEvaluationResult {
  if (options?.extractionOccurred === false || records.length === 0) {
    return {
      overallScore: null,
      decision: 'REJECTED',
      dimensionScores: {
        completeness: null,
        schemaValidity: null,
        uniqueness: null,
        consistency: null,
        provenanceQuality: null,
      },
      issues: [
        {
          ruleId: 'EMPTY_DATASET',
          field: '*',
          severity: 'CRITICAL',
          message: 'No records were extracted.',
          affectedRecords: [],
        },
      ],
    };
  }

  const issues: DataQualityIssue[] = [];
  let hasCritical = false;
  let hasWarningOrError = false;

  for (const rule of rules) {
    const affected: number[] = [];

    if (rule.type === 'unique') {
      const seen = new Set<string>();
      records.forEach((r, idx) => {
        const val = String(r[rule.field] ?? '');
        if (seen.has(val)) affected.push(idx);
        else seen.add(val);
      });
    } else {
      records.forEach((r, idx) => {
        const val = r[rule.field];
        let failed = false;

        if (rule.type === 'required') {
          failed = val === undefined || val === null || val === '';
        } else if (rule.type === 'datatype' && rule.params?.dataType) {
          failed = !isTypeCompatible(val, rule.params.dataType);
        } else if (rule.type === 'range') {
          const num = Number(val);
          if (isNaN(num)) failed = true;
          else {
            if (rule.params?.min !== undefined && num < rule.params.min) failed = true;
            if (rule.params?.max !== undefined && num > rule.params.max) failed = true;
          }
        } else if (rule.type === 'length') {
          const len = String(val ?? '').length;
          if (rule.params?.minLength !== undefined && len < rule.params.minLength) failed = true;
          if (rule.params?.maxLength !== undefined && len > rule.params.maxLength) failed = true;
        } else if (rule.type === 'regex' && rule.params?.pattern) {
          const re = new RegExp(rule.params.pattern);
          failed = !re.test(String(val ?? ''));
        } else if (rule.type === 'allowedValues' && rule.params?.allowedValues) {
          failed = !rule.params.allowedValues.includes(val);
        }

        if (failed) affected.push(idx);
      });
    }

    if (affected.length > 0) {
      if (rule.severity === 'CRITICAL') hasCritical = true;
      if (rule.severity === 'WARNING' || rule.severity === 'ERROR') hasWarningOrError = true;
      issues.push({
        ruleId: rule.id,
        field: rule.field,
        severity: rule.severity,
        message: `Rule ${rule.id} (${rule.type}) failed on ${affected.length} record(s).`,
        affectedRecords: affected,
      });
    }
  }

  // Compute dimension scores
  const totalChecks = Math.max(1, records.length * Math.max(1, rules.length));
  const failedChecks = issues.reduce((acc, i) => acc + i.affectedRecords.length, 0);
  const schemaValidity = Math.max(0, Math.round(((totalChecks - failedChecks) / totalChecks) * 100));

  const keys = Object.keys(records[0] || {}).filter(k => k !== '_provenance');
  let missing = 0;
  for (const r of records) {
    for (const k of keys) {
      if (r[k] === undefined || r[k] === null || r[k] === '') missing++;
    }
  }
  const completeness = keys.length > 0 ? Math.round(((records.length * keys.length - missing) / (records.length * keys.length)) * 100) : 100;

  const seenRecs = new Set<string>();
  let dupes = 0;
  for (const r of records) {
    const { _provenance, ...rest } = r;
    const sig = JSON.stringify(rest);
    if (seenRecs.has(sig)) dupes++;
    else seenRecs.add(sig);
  }
  const uniqueness = Math.round(((records.length - dupes) / records.length) * 100);
  const provenanceCount = records.filter(r => Boolean(r._provenance)).length;
  const provenanceQuality = Math.round((provenanceCount / records.length) * 100);
  const consistency = schemaValidity;

  const overallScore = Math.round(
    completeness * 0.25 +
    schemaValidity * 0.25 +
    uniqueness * 0.20 +
    consistency * 0.15 +
    provenanceQuality * 0.15
  );

  const minAccept = options?.minAcceptScore ?? 70;
  let decision: AcceptanceDecision = 'ACCEPTED';
  if (hasCritical || overallScore < minAccept) {
    decision = 'REJECTED';
  } else if (hasWarningOrError || overallScore < 95) {
    decision = 'ACCEPTED_WITH_WARNINGS';
  }

  return {
    overallScore,
    decision,
    dimensionScores: {
      completeness,
      schemaValidity,
      uniqueness,
      consistency,
      provenanceQuality,
    },
    issues,
  };
}
