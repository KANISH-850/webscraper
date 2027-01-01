import { PrismaClient } from '@prisma/client';
import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * Ensures API server, scheduler, and background worker always target the same
 * SQLite database path regardless of process working directory.
 */
function resolveDatabaseUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  if (raw.startsWith('file:./') || raw.startsWith('file:.\\')) {
    const relativePath = raw.slice('file:'.length);
    const resolved = path.resolve(__dirname, '../../prisma', relativePath);
    return `file:${resolved.replace(/\\/g, '/')}`;
  }
  return raw;
}

const resolvedUrl = resolveDatabaseUrl();

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient(
    resolvedUrl
      ? {
          datasources: {
            db: { url: resolvedUrl },
          },
        }
      : undefined
  );

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export function getResolvedDatabaseUrl(): string {
  return resolvedUrl || process.env.DATABASE_URL || 'file:./dev.db';
}

export async function checkDatabaseHealth(): Promise<{ healthy: boolean; url: string; latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return {
      healthy: true,
      url: getResolvedDatabaseUrl().replace(/\/\/.*@/, '//***@'),
      latencyMs: Date.now() - start,
    };
  } catch (err: any) {
    return {
      healthy: false,
      url: getResolvedDatabaseUrl().replace(/\/\/.*@/, '//***@'),
      latencyMs: Date.now() - start,
      error: err?.message || 'Database health check failed',
    };
  }
}
