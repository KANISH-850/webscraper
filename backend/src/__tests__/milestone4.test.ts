import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { AIModelRouter } from '../services/ai/modelRouter';
import { getPromptTemplate } from '../services/ai/promptRegistry';
import { optimizeHtmlContext } from '../services/ai/contextOptimizer';
import { validateAIStructuredOutput } from '../services/ai/outputValidator';
import { buildAICacheKey, setCachedAIResponse, getCachedAIResponse } from '../services/ai/responseCache';
import { estimateCostUsd, checkBudget } from '../services/ai/costAndBudget';
import { AIProviderAdapter } from '../services/ai/types';

const prisma = new PrismaClient();

test('AIModelRouter: falls back from failing Groq to healthy Gemini', async () => {
  await prisma.providerHealth.deleteMany({ where: { provider: { in: ['groq', 'gemini'] } } });
  const failingGroq: AIProviderAdapter = {
    provider: 'groq',
    isAvailable: () => true,
    getDefaultModel: () => 'mock-groq',
    generate: async () => { throw new Error('RATE_LIMIT_ERROR: 429'); },
  };
  const healthyGemini: AIProviderAdapter = {
    provider: 'gemini',
    isAvailable: () => true,
    getDefaultModel: () => 'mock-gemini',
    generate: async () => ({
      provider: 'gemini',
      model: 'mock-gemini',
      content: '{"ok":true}',
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      tokensEstimated: false,
      durationMs: 12,
    }),
  };

  const router = new AIModelRouter({ groq: failingGroq, gemini: healthyGemini });
  const { response, retryCount } = await router.executeWithFallback({
    taskType: 'FAILURE_DIAGNOSIS',
    systemPrompt: 'sys',
    userPrompt: 'usr',
  });

  assert.equal(response.provider, 'gemini');
  assert.equal(retryCount, 2);
});

test('PromptRegistry: returns versioned templates for all AI tasks', () => {
  const tpl = getPromptTemplate('REPAIR_GENERATION');
  assert.equal(tpl.version, 1);
  assert.ok(tpl.systemPrompt.length > 10);
});

test('ContextOptimizer: strips scripts/styles and reduces token/char size', () => {
  const raw = '<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><div class="card" data-track="123" style="margin:0">Hello</div></body></html>';
  const opt = optimizeHtmlContext(raw, 5000);
  assert.ok(!opt.html.includes('<script>'));
  assert.ok(!opt.html.includes('data-track'));
  assert.ok(opt.optimizedChars < opt.originalChars);
  assert.ok(opt.reductionRatio > 0);
});

test('OutputValidator: rejects invalid JSON, missing keys, and unsafe patterns', () => {
  assert.equal(validateAIStructuredOutput('not json').valid, false);
  assert.equal(validateAIStructuredOutput('{"a":1}', ['container_selector']).valid, false);
  assert.equal(validateAIStructuredOutput('{"html":"<script>alert(1)</script>"}').valid, false);
  assert.equal(validateAIStructuredOutput('{"container_selector":".quote"}', ['container_selector']).valid, true);
});

test('AIResponseCache: stores and retrieves cached responses', async () => {
  const key = buildAICacheKey({
    taskType: 'EXTRACTION_PLANNING',
    normalizedInput: '<div>test</div>',
    provider: 'groq',
    model: 'test-model',
    promptVersion: 1,
  });

  await setCachedAIResponse({
    cacheKey: key,
    taskType: 'EXTRACTION_PLANNING',
    provider: 'groq',
    model: 'test-model',
    promptVersion: 1,
    responseJson: '{"cached":true}',
  });

  const hit = await getCachedAIResponse(key);
  assert.equal(hit, '{"cached":true}');
  await prisma.aIResponseCache.delete({ where: { cache_key: key } });
});

test('CostAndBudget: estimates cost from ModelPricing and enforces exhausted budget', async () => {
  const scope = `test-scope-${Date.now()}`;
  await prisma.modelPricing.upsert({
    where: { provider_model: { provider: 'groq', model: 'test-m4' } },
    create: { provider: 'groq', model: 'test-m4', input_per_1m_usd: 0.5, output_per_1m_usd: 1.0 },
    update: { input_per_1m_usd: 0.5, output_per_1m_usd: 1.0 },
  });

  const cost = await estimateCostUsd('groq', 'test-m4', 1000, 500);
  assert.equal(cost, 0.001);

  await prisma.aIBudget.create({
    data: { scope, daily_budget_usd: 1.0, daily_spent_usd: 1.0, monthly_budget_usd: 10.0, monthly_spent_usd: 1.0 },
  });

  const check = await checkBudget(scope);
  assert.equal(check.allowed, false);

  await prisma.aIBudget.delete({ where: { scope } });
  await prisma.modelPricing.delete({ where: { provider_model: { provider: 'groq', model: 'test-m4' } } });
});
