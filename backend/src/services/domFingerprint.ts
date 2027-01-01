import { load } from 'cheerio';

export interface DomFingerprint {
  classes: string[];
  ids: string[];
  tagCounts: Record<string, number>;
  parentChildPairs: string[];
  maxDepth: number;
  containerCandidates: Array<{ selector: string; count: number; childTags: string[] }>;
}

export function generateDomFingerprint(html: string): DomFingerprint {
  const $ = load(html || '');
  const classesSet = new Set<string>();
  const idsSet = new Set<string>();
  const tagCounts: Record<string, number> = {};
  const parentChildSet = new Set<string>();
  let maxDepth = 0;

  // Remove script/style/noscript to ignore irrelevant dynamic noise
  $('script, style, noscript, svg').remove();

  const walk = (el: any, depth: number) => {
    if (depth > maxDepth) maxDepth = depth;
    const tag = el.tagName?.toLowerCase();
    if (!tag) return;

    tagCounts[tag] = (tagCounts[tag] || 0) + 1;

    const cls = $(el).attr('class');
    if (cls) {
      cls.split(/\s+/).filter(Boolean).slice(0, 5).forEach(c => classesSet.add(c));
    }
    const id = $(el).attr('id');
    if (id && !/\d{5,}/.test(id)) {
      idsSet.add(id);
    }

    const parentTag = el.parent?.tagName?.toLowerCase();
    if (parentTag) {
      parentChildSet.add(`${parentTag}>${tag}`);
    }

    $(el).children().each((_, child) => walk(child, depth + 1));
  };

  $('body').children().each((_, el) => walk(el, 1));

  // Discover repeating container candidates (elements with same class appearing >= 2 times)
  const classFreq: Record<string, number> = {};
  $('[class]').each((_, el) => {
    const cls = ($(el).attr('class') || '').trim().split(/\s+/)[0];
    if (cls) classFreq[cls] = (classFreq[cls] || 0) + 1;
  });

  const containerCandidates = Object.entries(classFreq)
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([cls, count]) => {
      const first = $(`.${cls}`).first();
      const childTags = first.children().map((_, c) => c.tagName?.toLowerCase()).get().filter(Boolean);
      return { selector: `.${cls}`, count, childTags: Array.from(new Set(childTags)) };
    });

  return {
    classes: Array.from(classesSet).slice(0, 100),
    ids: Array.from(idsSet).slice(0, 50),
    tagCounts,
    parentChildPairs: Array.from(parentChildSet).slice(0, 100),
    maxDepth,
    containerCandidates,
  };
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

export function computeStructuralSimilarity(a: DomFingerprint, b: DomFingerprint): number {
  const classSim = jaccard(a.classes, b.classes);
  const idSim = jaccard(a.ids, b.ids);
  const pairSim = jaccard(a.parentChildPairs, b.parentChildPairs);
  const depthSim = 1 - Math.min(1, Math.abs(a.maxDepth - b.maxDepth) / Math.max(1, a.maxDepth, b.maxDepth));

  const score = classSim * 0.35 + idSim * 0.15 + pairSim * 0.35 + depthSim * 0.15;
  return Math.round(score * 100) / 100;
}
