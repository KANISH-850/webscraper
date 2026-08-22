import fs from 'fs';
import path from 'path';

async function run() {
  const baseUrl = 'http://localhost:3000/api/scrapers';
  
  console.log('1. Creating Scraper...');
  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: 'https://quotes.toscrape.com/',
      name: 'E2E Test Scraper',
      extraction_prompt: 'Extract every quote, author name, author URL, and all associated tags',
      collector_id: 'c_mt2imrbm11dr0r7fbj'
    })
  });
  
  if (!createRes.ok) throw new Error('Create failed: ' + await createRes.text());
  const scraper = await createRes.json();
  console.log('Created Scraper ID:', scraper.id);

  console.log('2. Running Scraper (HEALTHY run)...');
  const runRes = await fetch(`${baseUrl}/${scraper.id}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  if (!runRes.ok) throw new Error('Run failed: ' + await runRes.text());
  const runData = await runRes.json();
  const runId = runData.run.id;
  console.log('Run Response Status:', runData.run.status);
  
  // Wait a bit to ensure async processes complete
  await new Promise(r => setTimeout(r, 4000));
  
  console.log('3. Simulating Failure...');
  const simRes = await fetch(`${baseUrl}/${scraper.id}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isDemoFailure: true })
  });
  if (!simRes.ok) throw new Error('Simulate run failed: ' + await simRes.text());
  const simData = await simRes.json();
  const simRunId = simData.run.id;
  console.log('Simulated Run Status:', simData.run.status);

  // Wait a bit
  await new Promise(r => setTimeout(r, 4000));
  
  console.log('4. Auto-Healing...');
  const healRes = await fetch(`${baseUrl}/${scraper.id}/heal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId: simRunId })
  });
  if (!healRes.ok) throw new Error('Heal failed: ' + await healRes.text());
  const healData = await healRes.json();
  console.log('Heal Response:', JSON.stringify(healData, null, 2));

  // Wait for heal to finish (healing process takes some time due to fake delay in mock AI)
  console.log('Waiting for heal process...');
  await new Promise(r => setTimeout(r, 8000));

  
  console.log('5. Fetching final Scraper details...');
  const detailRes = await fetch(`${baseUrl}/${scraper.id}`);
  const detailData = await detailRes.json();
  console.log('Final Scraper Status:', detailData.status);
  
  console.log('Done!');
}

run().catch(console.error);
