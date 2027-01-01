import Redis, { RedisOptions } from 'ioredis';

export interface RedisHealthStatus {
  healthy: boolean;
  status: 'connected' | 'unavailable' | 'error';
  host: string;
  port: number;
  latencyMs?: number;
  error?: string;
}

export function getRedisConnectionOptions(): RedisOptions {
  const url = process.env.REDIS_URL;
  if (url) {
    try {
      const parsed = new URL(url);
      return {
        host: parsed.hostname || '127.0.0.1',
        port: parseInt(parsed.port || '6379', 10),
        password: parsed.password || undefined,
        username: parsed.username || undefined,
        db: parsed.pathname && parsed.pathname.length > 1 ? parseInt(parsed.pathname.slice(1), 10) : 0,
        maxRetriesPerRequest: null, // Required by BullMQ
        enableReadyCheck: true,
        connectTimeout: 5000,
      };
    } catch {
      // Fallback to host/port env vars
    }
  }

  return {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null, // Required by BullMQ
    enableReadyCheck: true,
    connectTimeout: 5000,
  };
}

export function createRedisClient(optionsOverride?: Partial<RedisOptions>): Redis {
  const base = getRedisConnectionOptions();
  const client = new Redis({
    ...base,
    retryStrategy(times) {
      if (times > 3) return null; // Stop noisy infinite reconnect loops on unavailable Redis
      return Math.min(times * 250, 2000);
    },
    ...optionsOverride,
  });

  client.on('error', () => {
    // Handled explicitly by startup checks and health endpoints to prevent unhandled error crashes
  });

  return client;
}

export async function checkRedisHealth(timeoutMs = 2500): Promise<RedisHealthStatus> {
  const opts = getRedisConnectionOptions();
  const host = opts.host || '127.0.0.1';
  const port = opts.port || 6379;
  const client = new Redis({
    ...opts,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    connectTimeout: timeoutMs,
    retryStrategy: () => null,
  });
  client.on('error', () => {});

  const start = Date.now();
  try {
    await Promise.race([
      (async () => {
        await client.connect();
        const pong = await client.ping();
        if (pong !== 'PONG') throw new Error(`Unexpected Redis PING response: ${pong}`);
      })(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Redis connection timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);
    return {
      healthy: true,
      status: 'connected',
      host,
      port,
      latencyMs: Date.now() - start,
    };
  } catch (err: any) {
    return {
      healthy: false,
      status: 'unavailable',
      host,
      port,
      error: err?.message || 'Redis unavailable. Start Redis with `docker compose up -d redis`.',
    };
  } finally {
    client.disconnect();
  }
}

export async function validateRedisOnStartup(): Promise<RedisHealthStatus> {
  const health = await checkRedisHealth(2000);
  if (health.healthy) {
    console.log(`✓ Redis connected (${health.host}:${health.port}, ${health.latencyMs}ms)`);
  } else {
    console.warn(
      `✗ Redis unavailable (${health.host}:${health.port}): ${health.error}\n` +
      `  Start Redis via: docker compose up -d redis\n` +
      `  Asynchronous queue execution & scheduling require Redis.`
    );
  }
  return health;
}
