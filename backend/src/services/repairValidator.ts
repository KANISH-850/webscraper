import { validateScrapedData, ValidationResult } from './validation';

export interface CandidateValidationResult extends ValidationResult {
  duplicateRatio: number;
  accepted: boolean;
  rejectionReason?: string;
}

export function validateRepairCandidate(
  records: any[],
  expectedSchema: any,
  options?: { baselineRecordCount?: number; qualityThreshold?: number }
): CandidateValidationResult {
  const base = validateScrapedData(records, expectedSchema);
  const threshold = options?.qualityThreshold ?? 70;

  if (!base.isValid || records.length === 0) {
    return {
      ...base,
      duplicateRatio: 0,
      accepted: false,
      rejectionReason: base.errors.join(' | ') || 'No records extracted',
    };
  }

  // Check duplicate ratio
  const seen = new Set<string>();
  let duplicates = 0;
  for (const r of records) {
    const { _provenance, ...rest } = r;
    const sig = JSON.stringify(rest);
    if (seen.has(sig)) duplicates++;
    else seen.add(sig);
  }
  const duplicateRatio = records.length > 0 ? duplicates / records.length : 0;

  if (duplicateRatio >= 0.6 && records.length > 2) {
    return {
      ...base,
      duplicateRatio,
      accepted: false,
      rejectionReason: `Excessive duplicate records (${Math.round(duplicateRatio * 100)}%)`,
    };
  }

  if (base.dataQuality < threshold) {
    return {
      ...base,
      duplicateRatio,
      accepted: false,
      rejectionReason: `Data quality ${base.dataQuality}% below threshold ${threshold}%`,
    };
  }

  return {
    ...base,
    duplicateRatio,
    accepted: true,
  };
}
