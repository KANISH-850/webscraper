import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { classifyFailure } from '../services/failureClassifier';
import { generateDomFingerprint, computeStructuralSimilarity } from '../services/domFingerprint';
import { validateRepairCandidate } from '../services/repairValidator';
import { discoverDomCandidates, orchestrateHealing } from '../services/healingOrchestrator';
import { createConfigVersion, rollbackToVersion, getActiveConfigVersion } from '../services/configVersioning';
import { savePageSnapshot } from '../services/snapshotManager';

const prisma = new PrismaClient();

const BASE_HTML = `
<html><body>
  <div class="quote-item">
    <p class="quote-text">Knowledge is power.</p>
    <a class="quote-link" href="https://example.com/1">Source</a>
  </div>
  <div class="quote-item">
    <p class="quote-text">Simplicity is the soul of efficiency.</p>
    <a class="quote-link" href="https://example.com/2">Source</a>
  </div>
</body></html>
`;

const DRIFTED_CLASS_HTML = `
<html><body>
  <article class="card-entry">
    <p class="card-body">Knowledge is power.</p>
    <a class="card-url" href="https://example.com/1">Source</a>
  </article>
  <article class="card-entry">
    <p class="card-body">Simplicity is the soul of efficiency.</p>
    <a class="card-url" href="https://example.com/2">Source</a>
  </article>
</body></html>
`;

test('FailureClassifier: classifies provider, network, and structural errors with guardrails', () => {
  const auth = classifyFailure({ response: { status: 401 } });
  assert.equal(auth.errorCode, 'AUTHENTICATION_ERROR');
  assert.equal(auth.healingEligible, false);
  assert.equal(auth.retryEligible, false);

  const notFound = classifyFailure('COLLECTOR_NOT_FOUND: Collector not found');
  assert.equal(notFound.errorCode, 'COLLECTOR_NOT_FOUND');
  assert.equal(notFound.healingEligible, false);

  const rate = classifyFailure({ response: { status: 429 } });
  assert.equal(rate.errorCode, 'RATE_LIMIT_ERROR');
  assert.equal(rate.retryEligible, true);
  assert.equal(rate.healingEligible, false);

  const drift = classifyFailure('No elements found', { containerFound: false });
  assert.equal(drift.errorCode, 'SELECTOR_DRIFT');
  assert.equal(drift.healingEligible, true);
});

test('DomFingerprint: computes similarity and detects container candidates', () => {
  const fp1 = generateDomFingerprint(BASE_HTML);
  const fp2 = generateDomFingerprint(DRIFTED_CLASS_HTML);

  assert.equal(computeStructuralSimilarity(fp1, fp1), 1);
  const sim = computeStructuralSimilarity(fp1, fp2);
  assert.ok(sim < 1 && sim >= 0, `Expected similarity between 0 and 1, got ${sim}`);
  assert.ok(fp2.containerCandidates.some(c => c.selector === '.card-entry'));
});

test('RepairValidator: accepts valid records and rejects empty or duplicate records', () => {
  const schema = { text: 'string', url: 'URL' };
  const valid = validateRepairCandidate(
    [
      { text: 'Quote 1', url: 'https://example.com/1' },
      { text: 'Quote 2', url: 'https://example.com/2' },
    ],
    schema
  );
  assert.equal(valid.accepted, true);

  const empty = validateRepairCandidate([], schema);
  assert.equal(empty.accepted, false);

  const dupes = validateRepairCandidate(
    [
      { text: 'Same', url: 'https://example.com/1' },
      { text: 'Same', url: 'https://example.com/1' },
      { text: 'Same', url: 'https://example.com/1' },
    ],
    schema
  );
  assert.equal(dupes.accepted, false);
});

test('DOM Discovery: recovers deterministically from CSS class drift', () => {
  const oldPlan = {
    record_type: 'quote',
    container_selector: '.quote-item',
    fields: [
      { name: 'text', description: 'Quote text', selector: '.quote-text', type: 'string' },
      { name: 'url', description: 'Quote URL', selector: '.quote-link', type: 'URL' },
    ],
  };

  const candidates = discoverDomCandidates(DRIFTED_CLASS_HTML, oldPlan);
  assert.ok(candidates.length > 0);
  assert.equal(candidates[0].container_selector, '.card-entry');
});

test('End-to-End Orchestrator: Stage 3 DOM recovery, versioning, rollback, and guardrail', async () => {
  const scraper = await prisma.scraper.create({
    data: {
      url: `https://example.com/m2-test-${Date.now()}`,
      name: 'M2 Test Scraper',
      extraction_prompt: 'Extract quotes',
      collector_id: 'test_collector',
      status: 'HEALTHY',
    },
  });

  try {
    const initialPlan = {
      record_type: 'quote',
      container_selector: '.quote-item',
      fields: [
        { name: 'text', description: 'Quote text', selector: '.quote-text', type: 'string' },
        { name: 'url', description: 'Quote URL', selector: '.quote-link', type: 'URL' },
      ],
    };

    const v1 = await createConfigVersion({
      scraperId: scraper.id,
      plan: initialPlan,
      repairMethod: 'INITIAL',
      validationOutcome: 'VALID (100%)',
      activate: true,
    });
    assert.equal(v1.version_number, 1);

    await savePageSnapshot({
      scraperId: scraper.id,
      html: BASE_HTML,
      activeVersion: 1,
      recordCount: 2,
      dataQuality: 100,
      isBaseline: true,
    });

    const failedRun = await prisma.scraperRun.create({
      data: {
        scraper_id: scraper.id,
        status: 'FAILED',
        record_count: 0,
        data_quality: 0,
        validation_errors: 'SELECTOR_DRIFT: No elements found for .quote-item',
      },
    });

    // Orchestrate healing on drifted HTML (should succeed at STAGE_3_DOM without AI)
    const result = await orchestrateHealing({
      scraper,
      runId: failedRun.id,
      htmlOverride: DRIFTED_CLASS_HTML,
    });

    assert.equal(result.healed, true);
    assert.equal(result.stage, 'STAGE_3_DOM');
    assert.equal(result.aiUsed, false);
    assert.equal(result.versionNumber, 2);

    // Rollback to v1
    await rollbackToVersion(scraper.id, 1);
    const active = await getActiveConfigVersion(scraper.id);
    assert.equal(active?.version_number, 1);

    // Guardrail test: AUTHENTICATION_ERROR must not heal
    const authRun = await prisma.scraperRun.create({
      data: {
        scraper_id: scraper.id,
        status: 'FAILED',
        record_count: 0,
        data_quality: 0,
        validation_errors: 'AUTHENTICATION_ERROR: 401 Unauthorized',
      },
    });
    const authResult = await orchestrateHealing({
      scraper,
      runId: authRun.id,
      htmlOverride: DRIFTED_CLASS_HTML,
    });
    assert.equal(authResult.healed, false);
    assert.equal(authResult.stage, 'GUARDRAIL_BLOCKED');
  } finally {
    await prisma.scraperRun.deleteMany({ where: { scraper_id: scraper.id } });
    await prisma.scraper.delete({ where: { id: scraper.id } });
  }
});
