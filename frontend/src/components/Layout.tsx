import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Activity, LayoutDashboard, Settings, ActivitySquare, ShieldAlert, Clock } from 'lucide-react';

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  
  const navItems = [
    { name: 'Dashboard', path: '/', icon: <LayoutDashboard size={20} /> },
    { name: 'Scrapers', path: '/scrapers', icon: <ActivitySquare size={20} /> },
    { name: 'Automation', path: '/automation', icon: <Clock size={20} /> },
    { name: 'Healing Center', path: '/healing', icon: <ShieldAlert size={20} /> },
    { name: 'Settings', path: '/settings', icon: <Settings size={20} /> },
  ];

  return (
    <div className="flex h-screen bg-black text-white font-sans overflow-hidden">
      {/* Sidebar */}
      <div className="w-64 border-r border-gray-800 flex flex-col">
        <div className="p-6 flex items-center gap-3 border-b border-gray-800">
          <div className="bg-emerald-500 p-2 rounded-lg">
            <Activity size={24} className="text-black" />
          </div>
          <span className="text-xl font-bold tracking-tight">HealScrape</span>
        </div>
        
        <nav className="flex-1 p-4 space-y-2">
          {navItems.map((item) => (
            <Link
              key={item.name}
              to={item.path}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                location.pathname === item.path 
                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' 
                  : 'text-gray-400 hover:bg-gray-900 hover:text-gray-200'
              }`}
            >
              {item.icon}
              <span className="font-medium">{item.name}</span>
            </Link>
          ))}
        </nav>
        
        <div className="p-4 border-t border-gray-800 text-xs text-gray-500 text-center">
          AI-Powered Self-Healing Scraper
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1 flex flex-col h-full overflow-hidden">
        <div className="h-16 border-b border-gray-800 flex items-center px-8 bg-gray-950/50 backdrop-blur-sm sticky top-0 z-10">
          <h1 className="text-xl font-semibold">
            {navItems.find(i => i.path === location.pathname)?.name || 'Dashboard'}
          </h1>
          <div className="ml-auto flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span className="text-sm text-gray-400">System Normal</span>
            </div>
          </div>
        </div>
        <div className="flex-1 overflow-auto p-8 bg-gray-950">
          {children}
        </div>
      </main>
    </div>
  );
};
