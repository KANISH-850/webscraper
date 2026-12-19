import { ExtractionPlan } from '../aiPlanner';
import { FailureCode } from '../failureClassifier';

export type ExtractionMethod = 'DIRECT_HTTP' | 'STRUCTURED_DATA' | 'BROWSER' | 'BRIGHT_DATA';
export type ExtractionMode = 'AUTO' | ExtractionMethod;

export interface UnifiedExtractionResult {
  status: 'SUCCESS' | 'FAILED';
  method: ExtractionMethod;
  sourceUrl: string;
  finalUrl: string;
  httpStatus?: number;
  html?: string;
  records: any[];
  durationMs: number;
  failureCode?: FailureCode;
  errorMessage?: string;
  provenance: {
    adapter: ExtractionMethod;
    fetchedAt: string;
    pageCount?: number;
    partial?: boolean;
  };
  resourceUsage?: {
    bytesReceived?: number;
    requestsMade?: number;
  };
  retryEligible: boolean;
}

export interface AdapterExecuteOptions {
  url: string;
  plan?: ExtractionPlan;
  collectorId?: string;
  timeoutMs?: number;
  maxBytes?: number;
  htmlOverride?: string;
}

export interface ExtractionAdapter {
  readonly method: ExtractionMethod;
  isAvailable(): boolean;
  execute(options: AdapterExecuteOptions): Promise<UnifiedExtractionResult>;
}
