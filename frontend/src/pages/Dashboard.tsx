import { useEffect, useState } from 'react';
import { Activity, CheckCircle2, XCircle, Wrench, Globe } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Link } from 'react-router-dom';

export const Dashboard = () => {
  const [stats, setStats] = useState({
    activeScrapers: 0,
    successfulRuns: 0,
    failedRuns: 0,
    healedRuns: 0,
    avgQuality: 100
  });
  
  const [recentScrapers, setRecentScrapers] = useState<any[]>([]);
  const [chartData, setChartData] = useState<any[]>([]);

  useEffect(() => {
    fetch('http://localhost:3000/api/scrapers')
      .then(res => res.json())
      .then(async (scrapers) => {
        let totalSuccess = 0;
        let totalFailed = 0;
        let totalHealed = 0;
        let qualitySum = 0;
        
        // Take top 5 for recent
        setRecentScrapers(scrapers.slice(0, 5));
        
        // Aggregate chart data by day based on real run data
        const dateMap: Record<string, { runs: number, failures: number, healed: number }> = {};
        
        // Initialize last 7 days
        for(let i=6; i>=0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const dateStr = d.toLocaleDateString('en-US', { weekday: 'short' });
            dateMap[dateStr] = { runs: 0, failures: 0, healed: 0 };
        }

        for (const scraper of scrapers) {
          if (scraper.health_score) qualitySum += scraper.health_score;
          try {
            const runRes = await fetch(`http://localhost:3000/api/scrapers/${scraper.id}/runs`);
            const runs = await runRes.json();
            runs.forEach((r: any) => {
              const runDateStr = new Date(r.started_at).toLocaleDateString('en-US', { weekday: 'short' });
              
              if (r.status === 'SUCCESS' || r.status === 'HEALTHY') totalSuccess++;
              if (r.status === 'FAILED') totalFailed++;
              if (r.status === 'HEALED') { totalHealed++; totalSuccess++; }
              
              if (dateMap[runDateStr]) {
                 dateMap[runDateStr].runs++;
                 if (r.status === 'FAILED') dateMap[runDateStr].failures++;
                 if (r.status === 'HEALED') dateMap[runDateStr].healed++;
              }
            });
          } catch(e) {}
        }

        const formattedChartData = Object.keys(dateMap).map(k => ({
            name: k,
            runs: dateMap[k].runs,
            failures: dateMap[k].failures,
            healed: dateMap[k].healed
        }));
        
        setChartData(formattedChartData);

        setStats({
          activeScrapers: scrapers.length,
          successfulRuns: totalSuccess,
          failedRuns: totalFailed,
          healedRuns: totalHealed,
          avgQuality: scrapers.length > 0 ? Math.round(qualitySum / scrapers.length) : 0
        });
      })
      .catch(console.error);
  }, []);

  return (
    <div className="space-y-6">
      {/* Stats row */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-6">
        {[
          { label: 'Active Scrapers', value: stats.activeScrapers, icon: <Activity className="text-blue-400" /> },
          { label: 'Successful Runs', value: stats.successfulRuns, icon: <CheckCircle2 className="text-emerald-400" /> },
          { label: 'Failed Runs', value: stats.failedRuns, icon: <XCircle className="text-red-400" /> },
          { label: 'Auto-Healed', value: stats.healedRuns, icon: <Wrench className="text-amber-400" /> },
          { label: 'Avg Quality', value: stats.avgQuality + '%', icon: <CheckCircle2 className="text-emerald-400" /> }
        ].map((stat, i) => (
          <div key={i} className="bg-gray-900 border border-gray-800 rounded-xl p-6 flex flex-col gap-4 relative overflow-hidden group">
            <div className="flex justify-between items-start">
              <span className="text-gray-400 font-medium">{stat.label}</span>
              {stat.icon}
            </div>
            <div className="text-3xl font-bold">{stat.value}</div>
            <div className="absolute inset-0 bg-gradient-to-r from-transparent to-white/5 opacity-0 group-hover:opacity-100 transition-opacity" />
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Chart */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-6 h-96 lg:col-span-2">
            <h3 className="text-lg font-semibold mb-6">Real Scraping Activity</h3>
            {stats.activeScrapers === 0 ? (
                <div className="h-full flex items-center justify-center text-gray-500">No scraping activity yet</div>
            ) : (
                <ResponsiveContainer width="100%" height="80%">
                <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#333" />
                    <XAxis dataKey="name" stroke="#666" />
                    <YAxis stroke="#666" />
                    <Tooltip 
                    contentStyle={{ backgroundColor: '#111', borderColor: '#333' }}
                    itemStyle={{ color: '#fff' }}
                    />
                    <Line type="monotone" dataKey="runs" stroke="#3b82f6" strokeWidth={2} />
                    <Line type="monotone" dataKey="failures" stroke="#ef4444" strokeWidth={2} />
                    <Line type="monotone" dataKey="healed" stroke="#f59e0b" strokeWidth={2} strokeDasharray="5 5" />
                </LineChart>
                </ResponsiveContainer>
            )}
        </div>

        {/* Recent Scrapers */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-6 lg:col-span-1 overflow-hidden flex flex-col">
           <h3 className="text-lg font-semibold mb-4">Recent Scrapers</h3>
           <div className="flex-1 overflow-auto space-y-4 pr-2">
              {recentScrapers.length === 0 ? (
                  <div className="text-gray-500 text-sm text-center mt-10">No scrapers found.</div>
              ) : recentScrapers.map(s => (
                  <Link to={`/scrapers/${s.id}`} key={s.id} className="block p-4 rounded-lg bg-black border border-gray-800 hover:border-gray-600 transition-colors">
                      <div className="font-medium mb-1 truncate text-sm" title={s.name}>{s.name}</div>
                      <div className="text-xs text-gray-500 flex items-center gap-1 mb-2 truncate">
                          <Globe size={10} /> {s.url}
                      </div>
                      <div className="flex justify-between items-center text-xs">
                          <span className={`px-2 py-1 rounded font-medium ${
                              s.status === 'HEALTHY' || s.status === 'HEALED' ? 'bg-emerald-900/30 text-emerald-400' :
                              s.status === 'FAILED' ? 'bg-red-900/30 text-red-400' : 'bg-amber-900/30 text-amber-400'
                          }`}>
                              {s.status}
                          </span>
                          <span className="text-gray-400">Quality: {s.health_score}%</span>
                      </div>
                  </Link>
              ))}
           </div>
        </div>
      </div>
    </div>
  );
};
