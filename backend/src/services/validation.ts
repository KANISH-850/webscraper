export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  dataQuality: number;
  detectedTypes?: Record<string, string>;
}

/**
 * Normalizes and cleans schema definition, stripping obsolete fields (e.g. 'links')
 * and ensuring type definitions are standardized.
 */
export function sanitizeExpectedSchema(schema: any): Record<string, string> {
  if (!schema) return { url: 'URL', title: 'string', id: 'string' };

  let rawMap: Record<string, string> = {};

  if (typeof schema === 'string') {
    try {
      schema = JSON.parse(schema);
    } catch {
      return { url: 'URL', title: 'string', id: 'string' };
    }
  }

  if (schema.fields && Array.isArray(schema.fields)) {
    // ExtractionPlan format
    for (const f of schema.fields) {
      if (f.name && f.name.toLowerCase() !== 'links') {
        const type = f.name.toLowerCase() === 'url' ? 'URL' : (f.type || 'string');
        rawMap[f.name] = type;
      }
    }
  } else if (typeof schema === 'object') {
    for (const key of Object.keys(schema)) {
      if (key === '_provenance' || key.toLowerCase() === 'links') continue;
      const val = schema[key];
      const type = key.toLowerCase() === 'url' ? 'URL' : (typeof val === 'string' ? val : 'string');
      rawMap[key] = type;
    }
  }

  // Ensure default core fields if empty
  if (Object.keys(rawMap).length === 0) {
    rawMap = { url: 'URL', title: 'string', id: 'string' };
  }

  return rawMap;
}

/**
 * Checks whether a given value matches the expected type in a type-aware manner.
 */
export function isTypeCompatible(value: any, expectedType: string): boolean {
  if (value === null || value === undefined || value === '') return false;
  const t = expectedType.toUpperCase();

  if (t === 'URL') {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('//') || trimmed.startsWith('/')) {
      return true;
    }
    try {
      new URL(trimmed);
      return true;
    } catch {
      return false;
    }
  }

  if (t === 'STRING' || t === 'TEXT') {
    return typeof value === 'string' && value.trim().length > 0;
  }

  if (t === 'NUMBER' || t === 'INTEGER' || t === 'FLOAT') {
    return typeof value === 'number' || (!isNaN(Number(value)) && typeof value !== 'boolean');
  }

  if (t === 'BOOLEAN') {
    return typeof value === 'boolean' || value === 'true' || value === 'false';
  }

  if (t === 'ARRAY') {
    return Array.isArray(value);
  }

  if (t === 'OBJECT') {
    return typeof value === 'object' && !Array.isArray(value);
  }

  // Default fallback for any non-empty value
  return true;
}

export const validateScrapedData = (data: any[], expectedSchemaInput: any): ValidationResult => {
  const errors: string[] = [];
  
  if (!data || data.length === 0) {
    return {
      isValid: false,
      errors: ['SCHEMA_VALIDATION_FAILED: No data was returned from the extraction.'],
      dataQuality: 0
    };
  }

  const expectedSchema = sanitizeExpectedSchema(expectedSchemaInput);
  const expectedKeys = Object.keys(expectedSchema).filter(k => k !== '_provenance' && k.toLowerCase() !== 'links');

  if (expectedKeys.length === 0) {
    return { isValid: true, errors: [], dataQuality: 100 };
  }

  let totalFieldsExpected = data.length * expectedKeys.length;
  let missingOrInvalidCount = 0;
  
  const missingFieldMap: Record<string, boolean> = {};
  const typeMismatchMap: Record<string, string> = {};

  for (const key of expectedKeys) {
    missingFieldMap[key] = true;
  }

  data.forEach((item, index) => {
    expectedKeys.forEach(key => {
      const val = item[key];
      const expectedType = expectedSchema[key] || 'string';

      if (val !== undefined && val !== null && val !== '') {
        missingFieldMap[key] = false;
        
        // Type-aware validation check
        if (!isTypeCompatible(val, expectedType)) {
          missingOrInvalidCount++;
          typeMismatchMap[key] = `Expected type '${expectedType}' for field '${key}', but received incompatible value: "${String(val).substring(0, 30)}"`;
        }
      } else {
        missingOrInvalidCount++;
      }
    });
  });

  const systematicallyMissing = Object.keys(missingFieldMap).filter(k => missingFieldMap[k]);
  if (systematicallyMissing.length > 0) {
    errors.push(`SCHEMA_VALIDATION_FAILED: Expected fields missing across records: ${systematicallyMissing.join(', ')}`);
  }

  for (const [key, msg] of Object.entries(typeMismatchMap)) {
    errors.push(`TYPE_VALIDATION_FAILED: ${msg}`);
  }

  const nullOrInvalidRate = totalFieldsExpected > 0 ? (missingOrInvalidCount / totalFieldsExpected) : 1;
  const dataQuality = Math.max(0, Math.round((1 - nullOrInvalidRate) * 100));

  if (dataQuality < 50 && errors.length === 0) {
    errors.push(`SCHEMA_VALIDATION_FAILED: Data quality is too low (${dataQuality}%).`);
  }

  return {
    isValid: errors.length === 0,
    errors,
    dataQuality
  };
};
