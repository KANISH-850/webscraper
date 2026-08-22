import React, { useState, useEffect } from 'react';
import { Plus, Globe, Play, Activity, AlertTriangle, CheckCircle2, Clock, Bug, ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';

export const Scrapers = () => {
  const [scrapers, setScrapers] = useState<any[]>([]);
  const [url, setUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchScrapers = async () => {
    try {
      const res = await fetch('http://localhost:3000/api/scrapers');
      const data = await res.json();
      setScrapers(data);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    fetchScrapers();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url) return;
    
    setIsLoading(true);
    setError('');
    
    try {
      const res = await fetch('http://localhost:3000/api/scrapers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, extraction_prompt: prompt })
      });
      
      if (!res.ok) {
         const data = await res.json();
         throw new Error(data.error || 'Failed to create scraper');
      }
      
      setUrl('');
      setPrompt('');
      fetchScrapers();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setIsLoading(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'READY':
        return (
          <div className="flex items-center gap-2 bg-blue-500/10 px-3 py-1.5 rounded-full border border-blue-500/20">
            <Activity size={16} className="text-blue-500" />
            <span className="text-sm text-blue-500 font-medium">{status}</span>
          </div>
        );
      case 'SUCCESS':
      case 'HEALTHY':
      case 'HEALED':
        return (
          <div className="flex items-center gap-2 bg-emerald-500/10 px-3 py-1.5 rounded-full border border-emerald-500/20">
            <CheckCircle2 size={16} className="text-emerald-500" />
            <span className="text-sm text-emerald-500 font-medium">{status}</span>
          </div>
        );
      case 'FAILED':
        return (
          <div className="flex items-center gap-2 bg-red-500/10 px-3 py-1.5 rounded-full border border-red-500/20">
            <AlertTriangle size={16} className="text-red-500" />
            <span className="text-sm text-red-500 font-medium">FAILED</span>
          </div>
        );
      case 'HEALING':
        return (
          <div className="flex items-center gap-2 bg-amber-500/10 px-3 py-1.5 rounded-full border border-amber-500/20">
            <Bug size={16} className="text-amber-500" />
            <span className="text-sm text-amber-500 font-medium">HEALING</span>
          </div>
        );
      default:
        return <span className="text-sm text-gray-500">{status}</span>;
    }
  };

  return (
    <div className="space-y-8 max-w-6xl mx-auto">
      {/* Create New Scraper */}
      <div className="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl relative overflow-hidden group">
        <div className="absolute inset-0 bg-gradient-to-br from-blue-600/5 to-purple-600/5 opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
        <h2 className="text-lg font-semibold mb-4">Create New Scraper</h2>
        <form onSubmit={handleCreate} className="relative z-10">
          <div className="flex flex-col md:flex-row gap-4 mb-4">
            <div className="flex-1 flex items-center relative">
              <Globe className="absolute left-4 text-gray-500" size={20} />
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://news.ycombinator.com/"
                className="w-full bg-black border border-gray-800 rounded-lg pl-12 pr-4 py-3 focus:border-blue-500 focus:outline-none transition-colors placeholder:text-gray-600"
                type="text"
                required
              />
            </div>
            <div className="flex-[2] flex items-center relative">
              <input
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Optional: What should I extract? (e.g. 'Extract article titles, authors, and URLs')"
                className="w-full bg-black border border-gray-800 rounded-lg px-4 py-3 focus:border-blue-500 focus:outline-none transition-colors placeholder:text-gray-600"
                type="text"
              />
            </div>
            <button
              type="submit"
              disabled={isLoading || !url}
              className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-8 py-3 rounded-lg font-medium transition-colors flex items-center justify-center gap-2 shrink-0"
            >
              <Plus size={20} />
              {isLoading ? 'Creating...' : 'Create'}
            </button>
          </div>
          {error && <div className="text-red-400 text-sm mt-1">{error}</div>}
        </form>
      </div>

      {/* Scrapers List */}
      <div className="bg-gray-900 border border-gray-800 rounded-2xl overflow-hidden shadow-xl">
        <div className="p-6 border-b border-gray-800 flex justify-between items-center bg-gray-950/50">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Activity className="text-blue-500" size={20} />
            Active Scrapers
          </h2>
          <span className="bg-blue-500/10 text-blue-400 px-3 py-1 rounded-full text-sm font-medium border border-blue-500/20">
            {scrapers.length} Total
          </span>
        </div>
        
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-gray-800 text-gray-500 text-sm bg-gray-950">
                <th className="p-4 font-medium">Domain</th>
                <th className="p-4 font-medium">Status</th>
                <th className="p-4 font-medium">Last Run</th>
                <th className="p-4 font-medium">Quality Score</th>
                <th className="p-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {scrapers.map((scraper) => (
                <tr key={scraper.id} className="border-b border-gray-800/50 hover:bg-gray-800/30 transition-colors group">
                  <td className="p-4">
                    <div className="font-medium mb-1">{scraper.name}</div>
                    <div className="text-sm text-gray-500 truncate max-w-xs" title={scraper.url}>{scraper.url}</div>
                  </td>
                  <td className="p-4">
                    {getStatusBadge(scraper.status)}
                  </td>
                  <td className="p-4 text-sm text-gray-400 flex items-center gap-2 mt-2">
                    <Clock size={14} className="text-gray-500" />
                    {scraper.created_at ? new Date(scraper.created_at).toLocaleDateString() : 'Never'}
                  </td>
                  <td className="p-4">
                    <div className="flex items-center gap-2">
                      <div className="w-24 h-2 bg-gray-800 rounded-full overflow-hidden">
                        <div 
                          className={`h-full rounded-full ${scraper.health_score > 80 ? 'bg-emerald-500' : scraper.health_score > 50 ? 'bg-amber-500' : 'bg-red-500'}`}
                          style={{ width: `${scraper.health_score || 0}%` }}
                        />
                      </div>
                      <span className="text-sm font-medium">{scraper.health_score || 0}%</span>
                    </div>
                  </td>
                  <td className="p-4 text-right">
                    <Link to={`/scrapers/${scraper.id}`} className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 px-4 py-2 rounded-lg text-sm transition-colors text-blue-400 font-medium">
                      Manage <ChevronRight size={16} />
                    </Link>
                  </td>
                </tr>
              ))}
              {scrapers.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-gray-500">
                    <div className="flex flex-col items-center justify-center gap-3">
                      <Globe size={32} className="text-gray-700" />
                      <p>No scrapers created yet. Add a URL above to get started.</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
