import { GoogleGenerativeAI } from '@google/generative-ai';
import { AIProviderAdapter, AIRequest, AIResponse } from './types';

export class GeminiAIAdapter implements AIProviderAdapter {
  readonly provider = 'gemini' as const;

  isAvailable(): boolean {
    return Boolean(process.env.GEMINI_API_KEY?.trim() || process.env.AI_API_KEY?.trim());
  }

  getDefaultModel(): string {
    return process.env.GEMINI_MODEL || 'gemini-2.0-flash';
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const apiKey = (process.env.GEMINI_API_KEY || process.env.AI_API_KEY)?.trim();
    if (!apiKey) {
      throw new Error('AUTHENTICATION_ERROR: Missing GEMINI_API_KEY');
    }

    const modelName = request.model || this.getDefaultModel();
    const start = Date.now();
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: modelName,
      systemInstruction: request.systemPrompt,
      generationConfig: {
        temperature: request.temperature ?? 0.1,
        maxOutputTokens: request.maxTokens ?? 2048,
        responseMimeType: 'application/json',
      },
    });

    const res = await model.generateContent(request.userPrompt);
    const content = res.response.text() || '{}';
    const usage = res.response.usageMetadata;

    return {
      provider: this.provider,
      model: modelName,
      content,
      inputTokens: usage?.promptTokenCount,
      outputTokens: usage?.candidatesTokenCount,
      totalTokens: usage?.totalTokenCount,
      tokensEstimated: !usage,
      durationMs: Date.now() - start,
    };
  }
}
