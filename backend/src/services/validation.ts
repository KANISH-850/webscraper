export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  dataQuality: number;
}

export const validateScrapedData = (data: any[], expectedSchema: Record<string, string>): ValidationResult => {
  const errors: string[] = [];
  
  if (!expectedSchema || Object.keys(expectedSchema).length === 0) {
      return { isValid: true, errors: [], dataQuality: 100 }; // first run
  }

  const expectedKeys = Object.keys(expectedSchema).filter(k => k !== '_provenance');

  if (!data || data.length === 0) {
    return {
      isValid: false,
      errors: ['SCHEMA_VALIDATION_FAILED: No data was returned from the extraction.'],
      dataQuality: 0
    };
  }

  let totalFieldsExpected = data.length * expectedKeys.length;
  let missingOrNullCount = 0;
  
  const missingFieldMap: Record<string, boolean> = {};
  for (const key of expectedKeys) {
      missingFieldMap[key] = true;
  }

  data.forEach((item, index) => {
    expectedKeys.forEach(key => {
      if (item[key] !== undefined && item[key] !== null && item[key] !== '') {
          missingFieldMap[key] = false;
      } else {
          missingOrNullCount++;
      }
    });
  });

  const systematicallyMissing = Object.keys(missingFieldMap).filter(k => missingFieldMap[k]);
  
  if (systematicallyMissing.length > 0) {
      errors.push(`SCHEMA_VALIDATION_FAILED: The following expected fields are completely missing or null across all records: ${systematicallyMissing.join(', ')}`);
  }

  const nullRate = totalFieldsExpected > 0 ? (missingOrNullCount / totalFieldsExpected) : 1;
  const dataQuality = Math.max(0, Math.round((1 - nullRate) * 100));

  if (dataQuality < 50) {
      errors.push(`SCHEMA_VALIDATION_FAILED: Data quality is too low (${dataQuality}%).`);
  }

  return {
    isValid: errors.length === 0,
    errors,
    dataQuality
  };
};
