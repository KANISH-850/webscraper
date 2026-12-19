import { ExtractionAdapter, AdapterExecuteOptions, UnifiedExtractionResult } from './types';
import { isSafePublicUrl } from './directHttpAdapter';
import { executeExtractionPlan } from '../cheerioExtractor';
import { classifyFailure } from '../failureClassifier';

let activeBrowsers = 0;
const MAX_CONCURRENT_BROWSERS = 2;

export class PlaywrightAdapter implements ExtractionAdapter {
  readonly method = 'BROWSER' as const;

  isAvailable(): boolean {
    try {
      require.resolve('playwright');
      return true;
    } catch {
      return false;
    }
  }

  async execute(options: AdapterExecuteOptions): Promise<UnifiedExtractionResult> {
    const start = Date.now();
    if (!isSafePublicUrl(options.url)) {
      return {
        status: 'FAILED',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        records: [],
        durationMs: Date.now() - start,
        failureCode: 'PROVIDER_CONFIGURATION_ERROR',
        errorMessage: 'Unsafe or invalid destination URL rejected.',
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    }

    // Allow controlled fixture testing without launching Chromium
    if (options.htmlOverride) {
      const records = options.plan
        ? executeExtractionPlan(options.htmlOverride, options.plan, options.url, this.method)
        : [];
      return {
        status: 'SUCCESS',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        httpStatus: 200,
        html: options.htmlOverride,
        records,
        durationMs: Date.now() - start,
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    }

    if (activeBrowsers >= MAX_CONCURRENT_BROWSERS) {
      return {
        status: 'FAILED',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        records: [],
        durationMs: Date.now() - start,
        failureCode: 'RATE_LIMIT_ERROR',
        errorMessage: 'Browser concurrency limit reached.',
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: true,
      };
    }

    let browser: any = null;
    activeBrowsers++;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { chromium } = require('playwright');
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({
        userAgent: 'HealScrape-Browser/3.0',
      });
      const page = await context.newPage();
      const response = await page.goto(options.url, {
        waitUntil: 'domcontentloaded',
        timeout: options.timeoutMs ?? 20000,
      });

      if (options.plan?.container_selector) {
        await page.waitForSelector(options.plan.container_selector, { timeout: 5000 }).catch(() => {});
      }

      const html = await page.content();
      const finalUrl = page.url();
      const httpStatus = response?.status() ?? 200;
      const records = options.plan
        ? executeExtractionPlan(html, options.plan, finalUrl, this.method)
        : [];

      return {
        status: 'SUCCESS',
        method: this.method,
        sourceUrl: options.url,
        finalUrl,
        httpStatus,
        html,
        records,
        durationMs: Date.now() - start,
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: false,
      };
    } catch (err: any) {
      const diag = classifyFailure(err);
      return {
        status: 'FAILED',
        method: this.method,
        sourceUrl: options.url,
        finalUrl: options.url,
        records: [],
        durationMs: Date.now() - start,
        failureCode: diag.errorCode,
        errorMessage: diag.evidence,
        provenance: { adapter: this.method, fetchedAt: new Date().toISOString() },
        retryEligible: diag.retryEligible,
      };
    } finally {
      activeBrowsers = Math.max(0, activeBrowsers - 1);
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }
}
