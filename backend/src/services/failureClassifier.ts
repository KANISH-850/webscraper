export type FailureCode =
  | 'PROVIDER_CONFIGURATION_ERROR'
  | 'AUTHENTICATION_ERROR'
  | 'COLLECTOR_NOT_FOUND'
  | 'RATE_LIMIT_ERROR'
  | 'NETWORK_TIMEOUT'
  | 'WEBSITE_UNAVAILABLE'
  | 'SELECTOR_DRIFT'
  | 'SCHEMA_DRIFT'
  | 'EMPTY_EXTRACTION'
  | 'DATA_QUALITY_DEGRADATION'
  | 'RECORD_COUNT_ANOMALY';

export type FailureSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface StructuredDiagnosis {
  errorCode: FailureCode;
  severity: FailureSeverity;
  evidence: string;
  retryEligible: boolean;
  healingEligible: boolean;
  recommendedAction: string;
}

export function classifyFailure(
  errorOrMessage: any,
  context?: {
    recordCount?: number;
    baselineRecordCount?: number;
    dataQuality?: number;
    qualityThreshold?: number;
    containerFound?: boolean;
  }
): StructuredDiagnosis {
  const msg = typeof errorOrMessage === 'string'
    ? errorOrMessage
    : (errorOrMessage?.message || JSON.stringify(errorOrMessage || 'Unknown error'));
  const status = errorOrMessage?.response?.status;

  if (status === 401 || status === 403 || /AUTHENTICATION_ERROR|unauthorized|invalid.*key|forbidden/i.test(msg)) {
    return {
      errorCode: 'AUTHENTICATION_ERROR',
      severity: 'CRITICAL',
      evidence: msg,
      retryEligible: false,
      healingEligible: false,
      recommendedAction: 'Verify BRIGHT_DATA_API_KEY and AI_API_KEY in backend/.env.',
    };
  }

  if (status === 404 || /COLLECTOR_NOT_FOUND|collector not found/i.test(msg)) {
    return {
      errorCode: 'COLLECTOR_NOT_FOUND',
      severity: 'CRITICAL',
      evidence: msg,
      retryEligible: false,
      healingEligible: false,
      recommendedAction: 'Update BRIGHT_DATA_COLLECTOR_ID or switch to Web Unlocker / direct fallback.',
    };
  }

  if (/PROVIDER_CONFIGURATION_ERROR|MISSING_PROVIDER_CREDENTIALS/i.test(msg)) {
    return {
      errorCode: 'PROVIDER_CONFIGURATION_ERROR',
      severity: 'CRITICAL',
      evidence: msg,
      retryEligible: false,
      healingEligible: false,
      recommendedAction: 'Configure required provider credentials in backend/.env.',
    };
  }

  if (status === 429 || /RATE_LIMIT_ERROR|rate limit|too many requests/i.test(msg)) {
    return {
      errorCode: 'RATE_LIMIT_ERROR',
      severity: 'HIGH',
      evidence: msg,
      retryEligible: true,
      healingEligible: false,
      recommendedAction: 'Retry with exponential backoff.',
    };
  }

  if (/ETIMEDOUT|ECONNRESET|ECONNABORTED|NETWORK_TIMEOUT|NETWORK_ERROR|timeout/i.test(msg)) {
    return {
      errorCode: 'NETWORK_TIMEOUT',
      severity: 'HIGH',
      evidence: msg,
      retryEligible: true,
      healingEligible: false,
      recommendedAction: 'Retry request with exponential backoff.',
    };
  }

  if (status >= 500 || /ENOTFOUND|WEBSITE_UNAVAILABLE|502|503|504/i.test(msg)) {
    return {
      errorCode: 'WEBSITE_UNAVAILABLE',
      severity: 'HIGH',
      evidence: msg,
      retryEligible: true,
      healingEligible: false,
      recommendedAction: 'Target website is temporarily unavailable; retry later.',
    };
  }

  if (context?.containerFound === false || /SELECTOR_DRIFT|No elements found/i.test(msg)) {
    return {
      errorCode: 'SELECTOR_DRIFT',
      severity: 'HIGH',
      evidence: msg,
      retryEligible: false,
      healingEligible: true,
      recommendedAction: 'Run multi-stage DOM/AI selector recovery.',
    };
  }

  if (context?.recordCount === 0 || /EMPTY_EXTRACTION|No data was returned/i.test(msg)) {
    return {
      errorCode: 'EMPTY_EXTRACTION',
      severity: 'HIGH',
      evidence: msg,
      retryEligible: false,
      healingEligible: true,
      recommendedAction: 'Run multi-stage DOM/AI selector recovery.',
    };
  }

  if (
    context?.dataQuality !== undefined &&
    context.dataQuality < (context.qualityThreshold ?? 70)
  ) {
    return {
      errorCode: 'DATA_QUALITY_DEGRADATION',
      severity: 'MEDIUM',
      evidence: `Data quality ${context.dataQuality}% below threshold ${context.qualityThreshold ?? 70}%. ${msg}`,
      retryEligible: false,
      healingEligible: true,
      recommendedAction: 'Inspect missing fields and run selector/schema recovery.',
    };
  }

  if (
    context?.baselineRecordCount &&
    context.baselineRecordCount > 0 &&
    context.recordCount !== undefined &&
    context.recordCount < context.baselineRecordCount * 0.3
  ) {
    return {
      errorCode: 'RECORD_COUNT_ANOMALY',
      severity: 'MEDIUM',
      evidence: `Extracted ${context.recordCount} records vs baseline ${context.baselineRecordCount}.`,
      retryEligible: false,
      healingEligible: true,
      recommendedAction: 'Verify container selector against current DOM.',
    };
  }

  return {
    errorCode: 'SCHEMA_DRIFT',
    severity: 'MEDIUM',
    evidence: msg,
    retryEligible: false,
    healingEligible: true,
    recommendedAction: 'Run multi-stage schema/selector recovery.',
  };
}
