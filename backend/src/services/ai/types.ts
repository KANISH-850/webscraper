export type AIProviderName = 'groq' | 'gemini';

export type AITaskType =
  | 'EXTRACTION_PLANNING'
  | 'SELECTOR_GENERATION'
  | 'FAILURE_DIAGNOSIS'
  | 'REPAIR_GENERATION'
  | 'SCHEMA_MAPPING'
  | 'SEMANTIC_VALIDATION';

export interface AIRequest {
  taskType: AITaskType;
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface AIResponse {
  provider: AIProviderName;
  model: string;
  content: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  tokensEstimated: boolean;
  durationMs: number;
}

export interface AIProviderAdapter {
  readonly provider: AIProviderName;
  isAvailable(): boolean;
  getDefaultModel(): string;
  generate(request: AIRequest): Promise<AIResponse>;
}
