const axios = require('axios');

async function test() {
    try {
        console.log("Triggering...");
        const res = await axios.post('https://api.brightdata.com/dca/trigger?collector=c_mt2imrbm11dr0r7fbj&queue_next=1', 
        [{ url: 'https://example.com' }], 
        {
            headers: {
                'Authorization': 'Bearer ae82ff8c-ecaf-4ef5-ac20-082c2ae90f58',
                'Content-Type': 'application/json'
            }
        });
        const collection_id = res.data.collection_id;
        console.log("Collection ID:", collection_id);
        
        while (true) {
            console.log("Waiting 5 seconds...");
            await new Promise(r => setTimeout(r, 5000));
            
            console.log("Fetching results...");
            const res2 = await axios.get(`https://api.brightdata.com/dca/dataset?id=${collection_id}`, {
                headers: {
                    'Authorization': 'Bearer ae82ff8c-ecaf-4ef5-ac20-082c2ae90f58'
                }
            });
            
            if (res2.data && res2.data.status === 'collecting') {
                console.log("Still collecting...");
            } else {
                console.log("Result (length):", JSON.stringify(res2.data).length);
                console.log("Result sample:", JSON.stringify(res2.data).substring(0, 1000));
                break;
            }
        }
    } catch(e) {
        console.log("Error:", e.response ? JSON.stringify(e.response.data) : e.message);
    }
}
test();
