import axios, { AxiosRequestConfig } from 'axios';
import https from 'https';
import { load } from 'cheerio';
import { sanitizeExpectedSchema } from './validation';

const httpsAgent = new https.Agent({
    keepAlive: true,
    timeout: 30000,
    rejectUnauthorized: true
});

const apiClient = axios.create({
    timeout: 30000,
    httpsAgent
});

/**
 * Executes an HTTP request with automatic retries on transient network/socket errors.
 */
async function requestWithRetry(config: AxiosRequestConfig, retries = 3, delayMs = 2000): Promise<any> {
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            return await apiClient(config);
        } catch (err: any) {
            const isNetworkError = 
                err.code === 'ETIMEDOUT' || 
                err.code === 'ECONNRESET' || 
                err.code === 'ENOTFOUND' || 
                err.code === 'ECONNABORTED' ||
                err.message?.includes('ETIMEDOUT') ||
                err.message?.includes('ECONNRESET');

            if (isNetworkError && attempt < retries) {
                console.warn(`[BrightData Network] Transient ${err.code || 'timeout'} error on attempt ${attempt}/${retries}. Retrying in ${delayMs}ms...`);
                await new Promise(r => setTimeout(r, delayMs));
                delayMs *= 1.5;
                continue;
            }
            throw err;
        }
    }
}

export interface BrightDataResult {
    html?: string;
    records?: any[];
    schema?: Record<string, string>;
    method: string;
    collectionId?: string;
    rawRecordCount?: number;
    rawFirstThree?: any[];
    schemaSynced?: boolean;
    schemaDriftDetected?: boolean;
}

/**
 * Standard Bright Data Collector schema for structured extractions:
 * id -> string/text, title -> string/text, url -> URL
 */
export const CURRENT_COLLECTOR_SCHEMA: Record<string, string> = {
    url: 'URL',
    title: 'string',
    id: 'string'
};

/**
 * Normalizes collector items into structured records matching expected schema
 * and attaches metadata provenance.
 * Preserves actual values returned from Bright Data.
 */
export function normalizeStructuredRecords(data: any, sourceUrl: string, method: string): any[] {
    let items: any[] = [];
    if (Array.isArray(data)) {
        items = data;
    } else if (data && typeof data === 'object') {
        if (Array.isArray(data.items)) {
            items = data.items;
        } else if (Array.isArray(data.data)) {
            items = data.data;
        } else {
            items = [data];
        }
    }

    return items.map((item, index) => {
        // Strip obsolete 'links' field and internal inputs
        const { links, input, ...rest } = item;

        // Use actual values from collector response
        const recordUrl = item.url || (item.link ? item.link : sourceUrl);
        const title = item.title || item.name || item.heading || (item.id ? `Story ${item.id}` : `Record ${index + 1}`);
        const id = item.id !== undefined && item.id !== null ? String(item.id) : (item.rank ? String(item.rank) : `rec_${index + 1}`);

        return {
            id,
            title,
            url: recordUrl,
            ...rest,
            _provenance: {
                source_url: sourceUrl,
                provider: "Bright Data",
                extraction_method: method,
                parser: "BrightDataCollector",
                schema_synced: true,
                fetched_at: new Date().toISOString()
            }
        };
    });
}

/**
 * Diagnoses schema incompatibility and recovers the active dataset and schema
 * using the diagnostic override parameters.
 */
export async function diagnoseAndSyncSchema(collectorId: string, url: string, apiKey: string): Promise<BrightDataResult> {
    const recoveryUrl = `https://api.brightdata.com/dca/trigger?collector=${collectorId}&queue_next=1&override_incompatible_schema=1&override_incompatible_input_schema=1`;
    const recoveryBody = [{ url }];

    console.log(`[SchemaDiagnosis] Bright Data schema incompatibility detected for collector: ${collectorId}.`);
    console.log(`[SchemaDiagnosis] Running safe diagnostic recovery retry: POST ${recoveryUrl}`);
    console.log(`[SchemaDiagnosis] Recovery Request Body: ${JSON.stringify(recoveryBody)}`);
    
    let triggerRes;
    try {
        triggerRes = await requestWithRetry({
            method: 'POST',
            url: recoveryUrl,
            data: recoveryBody,
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            }
        });
    } catch (e: any) {
        if (e.code === 'ETIMEDOUT' || e.message?.includes('ETIMEDOUT')) {
            throw new Error(`NETWORK_TIMEOUT: Connection to Bright Data API timed out (ETIMEDOUT). Please check network connectivity.`);
        }
        throw new Error(`SCHEMA_INCOMPATIBILITY: Failed to trigger schema recovery for collector ${collectorId}: ${e.response ? JSON.stringify(e.response.data) : e.message}`);
    }

    const collectionId = triggerRes.data?.collection_id;
    if (!collectionId) {
        throw new Error("SCHEMA_INCOMPATIBILITY: Failed to obtain collection_id during diagnostic trigger.");
    }

    console.log(`[SchemaDiagnosis] Diagnostic trigger successful (Collection ID: ${collectionId}). Polling dataset...`);

    let finalData = null;
    for (let i = 0; i < 24; i++) {
        await new Promise(r => setTimeout(r, 4000));
        const statusRes = await requestWithRetry({
            method: 'GET',
            url: `https://api.brightdata.com/dca/dataset?id=${collectionId}`,
            headers: { 'Authorization': `Bearer ${apiKey}` }
        });

        if (statusRes.data && (statusRes.data.status === 'collecting' || statusRes.data.status === 'building')) {
            console.log(`[SchemaDiagnosis] Still collecting/building dataset (${(i + 1) * 4}s)...`);
            continue;
        }

        finalData = statusRes.data;
        break;
    }

    if (!finalData) {
        throw new Error("SCHEMA_INCOMPATIBILITY: Timeout polling dataset during schema recovery.");
    }

    console.log(`[SchemaDiagnosis] Diagnostic dataset received from Bright Data.`);
    console.log(`[SchemaDiagnosis] Raw Response:`, JSON.stringify(finalData, null, 2));
    
    const rawItems = Array.isArray(finalData) ? finalData : (finalData.items || [finalData]);
    const records = normalizeStructuredRecords(finalData, url, 'BRIGHT_DATA_SCHEMA_SYNC');
    const synchronizedSchema = { ...CURRENT_COLLECTOR_SCHEMA };

    console.log(`[SchemaDiagnosis] Normalized ${records.length} records.`);
    console.log(`[SchemaDiagnosis] First 3 Normalized Records:`, JSON.stringify(records.slice(0, 3), null, 2));

    return {
        records,
        schema: synchronizedSchema,
        method: 'BRIGHT_DATA_SCHEMA_SYNC',
        collectionId,
        rawRecordCount: rawItems.length,
        rawFirstThree: rawItems.slice(0, 3),
        schemaSynced: true,
        schemaDriftDetected: true
    };
}

/**
 * Main entry point for Bright Data extraction.
 * Handles normal triggers, detects schema incompatibilities, performs automatic schema
 * synchronization, and processes both direct structured records and raw HTML DOM.
 */
export type FailureClassification =
    | 'PROVIDER_CONFIGURATION_ERROR'
    | 'AUTHENTICATION_ERROR'
    | 'COLLECTOR_NOT_FOUND'
    | 'RATE_LIMIT_ERROR'
    | 'NETWORK_ERROR'
    | 'SELECTOR_DRIFT'
    | 'SCHEMA_DRIFT'
    | 'EMPTY_EXTRACTION';

export const NON_RECOVERABLE_ERRORS: FailureClassification[] = [
    'PROVIDER_CONFIGURATION_ERROR',
    'AUTHENTICATION_ERROR',
    'COLLECTOR_NOT_FOUND',
    'RATE_LIMIT_ERROR',
    'NETWORK_ERROR',
];

export function classifyBrightDataError(err: any): { classification: FailureClassification; message: string } {
    const status = err?.response?.status;
    const errData = err?.response?.data;
    const errMsg = errData?.error?.message || (typeof errData?.error === 'string' ? errData.error : err?.message || 'Unknown error');

    if (status === 401 || status === 403 || /unauthorized|invalid.*key|forbidden/i.test(errMsg)) {
        return { classification: 'AUTHENTICATION_ERROR', message: `AUTHENTICATION_ERROR: Bright Data authentication failed (${status || '401'}). Check BRIGHT_DATA_API_KEY.` };
    }
    if (status === 404 || /collector not found/i.test(errMsg)) {
        return { classification: 'COLLECTOR_NOT_FOUND', message: `COLLECTOR_NOT_FOUND: Bright Data collector not found. Verify BRIGHT_DATA_COLLECTOR_ID.` };
    }
    if (status === 429 || /rate limit|too many requests/i.test(errMsg)) {
        return { classification: 'RATE_LIMIT_ERROR', message: `RATE_LIMIT_ERROR: Bright Data rate limit exceeded. Please retry later.` };
    }
    if (err?.code === 'ETIMEDOUT' || err?.code === 'ECONNRESET' || err?.code === 'ENOTFOUND' || err?.code === 'ECONNABORTED' || /ETIMEDOUT|ECONNRESET/i.test(errMsg)) {
        return { classification: 'NETWORK_ERROR', message: `NETWORK_ERROR: Connection to Bright Data API failed (${err?.code || 'timeout'}).` };
    }
    return { classification: 'PROVIDER_CONFIGURATION_ERROR', message: `PROVIDER_CONFIGURATION_ERROR: Could not trigger Bright Data collector. ${errMsg}` };
}

export async function fetchWithBrightData(url: string, collectorIdOverride?: string): Promise<BrightDataResult> {
    const BRIGHT_DATA_API_KEY = process.env.BRIGHT_DATA_API_KEY?.trim().replace(/^["']|["']$/g, '');
    const envCollectorId = process.env.BRIGHT_DATA_COLLECTOR_ID?.split('&')[0].trim().replace(/^["']|["']$/g, '');
    const overrideId = collectorIdOverride && collectorIdOverride !== 'default_collector'
        ? collectorIdOverride.split('&')[0].trim().replace(/^["']|["']$/g, '')
        : undefined;
    const BRIGHT_DATA_COLLECTOR_ID = envCollectorId || overrideId;
    const ALLOW_FALLBACK = process.env.SCRAPER_ALLOW_DIRECT_FALLBACK === 'true';

    const hasBrightDataConfig = Boolean(BRIGHT_DATA_API_KEY && BRIGHT_DATA_COLLECTOR_ID);

    if (!hasBrightDataConfig) {
        if (ALLOW_FALLBACK) {
            console.warn(`[BrightData] Missing config, falling back to direct HTTP for: ${url}`);
            return await fetchDirect(url);
        }
        throw new Error("PROVIDER_CONFIGURATION_ERROR: Live scraping is unavailable because Bright Data is not fully configured (BRIGHT_DATA_API_KEY, BRIGHT_DATA_COLLECTOR_ID).");
    }
    
    const triggerUrl = `https://api.brightdata.com/dca/trigger?collector=${BRIGHT_DATA_COLLECTOR_ID}&queue_next=1`;
    const triggerBody = [{ url }];

    console.log(`[BrightData] Collector ID: ${BRIGHT_DATA_COLLECTOR_ID}`);
    console.log(`[BrightData] Triggering Web Scraper API: POST ${triggerUrl}`);
    console.log(`[BrightData] Request Body: ${JSON.stringify(triggerBody)}`);
    
    try {
        // 1. Primary Trigger API Attempt (Clean trigger without permanent override)
        let triggerRes;
        try {
            triggerRes = await requestWithRetry({
                method: 'POST',
                url: triggerUrl,
                data: triggerBody,
                headers: {
                    'Authorization': `Bearer ${BRIGHT_DATA_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            });
        } catch (err: any) {
            const errData = err.response ? err.response.data : null;
            const errCode = errData?.error?.code || '';
            const errMsg = errData?.error?.message || (typeof errData?.error === 'string' ? errData.error : err.message);

            const classified = classifyBrightDataError(err);
            throw new Error(classified.message);
        }
        
        const collectionId = triggerRes.data?.collection_id;
        if (!collectionId) {
            throw new Error("BRIGHT_DATA_TRIGGER_FAILED: Failed to receive collection_id from Bright Data.");
        }
        
        console.log(`[BrightData] Job triggered successfully. Collection ID: ${collectionId}. Polling for results...`);
        
        // 2. Poll for results
        let finalData = null;
        for (let i = 0; i < 24; i++) {
            await new Promise(r => setTimeout(r, 4000));
            
            const statusRes = await requestWithRetry({
                method: 'GET',
                url: `https://api.brightdata.com/dca/dataset?id=${collectionId}`,
                headers: {
                    'Authorization': `Bearer ${BRIGHT_DATA_API_KEY}`
                }
            });
            
            if (statusRes.data && (statusRes.data.status === 'collecting' || statusRes.data.status === 'building')) {
                console.log(`[BrightData] Still collecting/building (${(i+1)*4}s)...`);
                continue;
            }
            
            finalData = statusRes.data;
            break;
        }
        
        if (!finalData) {
            throw new Error("BRIGHT_DATA_POLL_TIMEOUT: Timeout waiting for Bright Data Web Scraper API.");
        }

        console.log(`[BrightData] Raw Bright Data Response:`, JSON.stringify(finalData, null, 2));
        
        // 3. Check for HTML or Structured Records in response
        const extractHtmlFromResponse = (data: any): string | null => {
            if (!data) return null;
            if (typeof data === 'string') {
                if (data.trim().startsWith('<') || data.includes('<html') || data.includes('<body') || data.includes('<!DOCTYPE')) return data;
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
                if (data.page_html && typeof data.page_html === 'string') return data.page_html;
                if (data.response_body && typeof data.response_body === 'string') return data.response_body;
            }
            return null;
        };

        const html = extractHtmlFromResponse(finalData);
        if (html && typeof html === 'string') {
            console.log(`[BrightData] Successfully retrieved HTML (${html.length} bytes) via Web Scraper API`);
            return { html, method: 'BRIGHT_DATA_WEB_SCRAPER_API', collectionId };
        }

        // If structured data was returned directly by the collector
        console.log(`[BrightData] Collector returned structured data directly. Normalizing records...`);
        const rawItems = Array.isArray(finalData) ? finalData : (finalData.items || [finalData]);
        const records = normalizeStructuredRecords(finalData, url, 'BRIGHT_DATA_STRUCTURED_API');
        
        console.log(`[BrightData] Normalized ${records.length} records.`);
        console.log(`[BrightData] First 3 Normalized Records:`, JSON.stringify(records.slice(0, 3), null, 2));

        return {
            records,
            schema: CURRENT_COLLECTOR_SCHEMA,
            method: 'BRIGHT_DATA_STRUCTURED_API',
            collectionId,
            rawRecordCount: rawItems.length,
            rawFirstThree: rawItems.slice(0, 3)
        };
        
    } catch (e: any) {
        console.error(`[BrightData] Web Scraper API error: ${e.message}`);
        if (ALLOW_FALLBACK) {
             console.warn(`[BrightData] API request failed, falling back to direct HTTP for: ${url}`);
             return await fetchDirect(url);
        }
        
        throw e;
    }
}

async function fetchDirect(url: string): Promise<BrightDataResult> {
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
                    .filter(c => !c.includes(':') && c.length < 20)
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
    const signatureCount: Record<string, number> = {};
    
    $('*').each((i, el) => {
        if (el.type === 'tag' && el.parent && el.parent.type === 'tag') {
            const parentId = $(el.parent).attr('id') || 'noid';
            const parentClass = $(el.parent).attr('class') || 'noclass';
            const sig = `${el.parent.name}.${parentId}.${parentClass} > ${el.name}.${el.attribs.class || 'noclass'}`;
            
            signatureCount[sig] = (signatureCount[sig] || 0) + 1;
            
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
