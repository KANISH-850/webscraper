const axios = require('axios');

async function test() {
    try {
        const res = await axios.post('https://api.brightdata.com/dca/trigger_immediate?collector=c_mt2imrbm11dr0r7fbj', 
        [{ url: 'https://example.com' }], 
        {
            headers: {
                'Authorization': 'Bearer ae82ff8c-ecaf-4ef5-ac20-082c2ae90f58',
                'Content-Type': 'application/json'
            }
        });
        console.log("Success (length):", JSON.stringify(res.data).length);
        console.log("Success preview:", JSON.stringify(res.data).substring(0, 500));
    } catch(e) {
        console.log("Error:", e.response ? JSON.stringify(e.response.data) : e.message);
    }
}
test();
