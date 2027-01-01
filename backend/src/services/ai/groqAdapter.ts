import Groq from 'groq-sdk';
import { AIProviderAdapter, AIRequest, AIResponse } from './types';

export class GroqAIAdapter implements AIProviderAdapter {
  readonly provider = 'groq' as const;

  isAvailable(): boolean {
    return Boolean(process.env.AI_API_KEY?.trim());
  }

  getDefaultModel(): string {
    return process.env.AI_MODEL || 'openai/gpt-oss-20b';
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const apiKey = process.env.AI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('AUTHENTICATION_ERROR: Missing AI_API_KEY for Groq');
    }

    const model = request.model || this.getDefaultModel();
    const start = Date.now();
    const groq = new Groq({ apiKey, timeout: request.timeoutMs ?? 25000 });

    const result = await groq.chat.completions.create({
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      model,
      temperature: request.temperature ?? 0.1,
      max_tokens: request.maxTokens ?? 2048,
      response_format: { type: 'json_object' },
    });

    const content = result.choices[0]?.message?.content || '{}';
    const usage = result.usage;
    return {
      provider: this.provider,
      model,
      content,
      inputTokens: usage?.prompt_tokens,
      outputTokens: usage?.completion_tokens,
      totalTokens: usage?.total_tokens,
      tokensEstimated: !usage,
      durationMs: Date.now() - start,
    };
  }
}
