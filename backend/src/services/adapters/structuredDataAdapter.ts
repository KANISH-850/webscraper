import { load } from 'cheerio';
import { ExtractionAdapter, AdapterExecuteOptions, UnifiedExtractionResult } from './types';
import { DirectHttpAdapter } from './directHttpAdapter';

export function extractStructuredDataFromHtml(html: string, sourceUrl: string): any[] {
  const $ = load(html || '');
  const records: any[] = [];

  // 1. JSON-LD
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = $(el).html();
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : (parsed['@graph'] && Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed]);
      for (const item of items) {
        if (item && typeof item === 'object') {
          records.push({
            ...item,
            _provenance: {
              source_url: sourceUrl,
              extraction_method: 'STRUCTURED_DATA',
              parser: 'JSON-LD',
              fetched_at: new Date().toISOString(),
            },
          });
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  // 2. Open Graph fallback if no JSON-LD records found
  if (records.length === 0) {
    const og: Record<string, string> = {};
    $('meta[property^="og:"]').each((_, el) => {
      const prop = $(el).attr('property')?.replace(/^og:/, '');
      const content = $(el).attr('content');
      if (prop && content) og[prop] = content;
    });
    if (Object.keys(og).length > 0) {
      records.push({
        ...og,
        _provenance: {
          source_url: sourceUrl,
          extraction_method: 'STRUCTURED_DATA',
          parser: 'OpenGraph',
          fetched_at: new Date().toISOString(),
        },
      });
    }
  }

  return records;
}

export class StructuredDataAdapter implements ExtractionAdapter {
  readonly method = 'STRUCTURED_DATA' as const;
  private httpAdapter = new DirectHttpAdapter();

  isAvailable(): boolean {
    return true;
  }

  async execute(options: AdapterExecuteOptions): Promise<UnifiedExtractionResult> {
    const start = Date.now();
    const httpRes = await this.httpAdapter.execute({ ...options, plan: undefined });
    if (httpRes.status === 'FAILED' || !httpRes.html) {
      return {
        ...httpRes,
        method: this.method,
        durationMs: Date.now() - start,
      };
    }

    const records = extractStructuredDataFromHtml(httpRes.html, httpRes.finalUrl);
    return {
      status: records.length > 0 ? 'SUCCESS' : 'FAILED',
      method: this.method,
      sourceUrl: options.url,
      finalUrl: httpRes.finalUrl,
      httpStatus: httpRes.httpStatus,
      html: httpRes.html,
      records,
      durationMs: Date.now() - start,
      failureCode: records.length === 0 ? 'EMPTY_EXTRACTION' : undefined,
      errorMessage: records.length === 0 ? 'No JSON-LD or Open Graph structured data found.' : undefined,
      provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
      resourceUsage: httpRes.resourceUsage,
      retryEligible: false,
    };
  }
}
