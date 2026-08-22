import { load } from 'cheerio';
import { ExtractionPlan } from './aiPlanner';

export function executeExtractionPlan(html: string, plan: ExtractionPlan, sourceUrl: string, method: string): any[] {
    console.log(`[cheerioExtractor] Executing plan for ${plan.record_type} on ${sourceUrl}`);
    
    const $ = load(html);
    const results: any[] = [];
    
    const containers = $(plan.container_selector);
    
    if (containers.length === 0) {
        console.warn(`[cheerioExtractor] Warning: No elements found for container_selector: ${plan.container_selector}`);
    }
    
    containers.each((i, el) => {
        const record: any = {};
        const fieldSources: any = {};
        const $el = $(el);
        
        for (const field of plan.fields) {
            const target = $el.find(field.selector);
            
            // Try to extract useful text or attribute
            let value = null;
            if (target.length > 0) {
                if (field.type.toLowerCase() === 'url' || field.name.toLowerCase().includes('url') || field.name.toLowerCase().includes('link')) {
                    value = target.attr('href') || target.text().trim();
                } else if (target.is('img')) {
                    value = target.attr('src');
                } else {
                    value = target.text().trim().replace(/\s+/g, ' '); // collapse whitespace
                }
            }
            
            record[field.name] = value;
            
            // Add provenance source
            fieldSources[field.name] = {
                selector: field.selector,
                source_text: value ? value.substring(0, 100) : null
            };
        }
        
        record._provenance = {
            source_url: sourceUrl,
            provider: "Bright Data",
            extraction_method: method,
            parser: "Cheerio",
            ai_extraction: true,
            fetched_at: new Date().toISOString(),
            field_sources: fieldSources
        };
        
        // Only push if the record isn't completely empty
        const hasData = Object.keys(record).some(k => k !== '_provenance' && record[k] !== null && record[k] !== '');
        if (hasData) {
            results.push(record);
        }
    });
    
    console.log(`[cheerioExtractor] Extracted ${results.length} records.`);
    return results;
}
