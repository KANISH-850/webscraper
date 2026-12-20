export interface OutputValidationResult {
  valid: boolean;
  parsed?: any;
  reason?: string;
}

const UNSAFE_PATTERNS = [/<script/i, /javascript:/i, /eval\(/i, /Function\(/i, /ignore previous instructions/i];

export function validateAIStructuredOutput(rawText: string, requiredKeys: string[] = []): OutputValidationResult {
  const cleaned = (rawText || '').replace(/```json/gi, '').replace(/```/gi, '').trim();

  for (const pat of UNSAFE_PATTERNS) {
    if (pat.test(cleaned)) {
      return { valid: false, reason: `Unsafe pattern detected in AI output: ${pat}` };
    }
  }

  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e: any) {
    return { valid: false, reason: `Invalid JSON: ${e.message}` };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, reason: 'AI output must be a JSON object' };
  }

  for (const key of requiredKeys) {
    if (!(key in parsed) || parsed[key] === undefined || parsed[key] === null) {
      return { valid: false, reason: `Missing required key: ${key}` };
    }
  }

  return { valid: true, parsed };
}
