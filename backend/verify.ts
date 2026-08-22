const http = require('http');

http.get('http://localhost:3000/api/scrapers/diagnostic/env', (res) => {
    let data = '';
    res.on('data', (chunk) => { data += chunk; });
    res.on('end', () => {
        const result = JSON.parse(data);
        console.log("==================================================");
        console.log("FINAL REPORT: DIAGNOSTIC");
        console.log("==================================================");
        for (const [key, value] of Object.entries(result)) {
            console.log(`${key}: ${value}`);
        }
        console.log("==================================================");
    });
}).on("error", (err) => {
    console.log("Error: " + err.message);
});
