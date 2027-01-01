import { load } from 'cheerio';
import { ExtractionAdapter, AdapterExecuteOptions } from './adapters/types';

export interface PaginationConfig {
  type: 'next_link' | 'query_param';
  nextSelector?: string;
  paramName?: string;
  maxPages?: number;
  maxDurationMs?: number;
}

export interface PaginatedResult {
  records: any[];
  pagesVisited: number;
  partial: boolean;
  stopReason: string;
}

export async function executePaginatedExtraction(
  adapter: ExtractionAdapter,
  options: AdapterExecuteOptions,
  pagination: PaginationConfig
): Promise<PaginatedResult> {
  const maxPages = Math.min(pagination.maxPages ?? 5, 20);
  const maxDurationMs = pagination.maxDurationMs ?? 30000;
  const startTime = Date.now();
  const baseHost = new URL(options.url).hostname;

  const visitedUrls = new Set<string>();
  const seenRecords = new Set<string>();
  const allRecords: any[] = [];

  let currentUrl: string | null = options.url;
  let pagesVisited = 0;
  let partial = false;
  let stopReason = 'COMPLETED';

  while (currentUrl && pagesVisited < maxPages) {
    if (Date.now() - startTime > maxDurationMs) {
      partial = true;
      stopReason = 'MAX_DURATION_EXCEEDED';
      break;
    }

    if (visitedUrls.has(currentUrl)) {
      stopReason = 'DUPLICATE_URL_DETECTED';
      break;
    }

    try {
      if (new URL(currentUrl).hostname !== baseHost) {
        stopReason = 'OUT_OF_DOMAIN_BLOCKED';
        break;
      }
    } catch {
      break;
    }

    visitedUrls.add(currentUrl);
    pagesVisited++;

    const res = await adapter.execute({ ...options, url: currentUrl });
    if (res.status === 'FAILED') {
      if (pagesVisited > 1) partial = true;
      stopReason = res.failureCode || 'PAGE_FETCH_FAILED';
      break;
    }

    for (const rec of res.records) {
      const { _provenance, ...rest } = rec;
      const sig = JSON.stringify(rest);
      if (!seenRecords.has(sig)) {
        seenRecords.add(sig);
        allRecords.push(rec);
      }
    }

    // Determine next page URL
    if (pagination.type === 'next_link' && pagination.nextSelector && res.html) {
      const $ = load(res.html);
      const href = $(pagination.nextSelector).first().attr('href');
      currentUrl = href ? new URL(href, currentUrl).toString() : null;
    } else if (pagination.type === 'query_param' && pagination.paramName) {
      const nextUrl = new URL(currentUrl);
      const currentPage = parseInt(nextUrl.searchParams.get(pagination.paramName) || '1', 10);
      nextUrl.searchParams.set(pagination.paramName, String(currentPage + 1));
      currentUrl = nextUrl.toString();
    } else {
      currentUrl = null;
    }
  }

  return { records: allRecords, pagesVisited, partial, stopReason };
}
