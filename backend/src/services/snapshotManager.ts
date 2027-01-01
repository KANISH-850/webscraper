import { PrismaClient } from '@prisma/client';
import { load } from 'cheerio';
import { generateDomFingerprint } from './domFingerprint';

const prisma = new PrismaClient();
const MAX_HTML_SAMPLE_CHARS = 15000;
const MAX_SNAPSHOTS_PER_SCRAPER = 10;

export function sanitizeHtmlSample(html: string): string {
  const $ = load(html || '');
  $('script, style, noscript, input[type="password"], input[type="hidden"]').remove();
  const bodyHtml = $('body').html() || $.html();
  return bodyHtml.trim().slice(0, MAX_HTML_SAMPLE_CHARS);
}

export async function savePageSnapshot(params: {
  scraperId: string;
  runId?: string;
  html: string;
  activeVersion: number;
  recordCount: number;
  dataQuality: number;
  isBaseline?: boolean;
}) {
  const fingerprint = generateDomFingerprint(params.html);
  const htmlSample = sanitizeHtmlSample(params.html);

  const snapshot = await prisma.pageSnapshot.create({
    data: {
      scraper_id: params.scraperId,
      run_id: params.runId || null,
      fingerprint: JSON.stringify(fingerprint),
      html_sample: htmlSample,
      active_version: params.activeVersion,
      record_count: params.recordCount,
      data_quality: params.dataQuality,
      is_baseline: Boolean(params.isBaseline),
    },
  });

  // Retention policy: keep latest MAX_SNAPSHOTS_PER_SCRAPER non-baseline snapshots
  const oldSnapshots = await prisma.pageSnapshot.findMany({
    where: { scraper_id: params.scraperId, is_baseline: false },
    orderBy: { captured_at: 'desc' },
    skip: MAX_SNAPSHOTS_PER_SCRAPER,
    select: { id: true },
  });

  if (oldSnapshots.length > 0) {
    await prisma.pageSnapshot.deleteMany({
      where: { id: { in: oldSnapshots.map(s => s.id) } },
    });
  }

  return snapshot;
}

export async function getBaselineSnapshot(scraperId: string) {
  return prisma.pageSnapshot.findFirst({
    where: { scraper_id: scraperId, is_baseline: true },
    orderBy: { captured_at: 'desc' },
  });
}
