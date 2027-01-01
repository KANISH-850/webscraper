import { PrismaClient } from '@prisma/client';
import { AIProviderAdapter, AIProviderName, AIRequest, AIResponse } from './types';
import { GroqAIAdapter } from './groqAdapter';
import { GeminiAIAdapter } from './geminiAdapter';

const prisma = new PrismaClient();
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_OPEN_MS = 60_000;

export class AIModelRouter {
  private adapters: Record<AIProviderName, AIProviderAdapter>;

  constructor(customAdapters?: Partial<Record<AIProviderName, AIProviderAdapter>>) {
    this.adapters = {
      groq: customAdapters?.groq || new GroqAIAdapter(),
      gemini: customAdapters?.gemini || new GeminiAIAdapter(),
    };
  }

  async isCircuitOpen(provider: AIProviderName): Promise<boolean> {
    const health = await prisma.providerHealth.findUnique({ where: { provider } }).catch(() => null);
    if (!health || !health.circuit_open_until) return false;
    return health.circuit_open_until.getTime() > Date.now();
  }

  async recordSuccess(provider: AIProviderName) {
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, is_healthy: true, consecutive_failures: 0, circuit_open_until: null, last_error: null },
      update: { is_healthy: true, consecutive_failures: 0, circuit_open_until: null, last_error: null },
    }).catch(() => {});
  }

  async recordFailure(provider: AIProviderName, errorMsg: string) {
    const existing = await prisma.providerHealth.findUnique({ where: { provider } }).catch(() => null);
    const failures = (existing?.consecutive_failures || 0) + 1;
    const openUntil = failures >= CIRCUIT_BREAKER_THRESHOLD ? new Date(Date.now() + CIRCUIT_OPEN_MS) : null;
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, is_healthy: failures < CIRCUIT_BREAKER_THRESHOLD, consecutive_failures: failures, circuit_open_until: openUntil, last_error: errorMsg },
      update: { is_healthy: failures < CIRCUIT_BREAKER_THRESHOLD, consecutive_failures: failures, circuit_open_until: openUntil, last_error: errorMsg },
    }).catch(() => {});
  }

  async executeWithFallback(
    request: AIRequest,
    preferredProvider?: AIProviderName
  ): Promise<{ response: AIResponse; retryCount: number }> {
    const order: AIProviderName[] = preferredProvider
      ? [preferredProvider, preferredProvider === 'groq' ? 'gemini' : 'groq']
      : ['groq', 'gemini'];

    let retryCount = 0;
    let lastError: any = null;

    for (const provider of order) {
      const adapter = this.adapters[provider];
      if (!adapter.isAvailable()) continue;
      if (await this.isCircuitOpen(provider)) continue;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await adapter.generate(request);
          await this.recordSuccess(provider);
          return { response, retryCount };
        } catch (err: any) {
          lastError = err;
          retryCount++;
          await this.recordFailure(provider, err.message || 'Unknown AI error');
          if (/AUTHENTICATION_ERROR/i.test(err.message || '')) break;
        }
      }
    }

    throw new Error(`AI_PROVIDER_UNAVAILABLE: All eligible AI providers failed. Last error: ${lastError?.message || 'None available'}`);
  }
}
