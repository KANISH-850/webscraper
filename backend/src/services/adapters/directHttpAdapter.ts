import axios from 'axios';
import { ExtractionAdapter, AdapterExecuteOptions, UnifiedExtractionResult } from './types';
import { executeExtractionPlan } from '../cheerioExtractor';
import { classifyFailure } from '../failureClassifier';

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5MB

export function isSafePublicUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const h = parsed.hostname.toLowerCase();
    if (['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', '169.254.169.254'].includes(h)) return false;
    if (h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return false;
    const m = h.match(/^172\.(\d+)\./);
    if (m && parseInt(m[1], 10) >= 16 && parseInt(m[1], 10) <= 31) return false;
    return true;
  } catch {
    return false;
  }
}

export class DirectHttpAdapter implements ExtractionAdapter {
  readonly method = 'DIRECT_HTTP' as const;

  isAvailable(): boolean {
    return true;
  }

  async execute(options: AdapterExecuteOptions): Promise<UnifiedExtractionResult> {
    const start = Date.now();
    const timeoutMs = options.timeoutMs ?? 15000;
    const maxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES;

    if (!isSafePublicUrl(options.url)) {
      return {
        status: 'FAILED',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        records: [],
        durationMs: Date.now() - start,
        failureCode: 'PROVIDER_CONFIGURATION_ERROR',
        errorMessage: 'Unsafe or invalid destination URL rejected.',
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    }

    let html = options.htmlOverride || '';
    let httpStatus = 200;
    let finalUrl = options.url;

    if (!options.htmlOverride) {
      try {
        const res = await axios.get(options.url, {
          timeout: timeoutMs,
          maxRedirects: 3,
          maxContentLength: maxBytes,
          responseType: 'text',
          headers: {
            'User-Agent': 'HealScrape/3.0 (+https://github.com/KANISH-850/webscraper)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        });
        httpStatus = res.status;
        finalUrl = res.request?.res?.responseUrl || options.url;
        const contentType = String(res.headers['content-type'] || '');
        if (!/html|xml|text/i.test(contentType)) {
          return {
            status: 'FAILED',
            method: this.method,
            sourceUrl: options.url,
            finalUrl,
            httpStatus,
            records: [],
            durationMs: Date.now() - start,
            failureCode: 'SCHEMA_DRIFT',
            errorMessage: `Unsupported content-type: ${contentType}`,
            provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
            retryEligible: false,
          };
        }
        html = typeof res.data === 'string' ? res.data : String(res.data || '');
      } catch (err: any) {
        const diag = classifyFailure(err);
        return {
          status: 'FAILED',
          method: this.method,
          sourceUrl: options.url,
          finalUrl,
          httpStatus: err?.response?.status,
          records: [],
          durationMs: Date.now() - start,
          failureCode: diag.errorCode,
          errorMessage: diag.evidence,
          provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
          retryEligible: diag.retryEligible,
        };
      }
    }

    const records = options.plan
      ? executeExtractionPlan(html, options.plan, finalUrl, this.method)
      : [];

    return {
      status: 'SUCCESS',
      method: this.method,
      sourceUrl: options.url,
      finalUrl,
      httpStatus,
      html,
      records,
      durationMs: Date.now() - start,
      provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
      resourceUsage: { bytesReceived: Buffer.byteLength(html, 'utf8'), requestsMade: options.htmlOverride ? 0 : 1 },
      retryEligible: false,
    };
  }
}
