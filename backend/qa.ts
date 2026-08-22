import { config } from 'dotenv';
config({ path: 'E:/VS_CODE/nvidia/backend/.env' });
import { fetchHTML, normalizeHTML } from './src/services/brightData';
import { generateExtractionPlan } from './src/services/aiPlanner';
import { executeExtractionPlan } from './src/services/cheerioExtractor';

async function testWebsite(url: string, instruction: string) {
    console.log(`\n\n--- TESTING ${url} ---`);
    try {
        console.log("Fetching HTML...");
        const html = await fetchHTML(url);
        console.log(`HTML Fetched. length: ${html.length}`);
        
        console.log("Normalizing...");
        const normalized = normalizeHTML(html);
        console.log(`Normalized length: ${normalized.length}`);
        
        console.log("Generating Extraction Plan with Gemini...");
        const plan = await generateExtractionPlan(normalized, instruction);
        console.log(`Plan: ${JSON.stringify(plan, null, 2)}`);
        
        console.log("Extracting...");
        const results = executeExtractionPlan(html, plan, url);
        console.log(`Extracted ${results.length} records.`);
        console.log("Sample records (up to 3):");
        console.log(JSON.stringify(results.slice(0, 3), null, 2));
    } catch(e: any) {
        console.log(`TEST FAILED: ${e.message}`);
    }
}

async function run() {
    await testWebsite("https://news.ycombinator.com/", "Extract the article title, author, points, article URL and Hacker News discussion URL.");
    await testWebsite("https://books.toscrape.com/", "Extract book title, price, availability, rating and product URL.");
    await testWebsite("https://quotes.toscrape.com/", "Extract quotes, authors and tags.");
}

run();
