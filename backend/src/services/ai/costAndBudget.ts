import { PrismaClient } from '@prisma/client';
import { AITaskType } from './types';

const prisma = new PrismaClient();

export async function estimateCostUsd(
  provider: string,
  model: string,
  inputTokens?: number,
  outputTokens?: number
): Promise<number | null> {
  if (inputTokens === undefined || outputTokens === undefined) return null;
  const pricing = await prisma.modelPricing.findUnique({
    where: { provider_model: { provider, model } },
  }).catch(() => null);

  if (!pricing) return null;
  const inCost = (inputTokens / 1_000_000) * pricing.input_per_1m_usd;
  const outCost = (outputTokens / 1_000_000) * pricing.output_per_1m_usd;
  return Math.round((inCost + outCost) * 1_000_000) / 1_000_000;
}

export async function checkBudget(scope = 'GLOBAL'): Promise<{ allowed: boolean; reason?: string }> {
  const budget = await prisma.aIBudget.findUnique({ where: { scope } }).catch(() => null);
  if (!budget) return { allowed: true };

  if (budget.daily_spent_usd >= budget.daily_budget_usd) {
    return { allowed: false, reason: `Daily AI budget ($${budget.daily_budget_usd}) exhausted.` };
  }
  if (budget.monthly_spent_usd >= budget.monthly_budget_usd) {
    return { allowed: false, reason: `Monthly AI budget ($${budget.monthly_budget_usd}) exhausted.` };
  }
  return { allowed: true };
}

export async function reconcileBudget(scope: string, costUsd: number) {
  if (costUsd <= 0) return;
  await prisma.aIBudget.updateMany({
    where: { scope },
    data: {
      daily_spent_usd: { increment: costUsd },
      monthly_spent_usd: { increment: costUsd },
    },
  }).catch(() => {});
}

export async function logAIUsage(params: {
  scraperId?: string;
  runId?: string;
  healingAttemptId?: string;
  taskType: AITaskType;
  provider: string;
  model: string;
  promptVersion: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  tokensEstimated: boolean;
  durationMs: number;
  retryCount: number;
  cacheStatus: 'HIT' | 'MISS';
  outcome: 'SUCCESS' | 'FAILED' | 'BUDGET_EXCEEDED';
  estimatedCostUsd: number | null;
}) {
  return prisma.aIUsageLog.create({
    data: {
      scraper_id: params.scraperId || null,
      run_id: params.runId || null,
      healing_attempt_id: params.healingAttemptId || null,
      task_type: params.taskType,
      provider: params.provider,
      model: params.model,
      prompt_version: params.promptVersion,
      input_tokens: params.inputTokens ?? null,
      output_tokens: params.outputTokens ?? null,
      total_tokens: params.totalTokens ?? null,
      tokens_estimated: params.tokensEstimated,
      duration_ms: params.durationMs,
      retry_count: params.retryCount,
      cache_status: params.cacheStatus,
      outcome: params.outcome,
      estimated_cost_usd: params.estimatedCostUsd,
    },
  });
}
