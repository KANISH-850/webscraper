import axios from 'axios';
import { load } from 'cheerio';



export async function fetchWithBrightData(url: string): Promise<{ html: string, method: string }> {
    const BRIGHT_DATA_API_KEY = process.env.BRIGHT_DATA_API_KEY;
    const BRIGHT_DATA_COLLECTOR_ID = process.env.BRIGHT_DATA_COLLECTOR_ID;
    const ALLOW_FALLBACK = process.env.SCRAPER_ALLOW_DIRECT_FALLBACK === 'true';

    const hasBrightDataConfig = BRIGHT_DATA_API_KEY && BRIGHT_DATA_COLLECTOR_ID;

    if (!hasBrightDataConfig) {
        if (ALLOW_FALLBACK) {
            console.warn(`[BrightData] Missing config, falling back to direct HTTP for: ${url}`);
            return await fetchDirect(url);
        }
        throw new Error("MISSING_PROVIDER_CREDENTIALS: Live scraping is unavailable because Bright Data is not fully configured (API_KEY, COLLECTOR_ID).");
    }
    
    console.log(`[BrightData] Triggering Web Scraper API (Collector: ${BRIGHT_DATA_COLLECTOR_ID}) for: ${url}`);
    
    try {
        // 1. Trigger API
        let triggerRes;
        try {
            triggerRes = await axios.post(
                `https://api.brightdata.com/dca/trigger?collector=${BRIGHT_DATA_COLLECTOR_ID}&queue_next=1`,
                [{ url }],
                {
                    headers: {
                        'Authorization': `Bearer ${BRIGHT_DATA_API_KEY}`,
                        'Content-Type': 'application/json'
                    }
                }
            );
        } catch (err: any) {
             throw new Error(`BRIGHT_DATA_TRIGGER_FAILED: Could not trigger collector. ${err.response ? JSON.stringify(err.response.data) : err.message}`);
        }
        
        const collectionId = triggerRes.data.collection_id;
        if (!collectionId) {
            throw new Error("BRIGHT_DATA_TRIGGER_FAILED: Failed to receive collection_id from Bright Data.");
        }
        
        console.log(`[BrightData] Job triggered successfully. Collection ID: ${collectionId}. Polling for results...`);
        
        // 2. Poll for results
        let finalData = null;
        for (let i = 0; i < 24; i++) { // Poll 24 times (up to 120 seconds)
            await new Promise(r => setTimeout(r, 5000));
            
            const statusRes = await axios.get(`https://api.brightdata.com/dca/dataset?id=${collectionId}`, {
                headers: {
                    'Authorization': `Bearer ${BRIGHT_DATA_API_KEY}`
                }
            });
            
            if (statusRes.data && (statusRes.data.status === 'collecting' || statusRes.data.status === 'building')) {
                console.log(`[BrightData] Still collecting/building (${(i+1)*5}s)...`);
                continue;
            }
            
            finalData = statusRes.data;
            break;
        }
        
        if (!finalData) {
            throw new Error("BRIGHT_DATA_POLL_TIMEOUT: Timeout waiting for Bright Data Web Scraper API.");
        }
        
        // 3. Extract HTML from response
        const extractHtmlFromResponse = (data: any): string | null => {
            if (!data) return null;
            if (typeof data === 'string') {
                if (data.trim().startsWith('<')) return data;
                return null;
            }
            if (Array.isArray(data)) {
                for (const item of data) {
                    const found = extractHtmlFromResponse(item);
                    if (found) return found;
                }
                return null;
            }
            if (typeof data === 'object') {
                if (data.html && typeof data.html === 'string') return data.html;
                if (data.content && typeof data.content === 'string') return data.content;
                if (data.body && typeof data.body === 'string') return data.body;
                if (data.raw_html && typeof data.raw_html === 'string') return data.raw_html;
                
                for (const key in data) {
                    const found = extractHtmlFromResponse(data[key]);
                    if (found) return found;
                }
            }
            return null;
        }

        const html = extractHtmlFromResponse(finalData);
        
        if (!html || typeof html !== 'string') {
            const sample = JSON.stringify(finalData).substring(0, 500);
            console.error(`[BrightData] Invalid payload structure:`, sample);
            
            if (sample.includes('"quotes":') || sample.includes('"product_page_url":')) {
                throw new Error("BRIGHT_DATA_COLLECTOR_NOT_GENERIC: The configured Bright Data collector is returning website-specific structured data (e.g., 'quotes') instead of generic webpage content. You must configure your collector to return raw HTML.");
            }
            throw new Error("BRIGHT_DATA_EMPTY_CONTENT: The Bright Data collector completed, but no 'html' or 'content' field was found in the response. Check your Collector code.");
        }

        console.log(`[BrightData] Successfully retrieved data (${html.length} bytes) via Web Scraper API`);
        return { html, method: 'BRIGHT_DATA_WEB_SCRAPER_API' };
        
    } catch (e: any) {
        console.error(`[BrightData] Web Scraper API error: ${e.message}`);
        if (ALLOW_FALLBACK) {
             console.warn(`[BrightData] API request failed, falling back to direct HTTP for: ${url}`);
             return await fetchDirect(url);
        }
        // Do not wrap errors we generated explicitly
        if (e.message.startsWith('MISSING_PROVIDER_CREDENTIALS') || 
            e.message.startsWith('BRIGHT_DATA_TRIGGER_FAILED') || 
            e.message.startsWith('BRIGHT_DATA_POLL_TIMEOUT') || 
            e.message.startsWith('BRIGHT_DATA_EMPTY_CONTENT')) {
            throw e;
        }
        
        throw new Error(`BRIGHT_DATA_REQUEST_FAILED: Extraction failed: ${e.message}`);
    }
}

async function fetchDirect(url: string): Promise<{ html: string, method: string }> {
    try {
        const res = await axios.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            },
            timeout: 30000
        });
        
        const html = res.data;
        if (!html || typeof html !== 'string') {
             throw new Error("NO_CONTENT_FOUND: Empty or non-string response from target URL.");
        }
        
        return { html, method: 'DIRECT_HTTP_FALLBACK' };
    } catch(e: any) {
        throw new Error(`WEBSITE_UNREACHABLE: Direct fallback extraction failed: ${e.message}`);
    }
}

/**
 * Prepares HTML for the AI Planner by aggressively removing noise, 
 * deduplicating repeated structural elements, and enforcing token limits.
 */
export function prepareHtmlForAI(html: string): string {
    const MAX_CHARS = parseInt(process.env.AI_MAX_INPUT_CHARS || '12000', 10);
    const $ = load(html);
    
    // 1. Aggressively remove non-content and layout noise
    $('script, style, noscript, svg, iframe, canvas, nav, footer, header, aside, form, meta, link, base').remove();
    
    // 2. Clean attributes to save tokens
    $('*').each((i, el) => {
        if (el.type === 'tag') {
            const attrs = Object.keys(el.attribs);
            for (const attr of attrs) {
                if (!['class', 'id', 'href', 'src', 'alt'].includes(attr)) {
                    $(el).removeAttr(attr);
                }
            }
            
            // Clean up overly verbose tailwind classes to save space but keep structure
            if (el.attribs.class) {
                const cleanClass = el.attribs.class
                    .split(/\s+/)
                    .filter(c => !c.includes(':') && c.length < 20) // remove hover:, focus:, md: and very long generated hashes
                    .join(' ');
                if (cleanClass) {
                    $(el).attr('class', cleanClass);
                } else {
                    $(el).removeAttr('class');
                }
            }
        }
    });

    // 3. Structural Sibling Reduction
    // For AI to generate a CSS selector, it only needs to see 2-3 examples of a repeated structure (like list items or table rows).
    // We will slice siblings that share the same tag and class signature.
    
    const signatureCount: Record<string, number> = {};
    
    $('*').each((i, el) => {
        if (el.type === 'tag' && el.parent && el.parent.type === 'tag') {
            const parentId = $(el.parent).attr('id') || 'noid';
            const parentClass = $(el.parent).attr('class') || 'noclass';
            const sig = `${el.parent.name}.${parentId}.${parentClass} > ${el.name}.${el.attribs.class || 'noclass'}`;
            
            signatureCount[sig] = (signatureCount[sig] || 0) + 1;
            
            // If we've already seen 3 of this exact element type under this exact parent, remove the rest
            if (signatureCount[sig] > 3) {
                $(el).remove();
            }
        }
    });
    
    // 4. Remove empty elements that don't contain text or useful child nodes
    let removedEmpty = true;
    while(removedEmpty) {
       removedEmpty = false;
       $('*').each((i, el) => {
           if (el.type === 'tag' && !['img', 'br', 'hr', 'input'].includes(el.name)) {
               if ($(el).text().trim().length === 0 && $(el).children().length === 0) {
                   $(el).remove();
                   removedEmpty = true;
               }
           }
       });
    }

    let finalHtml = $('body').html() || html;
    
    // 5. Final fallback truncation to strictly respect the token limit safely
    if (finalHtml.length > MAX_CHARS) {
        console.warn(`[DOM Compression] HTML still too large (${finalHtml.length} chars). Truncating to ${MAX_CHARS}...`);
        finalHtml = finalHtml.substring(0, MAX_CHARS) + "\n<!-- TRUNCATED DUE TO TOKEN LIMITS -->";
    }

    return finalHtml;
}
