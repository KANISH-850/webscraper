import { ExtractionAdapter, AdapterExecuteOptions, UnifiedExtractionResult } from './types';
import { fetchWithBrightData } from '../brightData';
import { executeExtractionPlan } from '../cheerioExtractor';
import { classifyFailure } from '../failureClassifier';

export class BrightDataAdapter implements ExtractionAdapter {
  readonly method = 'BRIGHT_DATA' as const;

  isAvailable(): boolean {
    const key = process.env.BRIGHT_DATA_API_KEY?.trim();
    const collector = process.env.BRIGHT_DATA_COLLECTOR_ID?.trim();
    return Boolean(key && collector);
  }

  async execute(options: AdapterExecuteOptions): Promise<UnifiedExtractionResult> {
    const start = Date.now();
    try {
      const res = await fetchWithBrightData(options.url, options.collectorId);
      let records = res.records || [];
      if (records.length === 0 && res.html && options.plan) {
        records = executeExtractionPlan(res.html, options.plan, options.url, this.method);
      }
      return {
        status: 'SUCCESS',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        httpStatus: 200,
        html: res.html,
        records,
        durationMs: Date.now() - start,
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    } catch (err: any) {
      const diag = classifyFailure(err);
      return {
        status: 'FAILED',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        records: [],
        durationMs: Date.now() - start,
        failureCode: diag.errorCode,
        errorMessage: diag.evidence,
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: diag.retryEligible,
      };
    }
  }
}
