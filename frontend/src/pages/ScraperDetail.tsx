import { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { Play, Bug, Database, Code, CheckCircle2, AlertTriangle, AlertCircle, Wrench, RotateCw, ExternalLink, Info } from 'lucide-react';

export const ScraperDetail = () => {
  const { id } = useParams();
  const [scraper, setScraper] = useState<any>(null);
  const [results, setResults] = useState<any[]>([]);
  const [viewMode, setViewMode] = useState<'table' | 'json' | 'provenance'>('table');
  const [isRunning, setIsRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const addLog = (msg: string) => {
    setLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${msg}`]);
  };

  const fetchScraper = async () => {
    try {
      const res = await fetch(`http://localhost:3000/api/scrapers/${id}`);
      const data = await res.json();
      setScraper(data);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (id) {
      fetchScraper();
      fetch(`http://localhost:3000/api/scrapers/${id}/results`)
        .then(res => res.json())
        .then(data => {
          if (data && data.length > 0) {
            try { setResults(JSON.parse(data[0].data)); } catch(e) {}
          }
        });
    }
  }, [id]);

  const handleRun = async (isDemoFailure = false) => {
    setIsRunning(true);
    setResults([]);
    setLogs([]);
    
    addLog(`FETCH_STARTED: Connecting to Bright Data Web Scraper API...`);
    
    if (isDemoFailure) {
       addLog(`DEMO_MODE: Intentionally corrupting extraction plan to trigger schema drift.`);
    }

    try {
      const res = await fetch(`http://localhost:3000/api/scrapers/${id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isDemoFailure })
      });
      const data = await res.json();
      
      if (res.ok) {
        const records = data.data || [];
        const count = records.length;
        const targetName = scraper?.name || 'target';
        addLog(`FETCH_COMPLETED: Retrieved ${targetName} data.`);
        addLog(`EXTRACTION_COMPLETED: Received ${count} records.`);
        addLog(`VALIDATION_STARTED: Validating against expected schema...`);
        
        setResults(records);
        
        if (isDemoFailure) {
           addLog(`VALIDATION_FAILED: Schema drift detected (Missing fields).`);
        } else {
           addLog(`VALIDATION_PASSED: Data structure matches expectations.`);
           addLog(`DATA_RENDERED: ${count} ${targetName} records displayed.`);
        }
      } else {
        addLog(`VALIDATION_FAILED: ${data.error || 'Failed to trigger scraper'} ${data.run?.validation_errors ? `| ${data.run.validation_errors}` : ''}`);
      }
      fetchScraper();
    } catch (e: any) {
      addLog(`ERROR: ${e.message}`);
    } finally {
      setIsRunning(false);
    }
  };

  const handleHeal = async () => {
    if (!scraper?.runs?.[0]) return;
    const runId = scraper.runs[0].id;
    
    setIsRunning(true);
    addLog(`HEALING_STARTED: Sending broken output and HTML to Gemini...`);
    try {
      const res = await fetch(`http://localhost:3000/api/scrapers/${id}/heal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId })
      });
      
      if (res.ok) {
        addLog(`DIAGNOSIS_STARTED: Awaiting AI structural analysis...`);
        
        const interval = setInterval(async () => {
          const checkRes = await fetch(`http://localhost:3000/api/scrapers/${id}`);
          const checkData = await checkRes.json();
          const currentRun = checkData.runs[0];
          
          if (currentRun.status === 'HEALED' || currentRun.status === 'FAILED' || currentRun.status === 'SUCCESS') {
            clearInterval(interval);
            setScraper(checkData);
            setIsRunning(false);
            
            if (currentRun.status === 'HEALED' || currentRun.status === 'SUCCESS') {
              addLog(`DIAGNOSIS_COMPLETED: New selector plan generated.`);
              addLog(`PLAN_UPDATED: Saved to configuration.`);
              addLog(`RETRY_STARTED: Re-scraping with repaired configuration...`);
              addLog(`VALIDATION_PASSED: New data matches expected schema.`);
              addLog(`HEALED: Scraper auto-recovery successful.`);
              
              fetch(`http://localhost:3000/api/scrapers/${id}/results`)
                .then(r => r.json())
                .then(d => {
                  if (d && d.length > 0) setResults(JSON.parse(d[0].data));
                });
            } else {
              addLog(`HEALING_FAILED: Human intervention required.`);
            }
          }
        }, 2000);
      } else {
        const data = await res.json();
        addLog(`HEALING_FAILED: ${data.error}`);
        setIsRunning(false);
      }
    } catch (e: any) {
      addLog(`ERROR: ${e.message}`);
      setIsRunning(false);
    }
  };

  if (!scraper) return <div className="p-8 text-gray-500 flex justify-center items-center h-full"><RotateCw className="animate-spin mr-2" /> Loading...</div>;

  const latestRun = scraper.runs?.[0];
  const nonRecoverableErrors = [
    'PROVIDER_CONFIGURATION_ERROR',
    'AUTHENTICATION_ERROR',
    'COLLECTOR_NOT_FOUND',
    'RATE_LIMIT_ERROR',
    'NETWORK_ERROR',
  ];
  const isNonRecoverableFailure = Boolean(
    latestRun?.validation_errors &&
    nonRecoverableErrors.some(code => latestRun.validation_errors.includes(code))
  );
  const extractionNeverOccurred = latestRun?.status === 'FAILED' && (latestRun?.record_count ?? 0) === 0;

  let statusColor = 'text-gray-500';
  let StatusIcon = AlertCircle;
  if (latestRun?.status === 'HEALTHY' || latestRun?.status === 'SUCCESS') {
    statusColor = 'text-emerald-500';
    StatusIcon = CheckCircle2;
  } else if (latestRun?.status === 'FAILED') {
    statusColor = 'text-red-500';
    StatusIcon = AlertTriangle;
  } else if (latestRun?.status === 'HEALING') {
    statusColor = 'text-amber-500';
    StatusIcon = Bug;
  } else if (latestRun?.status === 'HEALED') {
    statusColor = 'text-emerald-400';
    StatusIcon = CheckCircle2;
  }

  // Exclude _provenance and obsolete fields from the normal data table
  let keys: string[] = [];
  if (results && results.length > 0 && typeof results[0] === 'object') {
     keys = Object.keys(results[0]).filter(k => k !== '_provenance' && k.toLowerCase() !== 'links');
  } else if (scraper.schemas && scraper.schemas.length > 0) {
     try {
       const plan = JSON.parse(scraper.schemas[0].expected_schema);
       if (plan.fields && Array.isArray(plan.fields)) {
         keys = plan.fields.map((f: any) => f.name).filter((k: string) => k !== '_provenance' && k.toLowerCase() !== 'links');
       } else if (typeof plan === 'object') {
         keys = Object.keys(plan).filter(k => k !== '_provenance' && k.toLowerCase() !== 'links');
       }
     } catch(e) {}
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 h-full">
      <div className="col-span-1 space-y-6 flex flex-col h-full overflow-hidden">
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-6 shrink-0">
          <h2 className="text-xl font-bold mb-1">{scraper.name}</h2>
          
          <div className="flex gap-2 items-center mb-6">
             <a href={scraper.url} target="_blank" rel="noreferrer" className="text-blue-400 text-sm hover:underline truncate flex-1 flex items-center gap-1">
                <ExternalLink size={14} /> {scraper.url}
             </a>
          </div>
          
          <div className="space-y-4 text-sm">
            <div className="flex justify-between border-b border-gray-800 pb-2">
              <span className="text-gray-500">Status</span>
              <span className={`font-medium flex items-center gap-1 ${statusColor}`}>
                <StatusIcon size={14} /> {latestRun?.status || scraper.status || 'UNKNOWN'}
              </span>
            </div>
            <div className="flex justify-between border-b border-gray-800 pb-2">
              <span className="text-gray-500">Data Quality</span>
              <span className={extractionNeverOccurred ? 'text-gray-400' : (scraper.health_score < 70 ? 'text-red-400' : 'text-emerald-400')}>
                {extractionNeverOccurred ? 'N/A' : `${scraper.health_score || 0}%`}
              </span>
            </div>
            <div className="flex justify-between border-b border-gray-800 pb-2">
              <span className="text-gray-500">Records</span>
              <span>{latestRun?.record_count || 0}</span>
            </div>
            <div className="flex justify-between border-b border-gray-800 pb-2">
              <span className="text-gray-500">Extraction Method</span>
              <span className="text-blue-400">Bright Data + AI Cheerio</span>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-3">
            <button 
              onClick={() => handleRun(false)}
              disabled={isRunning}
              className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg font-medium transition-colors flex items-center justify-center gap-2"
            >
              <Play size={18} /> {isRunning ? 'Running...' : 'Run Scraper'}
            </button>
            <button 
              onClick={() => handleRun(true)}
              disabled={isRunning}
              className="bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-red-400 px-4 py-2 rounded-lg font-medium transition-colors flex items-center justify-center gap-2 border border-red-900/30"
              title="DEMO: Corrupts the schema deliberately to demonstrate the AI repair process."
            >
              <Bug size={18} /> Simulate Website Change
            </button>
            {(latestRun?.status === 'FAILED' || scraper.status === 'FAILED') && !isNonRecoverableFailure && (
              <button 
                onClick={handleHeal}
                disabled={isRunning}
                className="bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg font-medium transition-colors flex items-center justify-center gap-2 animate-pulse shadow-[0_0_15px_rgba(217,119,6,0.5)]"
              >
                <Wrench size={18} /> Auto-Heal Scraper
              </button>
            )}
          </div>
        </div>

        <div className="bg-black border border-gray-800 rounded-xl p-4 flex-1 flex flex-col font-mono text-xs overflow-hidden">
          <div className="text-gray-500 mb-2 font-sans font-medium uppercase tracking-wider text-[10px]">Real-Time Activity Log</div>
          <div className="flex-1 overflow-auto text-green-400 space-y-1 pb-2">
            {logs.map((log, i) => (
              <div key={i}>{log}</div>
            ))}
            {logs.length === 0 && <div className="text-gray-600">Waiting for activity...</div>}
            <div style={{ float:"left", clear: "both" }} />
          </div>
        </div>
      </div>

      <div className="col-span-1 lg:col-span-2 bg-gray-900 border border-gray-800 rounded-xl flex flex-col overflow-hidden h-full">
        <div className="p-4 border-b border-gray-800 flex justify-between items-center bg-gray-950/50 shrink-0 flex-wrap gap-2">
          <h2 className="font-semibold flex items-center gap-2"><Database size={18} /> Live Website Data</h2>
          <div className="flex bg-black rounded-lg p-1 border border-gray-800">
            <button 
              onClick={() => setViewMode('table')}
              className={`px-3 py-1 rounded text-sm font-medium transition-colors ${viewMode === 'table' ? 'bg-gray-800 text-white' : 'text-gray-500'}`}
            >
              Table
            </button>
            <button 
              onClick={() => setViewMode('json')}
              className={`px-3 py-1 rounded text-sm font-medium transition-colors flex items-center gap-1 ${viewMode === 'json' ? 'bg-gray-800 text-white' : 'text-gray-500'}`}
            >
              <Code size={14} /> JSON
            </button>
            <button 
              onClick={() => setViewMode('provenance')}
              className={`px-3 py-1 rounded text-sm font-medium transition-colors flex items-center gap-1 ${viewMode === 'provenance' ? 'bg-gray-800 text-white' : 'text-gray-500'}`}
            >
              <Info size={14} /> View Provenance
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-0">
          {results.length === 0 ? (
            <div className="h-full flex items-center justify-center text-gray-500 flex-col gap-2">
              {latestRun?.status === 'FAILED' ? (
                <>
                  <AlertTriangle className="text-red-500 mb-2" size={32} />
                  <span>Schema drift detected. Run Auto-Heal to repair.</span>
                </>
              ) : (
                <span>No results to display. Run the scraper to extract live data.</span>
              )}
            </div>
          ) : viewMode === 'json' ? (
            <pre className="p-4 text-sm text-green-400 font-mono overflow-auto h-full">
              {JSON.stringify(results, null, 2)}
            </pre>
          ) : viewMode === 'provenance' ? (
            <div className="p-4 space-y-4">
               {results.map((r, i) => (
                  <div key={i} className="bg-black p-4 rounded-lg border border-gray-800">
                      <div className="text-xs text-gray-500 mb-2 font-mono">Record {i+1} Evidence:</div>
                      {Object.keys(r._provenance?.field_sources || {}).map(f => (
                         <div key={f} className="mb-2 last:mb-0">
                            <span className="text-blue-400 font-medium capitalize">{f}:</span>
                            <span className="text-gray-300 ml-2">selector = <code className="bg-gray-900 px-1 rounded text-amber-300">{r._provenance.field_sources[f].selector}</code></span>
                         </div>
                      ))}
                  </div>
               ))}
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead className="bg-gray-950 sticky top-0 shadow-sm z-10">
                <tr className="border-b border-gray-800 text-gray-400">
                  {keys.map(k => (
                    <th key={k} className="p-3 font-medium whitespace-nowrap capitalize">{k.replace(/_/g, ' ')}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {results.map((row, i) => (
                  <tr key={i} className="border-b border-gray-800 hover:bg-gray-800/30 transition-colors">
                    {keys.map(k => (
                      <td key={k} className="p-3">
                        <div className="max-w-[150px] lg:max-w-[250px] truncate" title={typeof row[k] === 'object' ? JSON.stringify(row[k]) : String(row[k])}>
                          {row[k] === null || row[k] === undefined ? <span className="text-red-500 font-medium">null</span> : 
                           typeof row[k] === 'object' ? JSON.stringify(row[k]) : String(row[k])}
                        </div>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
