import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDataQuality, QualityRule } from '../services/quality/qualityEngine';
import { profileDataset } from '../services/quality/dataProfiler';
import { normalizeRecords } from '../services/quality/normalizer';
import { detectHistoricalAnomalies } from '../services/quality/anomalyDetector';

test('QualityEngine: accepts valid dataset and rejects critical rule failure', () => {
  const rules: QualityRule[] = [
    { id: 'r1', field: 'title', type: 'required', severity: 'CRITICAL' },
    { id: 'r2', field: 'price', type: 'range', severity: 'ERROR', params: { min: 1, max: 1000 } },
    { id: 'r3', field: 'url', type: 'datatype', severity: 'CRITICAL', params: { dataType: 'URL' } },
  ];

  const valid = evaluateDataQuality(
    [
      { title: 'Book A', price: 20, url: 'https://example.com/a', _provenance: { source: 'test' } },
      { title: 'Book B', price: 35, url: 'https://example.com/b', _provenance: { source: 'test' } },
    ],
    rules
  );
  assert.equal(valid.decision, 'ACCEPTED');
  assert.equal(valid.overallScore, 100);

  const criticalFail = evaluateDataQuality(
    [
      { title: '', price: 20, url: 'https://example.com/a', _provenance: { source: 'test' } },
    ],
    rules
  );
  assert.equal(criticalFail.decision, 'REJECTED');
  assert.ok(criticalFail.issues.some(i => i.severity === 'CRITICAL'));
});

test('QualityEngine: returns null overallScore when extraction never occurred', () => {
  const res = evaluateDataQuality([], [], { extractionOccurred: false });
  assert.equal(res.overallScore, null);
  assert.equal(res.decision, 'REJECTED');
});

test('DataProfiler: computes missing, unique, min, max, mean, median', () => {
  const profile = profileDataset([
    { name: 'A', price: 10 },
    { name: 'B', price: 20 },
    { name: 'A', price: 30 },
    { name: '', price: null },
  ]);
  assert.equal(profile.totalRecords, 4);
  assert.equal(profile.fields.name.missingCount, 1);
  assert.equal(profile.fields.name.uniqueCount, 2);
  assert.equal(profile.fields.price.min, 10);
  assert.equal(profile.fields.price.max, 30);
  assert.equal(profile.fields.price.mean, 20);
  assert.equal(profile.fields.price.median, 20);
});

test('Normalizer: normalizes whitespace and currency while preserving _raw', () => {
  const { normalized, transformationsApplied } = normalizeRecords(
    [{ title: '  Hello   World  ', price: '$1,234.50' }],
    [
      { field: 'title', type: 'whitespace' },
      { field: 'price', type: 'currency' },
    ]
  );
  assert.equal(transformationsApplied, 2);
  assert.equal(normalized[0].title, 'Hello World');
  assert.equal(normalized[0].price, 1234.5);
  assert.equal(normalized[0]._raw.price, '$1,234.50');
});

test('AnomalyDetector: handles insufficient history and detects sudden record drops', () => {
  assert.equal(detectHistoricalAnomalies(10, [10, 12]).status, 'INSUFFICIENT_HISTORY');
  assert.equal(detectHistoricalAnomalies(2, [20, 22, 18, 20]).status, 'ANOMALY_DETECTED');
  assert.equal(detectHistoricalAnomalies(19, [20, 22, 18, 20]).status, 'NORMAL');
});
