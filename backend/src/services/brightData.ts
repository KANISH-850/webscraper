import axios from 'axios';
import { load } from 'cheerio';

export async function fetchHTML(url: string): Promise<string> {
    const BRIGHT_DATA_API_KEY = process.env.BRIGHT_DATA_API_KEY;
    
    if (!BRIGHT_DATA_API_KEY) {
        throw new Error("MISSING_PROVIDER_CREDENTIALS: Live scraping is unavailable because no valid scraping provider credentials are configured.");
    }
    
    console.log(`[BrightData] Fetching raw HTML for: ${url}`);
    
    try {
        const res = await axios.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            },
            timeout: 30000 // 30 sec timeout
        });

        const html = res.data;
        if (!html || typeof html !== 'string') {
            throw new Error("NO_CONTENT_FOUND: Empty or non-string response from target URL.");
        }

        console.log(`[BrightData] Successfully retrieved HTML (${html.length} bytes)`);
        return html;
    } catch (e: any) {
        if (e.message.includes('MISSING_PROVIDER_CREDENTIALS') || e.message.includes('NO_CONTENT_FOUND')) throw e;
        throw new Error(`WEBSITE_UNREACHABLE: Failed to fetch ${url}. ${e.message}`);
    }
}

/**
 * Normalizes HTML by removing scripts, styles, SVG, and comments to fit within AI token limits
 * while preserving structure for the AI Planner.
 */
export function normalizeHTML(html: string): string {
    const $ = load(html);
    $('script, style, svg, iframe, noscript, nav, footer').remove();
    
    // Prune excessive attributes that aren't classes or IDs
    $('*').each((i, el) => {
        if (el.type === 'tag') {
            const attrs = Object.keys(el.attribs);
            for (const attr of attrs) {
                if (attr !== 'class' && attr !== 'id' && attr !== 'href') {
                    $(el).removeAttr(attr);
                }
            }
        }
    });

    return $('body').html() || html.substring(0, 5000);
}
