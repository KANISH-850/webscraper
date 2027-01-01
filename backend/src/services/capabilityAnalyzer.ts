import { load } from 'cheerio';

export interface WebsiteCapabilityProfile {
  staticHtmlAvailable: boolean;
  hasJsonLd: boolean;
  hasOpenGraph: boolean;
  requiresJsRendering: boolean;
  hasExpectedContainer: boolean;
  recommendedMethod: 'STRUCTURED_DATA' | 'DIRECT_HTTP' | 'BROWSER' | 'BRIGHT_DATA';
}

export function analyzeWebsiteCapabilities(
  html: string,
  expectedContainerSelector?: string
): WebsiteCapabilityProfile {
  const $ = load(html || '');
  const bodyText = $('body').text().trim();
  const staticHtmlAvailable = bodyText.length > 50;
  const hasJsonLd = $('script[type="application/ld+json"]').length > 0;
  const hasOpenGraph = $('meta[property^="og:"]').length > 0;
  const hasExpectedContainer = expectedContainerSelector
    ? $(expectedContainerSelector).length > 0
    : false;

  // Heuristic for SPA / JS-rendered shells
  const hasSpaRoot = $('#root, #app, #__next').length > 0 && bodyText.length < 100;
  const requiresJsRendering = !staticHtmlAvailable || hasSpaRoot;

  let recommendedMethod: WebsiteCapabilityProfile['recommendedMethod'] = 'DIRECT_HTTP';
  if (hasJsonLd && !hasExpectedContainer) {
    recommendedMethod = 'STRUCTURED_DATA';
  } else if (requiresJsRendering) {
    recommendedMethod = 'BROWSER';
  } else {
    recommendedMethod = 'DIRECT_HTTP';
  }

  return {
    staticHtmlAvailable,
    hasJsonLd,
    hasOpenGraph,
    requiresJsRendering,
    hasExpectedContainer,
    recommendedMethod,
  };
}
