const axios = require('axios');

async function delay(ms) {
    return new Promise(r => setTimeout(r, ms));
}

async function runAudit() {
    console.log("=== STARTING QA AUDIT ===\n");
    
    // TEST 1: Hacker News
    console.log("--- TEST 1: Hacker News ---");
    let hnScraper = await axios.post('http://localhost:3000/api/scrapers', {
        url: 'https://news.ycombinator.com/',
        extraction_prompt: 'Extract article rank, title, URL, points and author.'
    });
    console.log(`Created HN Scraper ID: ${hnScraper.data.id}`);
    
    let hnRun = await axios.post(`http://localhost:3000/api/scrapers/${hnScraper.data.id}/run`, { isDemoFailure: false });
    console.log(`HN Run Status: ${hnRun.data.run.status}`);
    console.log(`HN Records Extracted: ${hnRun.data.run.record_count}`);
    console.log(`HN First Item: ${JSON.stringify(hnRun.data.data[0])}`);
    
    // TEST 2: Quotes
    console.log("\n--- TEST 2: Quotes ---");
    let quotesScraper = await axios.post('http://localhost:3000/api/scrapers', {
        url: 'https://quotes.toscrape.com/',
        extraction_prompt: 'Extract quote text, author and tags.'
    });
    let quotesRun = await axios.post(`http://localhost:3000/api/scrapers/${quotesScraper.data.id}/run`, { isDemoFailure: false });
    console.log(`Quotes Run Status: ${quotesRun.data.run.status}`);
    console.log(`Quotes Records Extracted: ${quotesRun.data.run.record_count}`);
    console.log(`Quotes First Item: ${JSON.stringify(quotesRun.data.data[0])}`);
    
    // TEST 3: Books
    console.log("\n--- TEST 3: Books ---");
    let booksScraper = await axios.post('http://localhost:3000/api/scrapers', {
        url: 'https://books.toscrape.com/',
        extraction_prompt: 'Extract book title, price, availability and rating.'
    });
    let booksRun = await axios.post(`http://localhost:3000/api/scrapers/${booksScraper.data.id}/run`, { isDemoFailure: false });
    console.log(`Books Run Status: ${booksRun.data.run.status}`);
    console.log(`Books Records Extracted: ${booksRun.data.run.record_count}`);
    console.log(`Books First Item: ${JSON.stringify(booksRun.data.data[0])}`);
    
    // TEST 4: Empty Prompt
    console.log("\n--- TEST 4: Empty Prompt Inference ---");
    let emptyScraper = await axios.post('http://localhost:3000/api/scrapers', {
        url: 'https://news.ycombinator.com/',
        extraction_prompt: ''
    });
    let emptyRun = await axios.post(`http://localhost:3000/api/scrapers/${emptyScraper.data.id}/run`, { isDemoFailure: false });
    console.log(`Empty Prompt Run Status: ${emptyRun.data.run.status}`);
    console.log(`Empty Prompt First Item keys: ${Object.keys(emptyRun.data.data[0] || {})}`);
    
    // TEST 5: Healing Loop
    console.log("\n--- TEST 5: Healing Loop ---");
    try {
        let simFail = await axios.post(`http://localhost:3000/api/scrapers/${hnScraper.data.id}/run`, { isDemoFailure: true });
    } catch (e) {
        let failRun = e.response.data.run;
        console.log(`Simulated Failure Status: ${failRun.status}`);
        console.log(`Validation Errors: ${failRun.validation_errors}`);
        
        let healReq = await axios.post(`http://localhost:3000/api/scrapers/${hnScraper.data.id}/heal`, { runId: failRun.id });
        console.log(`Heal triggered: ${healReq.data.message}`);
        
        console.log("Waiting for healing to complete...");
        await delay(12000);
        
        let repairs = await axios.get(`http://localhost:3000/api/scrapers/${hnScraper.data.id}/repairs`);
        if (repairs.data.length > 0) {
            console.log(`AI Diagnosis: ${repairs.data[0].diagnosis}`);
            console.log(`AI Repair Strategy: ${repairs.data[0].repair_strategy}`);
        }
        
        let healedScraper = await axios.get(`http://localhost:3000/api/scrapers/${hnScraper.data.id}`);
        console.log(`Final Scraper Status: ${healedScraper.data.status}`);
    }
    
    // TEST 6: SSRF Security
    console.log("\n--- TEST 6: SSRF Security ---");
    try {
        await axios.post('http://localhost:3000/api/scrapers', { url: 'http://localhost:8080' });
        console.log("Localhost: Allowed (FAIL)");
    } catch (e) {
        console.log(`Localhost blocked: ${e.response.data.error}`);
    }
    try {
        await axios.post('http://localhost:3000/api/scrapers', { url: 'file:///etc/passwd' });
        console.log("File protocol: Allowed (FAIL)");
    } catch (e) {
        console.log(`File protocol blocked: ${e.response.data.error}`);
    }

    console.log("\n=== AUDIT COMPLETE ===");
}

runAudit().catch(console.error);
