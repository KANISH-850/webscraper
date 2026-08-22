const axios = require('axios');
const fs = require('fs');

async function test() {
    const key = process.env.BRIGHT_DATA_API_KEY;
    const collectorId = process.env.BRIGHT_DATA_COLLECTOR_ID;

    if (!key || !collectorId) {
        console.error("Missing BRIGHT_DATA_API_KEY or BRIGHT_DATA_COLLECTOR_ID in environment.");
        return;
    }

    try {
        console.log("Triggering Bright Data Web Scraper API for HN...");
        const res = await axios.post(`https://api.brightdata.com/dca/trigger?collector=${collectorId}&queue_next=1`, 
        [{ url: 'https://news.ycombinator.com/' }], 
        {
            headers: {
                'Authorization': `Bearer ${key}`,
                'Content-Type': 'application/json'
            }
        });
        
        const collection_id = res.data.collection_id;
        console.log("Trigger response Collection ID:", collection_id);
        
        let finalData = null;
        for (let i=0; i<60; i++) {
            console.log(`Polling status... attempt ${i+1}`);
            await new Promise(r => setTimeout(r, 5000));
            
            const res2 = await axios.get(`https://api.brightdata.com/dca/dataset?id=${collection_id}`, {
                headers: { 'Authorization': `Bearer ${key}` }
            });
            
            if (res2.data) {
                console.log(`Current status: ${res2.data.status || 'unknown'}`);
                if (res2.data.status === 'collecting' || res2.data.status === 'building') {
                    continue;
                } else {
                    finalData = res2.data;
                    break;
                }
            }
        }

        if (!finalData) {
            console.error("Polling timeout after 60 attempts.");
            return;
        }

        console.log("Polling result received. Length:", JSON.stringify(finalData).length);

        const extractHtmlFromResponse = (data, path = "") => {
            if (!data) return null;
            if (typeof data === 'string') {
                if (data.trim().startsWith('<')) return {html: data, path: path || "root"};
                return null;
            }
            if (Array.isArray(data)) {
                for (let i=0; i<data.length; i++) {
                    const found = extractHtmlFromResponse(data[i], `${path}[${i}]`);
                    if (found) return found;
                }
                return null;
            }
            if (typeof data === 'object') {
                if (data.html && typeof data.html === 'string') return {html: data.html, path: `${path}.html`};
                if (data.content && typeof data.content === 'string') return {html: data.content, path: `${path}.content`};
                if (data.body && typeof data.body === 'string') return {html: data.body, path: `${path}.body`};
                if (data.raw_html && typeof data.raw_html === 'string') return {html: data.raw_html, path: `${path}.raw_html`};
                
                for (const k in data) {
                    const found = extractHtmlFromResponse(data[k], `${path}.${k}`);
                    if (found) return found;
                }
            }
            return null;
        }

        const extracted = extractHtmlFromResponse(finalData);
        
        if (extracted) {
            console.log("Detected content path:", extracted.path);
            console.log("Content length:", extracted.html.length);
            console.log("First 200 chars:", extracted.html.substring(0, 200).replace(/\n/g, ' '));
        } else {
            console.error("No usable HTML content found in response!");
            console.log("Full response sample:", JSON.stringify(finalData).substring(0, 500));
        }
        
    } catch(e) {
        console.log("Error:", e.response ? JSON.stringify(e.response.data) : e.message);
    }
}

require('dotenv').config();
test();
