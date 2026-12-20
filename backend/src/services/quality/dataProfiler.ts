export interface FieldProfile {
  missingCount: number;
  uniqueCount: number;
  min?: number;
  max?: number;
  mean?: number;
  median?: number;
  typeDistribution: Record<string, number>;
}

export interface DatasetProfileResult {
  totalRecords: number;
  fields: Record<string, FieldProfile>;
}

export function profileDataset(records: any[]): DatasetProfileResult {
  if (!records || records.length === 0) {
    return { totalRecords: 0, fields: {} };
  }

  const keys = Array.from(
    new Set(records.flatMap(r => Object.keys(r || {}).filter(k => k !== '_provenance')))
  );

  const fields: Record<string, FieldProfile> = {};

  for (const key of keys) {
    let missingCount = 0;
    const uniqueSet = new Set<string>();
    const nums: number[] = [];
    const typeDist: Record<string, number> = {};

    for (const r of records) {
      const val = r?.[key];
      if (val === undefined || val === null || val === '') {
        missingCount++;
        typeDist['missing'] = (typeDist['missing'] || 0) + 1;
        continue;
      }
      uniqueSet.add(String(val));
      const t = Array.isArray(val) ? 'array' : typeof val;
      typeDist[t] = (typeDist[t] || 0) + 1;

      if (typeof val === 'number' && !isNaN(val)) {
        nums.push(val);
      }
    }

    const profile: FieldProfile = {
      missingCount,
      uniqueCount: uniqueSet.size,
      typeDistribution: typeDist,
    };

    if (nums.length > 0) {
      nums.sort((a, b) => a - b);
      profile.min = nums[0];
      profile.max = nums[nums.length - 1];
      profile.mean = Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100;
      const mid = Math.floor(nums.length / 2);
      profile.median = nums.length % 2 !== 0 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
    }

    fields[key] = profile;
  }

  return { totalRecords: records.length, fields };
}
