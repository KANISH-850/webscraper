import { load } from 'cheerio';

export interface OptimizedContext {
  html: string;
  originalChars: number;
  optimizedChars: number;
  reductionRatio: number;
}

export function optimizeHtmlContext(rawHtml: string, maxChars = 10000): OptimizedContext {
  const originalChars = (rawHtml || '').length;
  const $ = load(rawHtml || '');

  // Strip non-structural noise
  $('script, style, noscript, svg, iframe, link[rel="stylesheet"], meta').remove();
  $('*').each((_, el) => {
    const attribs = (el as any).attribs || {};
    for (const key of Object.keys(attribs)) {
      if (key.startsWith('data-') || key === 'style' || key.startsWith('on')) {
        $(el).removeAttr(key);
      }
    }
  });

  const cleaned = ($('body').html() || $.html() || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  const optimizedChars = cleaned.length;
  const reductionRatio = originalChars > 0 ? Math.round(((originalChars - optimizedChars) / originalChars) * 100) / 100 : 0;

  return { html: cleaned, originalChars, optimizedChars, reductionRatio };
}
