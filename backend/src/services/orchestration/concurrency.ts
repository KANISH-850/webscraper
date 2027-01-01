import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { ORCHESTRATION_CONFIG } from './types';

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const ACQUIRE_SEMAPHORE_LUA = `
local current = tonumber(redis.call("get", KEYS[1]) or "0")
local limit = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
if current < limit then
  redis.call("incr", KEYS[1])
  redis.call("pexpire", KEYS[1], ttl)
  return 1
end
return 0
`;

const RELEASE_SEMAPHORE_LUA = `
local current = tonumber(redis.call("get", KEYS[1]) or "0")
if current > 0 then
  redis.call("decr", KEYS[1])
end
return 1
`;

export interface DistributedLease {
  key: string;
  token: string;
  release: () => Promise<void>;
}

/**
 * Coordinates distributed locks (per-scraper, healing) and semaphores
 * (per-domain, browser) using Redis when available, with an atomic
 * in-memory fallback for isolated unit testing without Redis.
 */
export class ConcurrencyCoordinator {
  private redis: Redis | null;
  private prefix: string;
  private memoryLocks = new Map<string, { token: string; expiresAt: number }>();
  private memorySemaphores = new Map<string, { count: number; expiresAt: number }>();

  constructor(redisClient?: Redis | null, prefix?: string) {
    this.redis = redisClient ?? null;
    this.prefix = prefix || ORCHESTRATION_CONFIG.queuePrefix;
  }

  private fullKey(name: string): string {
    return `${this.prefix}:coord:${name}`;
  }

  async acquireLock(name: string, ttlMs = 120_000): Promise<DistributedLease | null> {
    const key = this.fullKey(`lock:${name}`);
    const token = randomUUID();

    if (this.redis && this.redis.status === 'ready') {
      const ok = await this.redis.set(key, token, 'PX', ttlMs, 'NX');
      if (ok !== 'OK') return null;
      return {
        key,
        token,
        release: async () => {
          try {
            await this.redis!.eval(RELEASE_LOCK_LUA, 1, key, token);
          } catch {
            // Safe ignore on shutdown
          }
        },
      };
    }

    // In-memory fallback (single-process / unit test mode)
    const now = Date.now();
    const existing = this.memoryLocks.get(key);
    if (existing && existing.expiresAt > now) {
      return null;
    }
    this.memoryLocks.set(key, { token, expiresAt: now + ttlMs });
    return {
      key,
      token,
      release: async () => {
        const cur = this.memoryLocks.get(key);
        if (cur && cur.token === token) {
          this.memoryLocks.delete(key);
        }
      },
    };
  }

  async acquireSemaphore(name: string, limit: number, ttlMs = 120_000): Promise<DistributedLease | null> {
    const key = this.fullKey(`sem:${name}`);
    const token = randomUUID();

    if (this.redis && this.redis.status === 'ready') {
      const acquired = await this.redis.eval(ACQUIRE_SEMAPHORE_LUA, 1, key, String(limit), String(ttlMs));
      if (Number(acquired) !== 1) return null;
      return {
        key,
        token,
        release: async () => {
          try {
            await this.redis!.eval(RELEASE_SEMAPHORE_LUA, 1, key);
          } catch {
            // Safe ignore
          }
        },
      };
    }

    const now = Date.now();
    const existing = this.memorySemaphores.get(key);
    const activeCount = existing && existing.expiresAt > now ? existing.count : 0;
    if (activeCount >= limit) return null;
    this.memorySemaphores.set(key, { count: activeCount + 1, expiresAt: now + ttlMs });
    return {
      key,
      token,
      release: async () => {
        const cur = this.memorySemaphores.get(key);
        if (cur && cur.count > 0) {
          cur.count -= 1;
          if (cur.count === 0) this.memorySemaphores.delete(key);
        }
      },
    };
  }

  acquireScraperLock(scraperId: string, ttlMs?: number) {
    return this.acquireLock(`scraper:${scraperId}`, ttlMs);
  }

  acquireHealingLock(scraperId: string, ttlMs?: number) {
    return this.acquireLock(`heal:${scraperId}`, ttlMs);
  }

  acquireDomainSlot(domain: string, limit = ORCHESTRATION_CONFIG.perDomainMaxConcurrency, ttlMs?: number) {
    return this.acquireSemaphore(`domain:${domain.toLowerCase()}`, limit, ttlMs);
  }

  acquireBrowserSlot(limit = ORCHESTRATION_CONFIG.browserMaxConcurrency, ttlMs?: number) {
    return this.acquireSemaphore('browser:global', limit, ttlMs);
  }
}

export const defaultConcurrency = new ConcurrencyCoordinator(null);
