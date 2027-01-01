import test from 'node:test';
import assert from 'node:assert/strict';
import { DirectHttpAdapter } from '../services/adapters/directHttpAdapter';
import { StructuredDataAdapter } from '../services/adapters/structuredDataAdapter';
import { PlaywrightAdapter } from '../services/adapters/playwrightAdapter';
import { analyzeWebsiteCapabilities } from '../services/capabilityAnalyzer';
import { ExtractionRouter } from '../services/extractionRouter';
import { executePaginatedExtraction } from '../services/paginationEngine';
import { ExtractionAdapter, AdapterExecuteOptions, UnifiedExtractionResult } from '../services/adapters/types';

const STATIC_HTML = `
<html><body>
  <div class="item"><h2 class="title">Item A — Detailed Product Description</h2><a class="url" href="https://example.com/a">Link A</a></div>
  <div class="item"><h2 class="title">Item B — Another Product Description</h2><a class="url" href="https://example.com/b">Link B</a></div>
</body></html>
`;

const JSONLD_HTML = `
<html><head>
  <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"Product","name":"Widget X","url":"https://example.com/widget-x"}
  </script>
</head><body><p>Product page</p></body></html>
`;

const SPA_HTML = `<html><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;

test('DirectHttpAdapter: extracts static HTML fixture and rejects unsafe URLs', async () => {
  const adapter = new DirectHttpAdapter();
  const plan = {
    record_type: 'item',
    container_selector: '.item',
    fields: [
      { name: 'title', description: 'Title', selector: '.title', type: 'string' },
      { name: 'url', description: 'URL', selector: '.url', type: 'URL' },
    ],
  };

  const ok = await adapter.execute({ url: 'https://example.com', plan, htmlOverride: STATIC_HTML });
  assert.equal(ok.status, 'SUCCESS');
  assert.equal(ok.records.length, 2);
  assert.equal(ok.records[0].title, 'Item A — Detailed Product Description');

  const blocked = await adapter.execute({ url: 'http://127.0.0.1:8080/admin', plan });
  assert.equal(blocked.status, 'FAILED');
  assert.equal(blocked.failureCode, 'PROVIDER_CONFIGURATION_ERROR');
});

test('StructuredDataAdapter: extracts JSON-LD with provenance', async () => {
  const adapter = new StructuredDataAdapter();
  const res = await adapter.execute({ url: 'https://example.com/product', htmlOverride: JSONLD_HTML });
  assert.equal(res.status, 'SUCCESS');
  assert.equal(res.records.length, 1);
  assert.equal(res.records[0].name, 'Widget X');
  assert.equal(res.records[0]._provenance.parser, 'JSON-LD');
});

test('PlaywrightAdapter: extracts fixture and rejects unsafe URLs', async () => {
  const adapter = new PlaywrightAdapter();
  const res = await adapter.execute({
    url: 'https://example.com',
    htmlOverride: STATIC_HTML,
    plan: {
      record_type: 'item',
      container_selector: '.item',
      fields: [{ name: 'title', description: 'Title', selector: '.title', type: 'string' }],
    },
  });
  assert.equal(res.status, 'SUCCESS');
  assert.equal(res.records.length, 2);

  const blocked = await adapter.execute({ url: 'http://169.254.169.254/latest/meta-data/' });
  assert.equal(blocked.status, 'FAILED');
});

test('CapabilityAnalyzer: detects static HTML, JSON-LD, and SPA JS-rendering', () => {
  const staticCap = analyzeWebsiteCapabilities(STATIC_HTML, '.item');
  assert.equal(staticCap.staticHtmlAvailable, true);
  assert.equal(staticCap.hasExpectedContainer, true);
  assert.equal(staticCap.recommendedMethod, 'DIRECT_HTTP');

  const jsonldCap = analyzeWebsiteCapabilities(JSONLD_HTML, '.missing');
  assert.equal(jsonldCap.hasJsonLd, true);
  assert.equal(jsonldCap.recommendedMethod, 'STRUCTURED_DATA');

  const spaCap = analyzeWebsiteCapabilities(SPA_HTML);
  assert.equal(spaCap.requiresJsRendering, true);
  assert.equal(spaCap.recommendedMethod, 'BROWSER');
});

test('ExtractionRouter: selects least expensive method and stops on AUTHENTICATION_ERROR', async () => {
  const mockAuthFail: ExtractionAdapter = {
    method: 'DIRECT_HTTP',
    isAvailable: () => true,
    execute: async (opts): Promise<UnifiedExtractionResult> => ({
      status: 'FAILED',
      method: 'DIRECT_HTTP',
      sourceUrl: opts.url,
      finalUrl: opts.url,
      records: [],
      durationMs: 5,
      failureCode: 'AUTHENTICATION_ERROR',
      errorMessage: '401 Unauthorized',
      provenance: { adapter: 'DIRECT_HTTP', fetchedAt: new Date().toISOString() },
      retryEligible: false,
    }),
  };

  const router = new ExtractionRouter({ DIRECT_HTTP: mockAuthFail });
  const routed = await router.routeAndExecute('AUTO', { url: 'https://example.com' });
  assert.equal(routed.result.status, 'FAILED');
  assert.equal(routed.result.failureCode, 'AUTHENTICATION_ERROR');
  assert.equal(routed.attempts.length, 1); // Did not bypass auth with another adapter
});

test('PaginationEngine: follows next_link, enforces maxPages, and deduplicates records', async () => {
  const pages: Record<string, { html: string; records: any[] }> = {
    'https://example.com/p1': {
      html: '<a class="next" href="/p2">Next</a>',
      records: [{ title: 'A' }, { title: 'B' }],
    },
    'https://example.com/p2': {
      html: '<a class="next" href="/p3">Next</a>',
      records: [{ title: 'B' }, { title: 'C' }], // 'B' is duplicate
    },
    'https://example.com/p3': {
      html: '',
      records: [{ title: 'D' }],
    },
  };

  const mockAdapter: ExtractionAdapter = {
    method: 'DIRECT_HTTP',
    isAvailable: () => true,
    execute: async (opts: AdapterExecuteOptions): Promise<UnifiedExtractionResult> => {
      const p = pages[opts.url];
      return {
        status: 'SUCCESS',
        method: 'DIRECT_HTTP',
        sourceUrl: opts.url,
        finalUrl: opts.url,
        html: p.html,
        records: p.records,
        durationMs: 1,
        provenance: { adapter: 'DIRECT_HTTP', fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    },
  };

  const res = await executePaginatedExtraction(
    mockAdapter,
    { url: 'https://example.com/p1' },
    { type: 'next_link', nextSelector: '.next', maxPages: 2 }
  );
  assert.equal(res.pagesVisited, 2);
  assert.equal(res.records.length, 3); // A, B, C (deduplicated)
});
