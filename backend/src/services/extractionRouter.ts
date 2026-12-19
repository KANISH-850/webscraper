import { PrismaClient } from '@prisma/client';
import { ExtractionAdapter, ExtractionMethod, ExtractionMode, UnifiedExtractionResult, AdapterExecuteOptions } from './adapters/types';
import { DirectHttpAdapter } from './adapters/directHttpAdapter';
import { StructuredDataAdapter } from './adapters/structuredDataAdapter';
import { PlaywrightAdapter } from './adapters/playwrightAdapter';
import { BrightDataAdapter } from './adapters/brightDataAdapter';

const prisma = new PrismaClient();

export interface AttemptLog {
  method: ExtractionMethod;
  reason: string;
  status: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  durationMs: number;
  errorCode?: string;
}

export interface RoutedExtractionResult {
  result: UnifiedExtractionResult;
  attempts: AttemptLog[];
}

export class ExtractionRouter {
  private adapters: Record<ExtractionMethod, ExtractionAdapter>;

  constructor(customAdapters?: Partial<Record<ExtractionMethod, ExtractionAdapter>>) {
    this.adapters = {
      DIRECT_HTTP: customAdapters?.DIRECT_HTTP || new DirectHttpAdapter(),
      STRUCTURED_DATA: customAdapters?.STRUCTURED_DATA || new StructuredDataAdapter(),
      BROWSER: customAdapters?.BROWSER || new PlaywrightAdapter(),
      BRIGHT_DATA: customAdapters?.BRIGHT_DATA || new BrightDataAdapter(),
    };
  }

  getAdapterAvailability(): Record<ExtractionMethod, boolean> {
    return {
      DIRECT_HTTP: this.adapters.DIRECT_HTTP.isAvailable(),
      STRUCTURED_DATA: this.adapters.STRUCTURED_DATA.isAvailable(),
      BROWSER: this.adapters.BROWSER.isAvailable(),
      BRIGHT_DATA: this.adapters.BRIGHT_DATA.isAvailable(),
    };
  }

  async routeAndExecute(
    mode: ExtractionMode,
    options: AdapterExecuteOptions & { scraperId?: string }
  ): Promise<RoutedExtractionResult> {
    const attempts: AttemptLog[] = [];
    const order: ExtractionMethod[] =
      mode === 'AUTO'
        ? ['DIRECT_HTTP', 'STRUCTURED_DATA', 'BROWSER', 'BRIGHT_DATA']
        : [mode];

    let lastResult: UnifiedExtractionResult | null = null;

    for (const method of order) {
      const adapter = this.adapters[method];
      if (!adapter.isAvailable()) {
        attempts.push({
          method,
          reason: `Adapter ${method} is not available/configured`,
          status: 'SKIPPED',
          durationMs: 0,
        });
        continue;
      }

      const res = await adapter.execute(options);
      lastResult = res;

      attempts.push({
        method,
        reason: mode === 'AUTO' ? 'Auto-routed by cost/capability order' : `Explicit mode ${mode}`,
        status: res.status,
        durationMs: res.durationMs,
        errorCode: res.failureCode,
      });

      if (options.scraperId) {
        await this.recordStrategyMemory(options.scraperId, method, res).catch(() => {});
      }

      if (res.status === 'SUCCESS' && (res.records.length > 0 || !options.plan)) {
        return { result: res, attempts };
      }

      // Do not bypass access/auth/config blocks with another adapter
      if (
        res.failureCode === 'AUTHENTICATION_ERROR' ||
        res.failureCode === 'COLLECTOR_NOT_FOUND' ||
        res.failureCode === 'RATE_LIMIT_ERROR'
      ) {
        break;
      }
    }

    return {
      result: lastResult || {
        status: 'FAILED',
        method: order[0],
        sourceUrl: options.url,
        finalUrl: options.url,
        records: [],
        durationMs: 0,
        failureCode: 'PROVIDER_CONFIGURATION_ERROR',
        errorMessage: 'No suitable extraction adapter available.',
        provenance: { adapter: order[0], fetchedAt: new Date().toISOString() },
        retryEligible: false,
      },
      attempts,
    };
  }

  private async recordStrategyMemory(scraperId: string, method: ExtractionMethod, res: UnifiedExtractionResult) {
    const existing = await prisma.extractionStrategyMemory.findUnique({
      where: { scraper_id_method: { scraper_id: scraperId, method } },
    });

    if (!existing) {
      await prisma.extractionStrategyMemory.create({
        data: {
          scraper_id: scraperId,
          method,
          success_count: res.status === 'SUCCESS' ? 1 : 0,
          failure_count: res.status === 'FAILED' ? 1 : 0,
          avg_duration_ms: res.durationMs,
          last_error_code: res.failureCode || null,
          last_used_at: new Date(),
        },
      });
    } else {
      const total = existing.success_count + existing.failure_count + 1;
      const newAvg = Math.round((existing.avg_duration_ms * (total - 1) + res.durationMs) / total);
      await prisma.extractionStrategyMemory.update({
        where: { id: existing.id },
        data: {
          success_count: existing.success_count + (res.status === 'SUCCESS' ? 1 : 0),
          failure_count: existing.failure_count + (res.status === 'FAILED' ? 1 : 0),
          avg_duration_ms: newAvg,
          last_error_code: res.failureCode || null,
          last_used_at: new Date(),
        },
      });
    }
  }
}
