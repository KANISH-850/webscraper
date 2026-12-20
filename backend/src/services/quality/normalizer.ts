export interface NormalizationRule {
  field: string;
  type: 'whitespace' | 'currency' | 'number' | 'lowercase' | 'uppercase';
}

export function normalizeRecords(records: any[], rules: NormalizationRule[]): {
  normalized: any[];
  transformationsApplied: number;
} {
  let transformationsApplied = 0;
  const normalized = records.map(rec => {
    const copy = { ...rec };
    const rawSnapshot: Record<string, any> = {};

    for (const rule of rules) {
      const val = copy[rule.field];
      if (val === undefined || val === null) continue;
      rawSnapshot[rule.field] = val;

      if (rule.type === 'whitespace' && typeof val === 'string') {
        const next = val.trim().replace(/\s+/g, ' ');
        if (next !== val) { copy[rule.field] = next; transformationsApplied++; }
      } else if (rule.type === 'currency' && typeof val === 'string') {
        const cleaned = val.replace(/[^0-9.-]/g, '');
        const num = parseFloat(cleaned);
        if (!isNaN(num)) { copy[rule.field] = num; transformationsApplied++; }
      } else if (rule.type === 'number' && typeof val === 'string') {
        const num = Number(val.trim());
        if (!isNaN(num)) { copy[rule.field] = num; transformationsApplied++; }
      } else if (rule.type === 'lowercase' && typeof val === 'string') {
        copy[rule.field] = val.toLowerCase();
        transformationsApplied++;
      } else if (rule.type === 'uppercase' && typeof val === 'string') {
        copy[rule.field] = val.toUpperCase();
        transformationsApplied++;
      }
    }

    if (Object.keys(rawSnapshot).length > 0) {
      copy._raw = rawSnapshot;
    }
    return copy;
  });

  return { normalized, transformationsApplied };
}
