import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { AITaskType } from './types';

const prisma = new PrismaClient();
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export function buildAICacheKey(params: {
  taskType: AITaskType;
  normalizedInput: string;
  provider: string;
  model: string;
  promptVersion: number;
  fingerprint?: string;
}): string {
  const raw = JSON.stringify(params);
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export async function getCachedAIResponse(cacheKey: string): Promise<string | null> {
  const entry = await prisma.aIResponseCache.findUnique({ where: { cache_key: cacheKey } });
  if (!entry) return null;
  if (entry.expires_at.getTime() < Date.now()) {
    await prisma.aIResponseCache.delete({ where: { id: entry.id } }).catch(() => {});
    return null;
  }
  await prisma.aIResponseCache.update({
    where: { id: entry.id },
    data: { hit_count: { increment: 1 } },
  }).catch(() => {});
  return entry.response_json;
}

export async function setCachedAIResponse(params: {
  cacheKey: string;
  taskType: AITaskType;
  provider: string;
  model: string;
  promptVersion: number;
  responseJson: string;
  ttlMs?: number;
}) {
  const expiresAt = new Date(Date.now() + (params.ttlMs ?? DEFAULT_TTL_MS));
  await prisma.aIResponseCache.upsert({
    where: { cache_key: params.cacheKey },
    create: {
      cache_key: params.cacheKey,
      task_type: params.taskType,
      provider: params.provider,
      model: params.model,
      prompt_version: params.promptVersion,
      response_json: params.responseJson,
      expires_at: expiresAt,
    },
    update: {
      response_json: params.responseJson,
      expires_at: expiresAt,
    },
  });
}
