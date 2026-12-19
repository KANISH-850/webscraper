import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { executeExtractionPlan } from '../services/cheerioExtractor';
import { sanitizeExpectedSchema, isTypeCompatible, validateScrapedData } from '../services/validation';
import { normalizeStructuredRecords, classifyBrightDataError } from '../services/brightData';
import scraperRoutes from '../routes/scrapers';
import systemRouter from '../routes/system';

const SAMPLE_HTML = `
<html>
  <body>
    <div class="quote">
      <span class="text">“The world as we have created it is a process of our thinking.”</span>
      <small class="author">Albert Einstein</small>
      <a class="link" href="https://example.com/quote/1">Read more</a>
    </div>
    <div class="quote">
      <span class="text">“It is our choices that show what we truly are.”</span>
      <small class="author">J.K. Rowling</small>
      <a class="link" href="https://example.com/quote/2">Read more</a>
    </div>
  </body>
</html>
`;

const MUTATED_HTML = `
<html>
  <body>
    <article class="quote-card">
      <p class="quote-body">“The world as we have created it is a process of our thinking.”</p>
      <span class="writer">Albert Einstein</span>
    </article>
  </body>
</html>
`;

test('CheerioExtractor: extracts structured records from controlled HTML fixture', () => {
  const plan = {
    record_type: 'quote',
    container_selector: '.quote',
    fields: [
      { name: 'text', description: 'Quote text', selector: '.text', type: 'string' },
      { name: 'author', description: 'Author name', selector: '.author', type: 'string' },
      { name: 'url', description: 'Quote link', selector: '.link', type: 'URL' },
    ],
  };

  const results = executeExtractionPlan(SAMPLE_HTML, plan, 'https://example.com/quotes', 'fixture');
  assert.equal(results.length, 2);
  assert.equal(results[0].author, 'Albert Einstein');
  assert.equal(results[0].url, 'https://example.com/quote/1');
  assert.equal(results[1].author, 'J.K. Rowling');
  assert.ok(results[0]._provenance);
});

test('CheerioExtractor: detects structural drift (0 records on mutated HTML)', () => {
  const oldPlan = {
    record_type: 'quote',
    container_selector: '.quote',
    fields: [
      { name: 'text', description: 'Quote text', selector: '.text', type: 'string' },
      { name: 'author', description: 'Author name', selector: '.author', type: 'string' },
    ],
  };

  const results = executeExtractionPlan(MUTATED_HTML, oldPlan, 'https://example.com/quotes', 'fixture');
  assert.equal(results.length, 0);

  const validation = validateScrapedData(results, oldPlan);
  assert.equal(validation.isValid, false);
  assert.equal(validation.dataQuality, 0);
});

test('Validation: sanitizeExpectedSchema strips obsolete links and normalizes types', () => {
  const sanitized = sanitizeExpectedSchema({
    title: 'string',
    url: 'string',
    links: 'array',
    _provenance: 'object',
  });
  assert.deepEqual(sanitized, { title: 'string', url: 'URL' });
});

test('Validation: isTypeCompatible validates URL, string, number, boolean', () => {
  assert.equal(isTypeCompatible('https://example.com', 'URL'), true);
  assert.equal(isTypeCompatible('not a url', 'URL'), false);
  assert.equal(isTypeCompatible('Hello', 'string'), true);
  assert.equal(isTypeCompatible('   ', 'string'), false);
  assert.equal(isTypeCompatible(42, 'number'), true);
  assert.equal(isTypeCompatible('abc', 'number'), false);
  assert.equal(isTypeCompatible(true, 'boolean'), true);
});

test('Validation: validateScrapedData calculates dataQuality and reports missing fields', () => {
  const schema = { title: 'string', url: 'URL' };
  const valid = validateScrapedData([{ title: 'Test', url: 'https://example.com' }], schema);
  assert.equal(valid.isValid, true);
  assert.equal(valid.dataQuality, 100);

  const invalid = validateScrapedData([{ title: 'Test', url: '' }], schema);
  assert.equal(invalid.isValid, false);
  assert.equal(invalid.dataQuality, 50);
  assert.ok(invalid.errors.length > 0);
});

test('BrightData: normalizeStructuredRecords strips links/input and attaches provenance', () => {
  const normalized = normalizeStructuredRecords(
    [{ id: 1, title: 'Item 1', url: 'https://example.com/1', links: ['x'], input: {} }],
    'https://example.com',
    'brightdata_collector'
  );
  assert.equal(normalized.length, 1);
  assert.equal(String(normalized[0].id), '1');
  assert.equal(normalized[0].links, undefined);
  assert.equal(normalized[0].input, undefined);
  assert.equal(normalized[0]._provenance.provider, 'Bright Data');
});

test('API & Security: SSRF protection, input validation, and 404 handling', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/system', systemRouter);
  app.use('/api/scrapers', scraperRoutes);

  const server = app.listen(0);
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. System health
    const healthRes = await fetch(`${baseUrl}/api/system/health`);
    assert.equal(healthRes.status, 200);

    // 2. Missing URL -> 400
    const missingUrlRes = await fetch(`${baseUrl}/api/scrapers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extraction_prompt: 'test' }),
    });
    assert.equal(missingUrlRes.status, 400);

    // 3. SSRF URLs -> 400
    const ssrfUrls = [
      'http://localhost:3000/secret',
      'http://127.0.0.1:8080/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/router',
      'ftp://example.com/file',
    ];
    for (const url of ssrfUrls) {
      const res = await fetch(`${baseUrl}/api/scrapers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      assert.equal(res.status, 400, `Expected 400 for SSRF URL: ${url}`);
    }

    // 4. Non-existent scraper -> 404
    const notFoundRes = await fetch(`${baseUrl}/api/scrapers/non-existent-id-123`);
    assert.equal(notFoundRes.status, 404);

    // 5. Heal without runId -> 400
    const healRes = await fetch(`${baseUrl}/api/scrapers/some-id/heal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(healRes.status, 400);
  } finally {
    server.close();
  }
});

test('BrightData: classifyBrightDataError classifies 404, 401, 429, and network errors', () => {
  const notFound = classifyBrightDataError({ response: { status: 404, data: { error: 'Collector not found' } } });
  assert.equal(notFound.classification, 'COLLECTOR_NOT_FOUND');

  const authErr = classifyBrightDataError({ response: { status: 401, data: { error: 'Unauthorized' } } });
  assert.equal(authErr.classification, 'AUTHENTICATION_ERROR');

  const rateErr = classifyBrightDataError({ response: { status: 429, data: { error: 'Too many requests' } } });
  assert.equal(rateErr.classification, 'RATE_LIMIT_ERROR');

  const netErr = classifyBrightDataError({ code: 'ETIMEDOUT', message: 'ETIMEDOUT' });
  assert.equal(netErr.classification, 'NETWORK_ERROR');
});
