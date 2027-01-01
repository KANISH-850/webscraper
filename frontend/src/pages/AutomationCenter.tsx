import React, { useEffect, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  Trash2,
  RefreshCw,
  Bell,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Activity,
  Server,
  Ban,
  Plus,
} from 'lucide-react';

const API_BASE = 'http://localhost:3000/api';

interface ScraperSummary {
  id: string;
  name: string | null;
  url: string;
  status: string;
}

interface JobExecution {
  id: string;
  scraper_id: string;
  job_type: string;
  status: string;
  priority: number;
  current_stage: string | null;
  progress: number;
  attempt_count: number;
  max_attempts: number;
  failure_code: string | null;
  failure_message: string | null;
  duration_ms: number | null;
  created_at: string;
  scraper?: ScraperSummary;
}

interface ScraperSchedule {
  id: string;
  scraper_id: string;
  name: string;
  frequency_type: string;
  cron_expression: string;
  interval_minutes: number | null;
  timezone: string;
  enabled: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  scraper?: ScraperSummary;
}

interface NotificationItem {
  id: string;
  event_type: string;
  severity: string;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

interface LiveEvent {
  jobId: string;
  eventType: string;
  stage?: string | null;
  message: string;
  progress?: number | null;
  timestamp: string;
}

interface SystemHealth {
  status: string;
  database: string;
  redis: string;
  redisDetail?: { error?: string; host?: string; port?: number };
  workers: { activeCount: number };
}

interface SystemMetrics {
  queueDepth: number;
  activeJobs: number;
  queuedJobs: number;
  completedJobs: number;
  failedJobs: number;
  cancelledJobs: number;
  retryCount: number;
  avgQueueWaitMs: number;
  avgExecutionDurationMs: number;
  scheduledSuccessRate: number | null;
  healingSuccessRate: number | null;
}

export const AutomationCenter: React.FC = () => {
  const [jobs, setJobs] = useState<JobExecution[]>([]);
  const [schedules, setSchedules] = useState<ScraperSchedule[]>([]);
  const [scrapers, setScrapers] = useState<ScraperSummary[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [jobTab, setJobTab] = useState<'ALL' | 'RUNNING' | 'QUEUED' | 'COMPLETED' | 'FAILED'>('ALL');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Create Schedule form state
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [schedScraperId, setSchedScraperId] = useState('');
  const [schedName, setSchedName] = useState('');
  const [schedFrequency, setSchedFrequency] = useState<'INTERVAL_MINUTES' | 'HOURLY' | 'DAILY' | 'WEEKLY' | 'CRON'>('HOURLY');
  const [schedInterval, setSchedInterval] = useState(30);
  const [schedCron, setSchedCron] = useState('0 * * * *');
  const [schedTimezone, setSchedTimezone] = useState('UTC');

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [jobsRes, schedRes, scrapersRes, notifRes, healthRes, metricsRes] = await Promise.all([
        fetch(`${API_BASE}/jobs?limit=100`),
        fetch(`${API_BASE}/schedules`),
        fetch(`${API_BASE}/scrapers`),
        fetch(`${API_BASE}/notifications?limit=30`),
        fetch(`${API_BASE}/system/health`),
        fetch(`${API_BASE}/system/metrics`),
      ]);
      if (jobsRes.ok) setJobs(await jobsRes.json());
      if (schedRes.ok) setSchedules(await schedRes.json());
      if (scrapersRes.ok) {
        const sList = await scrapersRes.json();
        setScrapers(sList);
        setSchedScraperId(prev => prev || sList[0]?.id || '');
      }
      if (notifRes.ok) {
        const nd = await notifRes.json();
        setNotifications(nd.notifications || []);
        setUnreadCount(nd.unreadCount || 0);
      }
      if (healthRes.ok || healthRes.status === 503) setHealth(await healthRes.json());
      if (metricsRes.ok) setMetrics(await metricsRes.json());
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to load automation data from backend.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
    const interval = setInterval(() => {
      void fetchAll();
    }, 10_000);
    return () => clearInterval(interval);
  }, [fetchAll]);

  // Real-time SSE stream subscription
  useEffect(() => {
    const es = new EventSource(`${API_BASE}/jobs/all/stream`);
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data) as LiveEvent;
        setLiveEvents(prev => [parsed, ...prev].slice(0, 40));
      } catch {
        // Ignore malformed SSE line
      }
    };
    return () => es.close();
  }, []);

  const handleCancelJob = async (jobId: string) => {
    setErrorBanner(null);
    const res = await fetch(`${API_BASE}/jobs/${jobId}/cancel`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setErrorBanner(data.error || 'Failed to cancel job');
    }
    await fetchAll();
  };

  const handleRetryJob = async (jobId: string) => {
    setErrorBanner(null);
    const res = await fetch(`${API_BASE}/jobs/${jobId}/retry`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setErrorBanner(data.error || 'Failed to retry job');
    }
    await fetchAll();
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);
    const res = await fetch(`${API_BASE}/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scraperId: schedScraperId,
        name: schedName,
        frequencyType: schedFrequency,
        intervalMinutes: schedFrequency === 'INTERVAL_MINUTES' ? schedInterval : undefined,
        cronExpression: schedFrequency === 'CRON' ? schedCron : undefined,
        timezone: schedTimezone,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setErrorBanner(data.error || 'Failed to create schedule');
      return;
    }
    setSchedName('');
    setShowScheduleForm(false);
    await fetchAll();
  };

  const handleToggleSchedule = async (sched: ScraperSchedule) => {
    const action = sched.enabled ? 'pause' : 'resume';
    await fetch(`${API_BASE}/schedules/${sched.id}/${action}`, { method: 'POST' });
    await fetchAll();
  };

  const handleDeleteSchedule = async (id: string) => {
    await fetch(`${API_BASE}/schedules/${id}`, { method: 'DELETE' });
    await fetchAll();
  };

  const handleTriggerSchedule = async (id: string) => {
    setErrorBanner(null);
    const res = await fetch(`${API_BASE}/schedules/${id}/trigger`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setErrorBanner(data.error || 'Failed to trigger schedule');
    }
    await fetchAll();
  };

  const handleMarkAllRead = async () => {
    await fetch(`${API_BASE}/notifications/read-all`, { method: 'POST' });
    await fetchAll();
  };

  const handleMarkRead = async (id: string) => {
    await fetch(`${API_BASE}/notifications/${id}/read`, { method: 'POST' });
    await fetchAll();
  };

  const filteredJobs = jobs.filter(j => {
    if (jobTab === 'ALL') return true;
    if (jobTab === 'RUNNING') return j.status === 'RUNNING' || j.status === 'RETRYING';
    if (jobTab === 'QUEUED') return j.status === 'QUEUED';
    if (jobTab === 'COMPLETED') return j.status === 'COMPLETED';
    if (jobTab === 'FAILED') return j.status === 'FAILED' || j.status === 'CANCELLED';
    return true;
  });

  const statusBadge = (status: string) => {
    const map: Record<string, string> = {
      QUEUED: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
      RUNNING: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
      RETRYING: 'bg-orange-500/10 text-orange-400 border-orange-500/30',
      COMPLETED: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
      FAILED: 'bg-red-500/10 text-red-400 border-red-500/30',
      CANCELLED: 'bg-gray-500/10 text-gray-400 border-gray-500/30',
    };
    return map[status] || 'bg-gray-800 text-gray-300 border-gray-700';
  };

  return (
    <div className="space-y-6">
      {/* Header & Refresh */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-white">Automation Center</h2>
          <p className="text-sm text-gray-400 mt-1">
            Background job orchestration, recurring schedules, workers, real-time events, and alerts.
          </p>
        </div>
        <button
          onClick={() => void fetchAll()}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-900 border border-gray-800 text-gray-200 hover:bg-gray-800 transition-colors text-sm"
        >
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {errorBanner && (
        <div className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-300 text-sm flex items-center gap-2">
          <AlertTriangle size={16} />
          <span>{errorBanner}</span>
        </div>
      )}

      {/* Health & Operational Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="p-4 rounded-xl bg-gray-900 border border-gray-800">
          <div className="flex items-center justify-between text-gray-400 text-xs mb-2">
            <span>Redis Queue</span>
            <Server size={14} />
          </div>
          <div className={`text-lg font-semibold ${health?.redis === 'healthy' ? 'text-emerald-400' : 'text-red-400'}`}>
            {health?.redis === 'healthy' ? 'Connected' : 'Unavailable'}
          </div>
          <div className="text-xs text-gray-500 mt-1">
            {health?.redisDetail?.error ? 'Start via docker compose up -d redis' : `${health?.redisDetail?.host || '127.0.0.1'}:${health?.redisDetail?.port || 6379}`}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-gray-900 border border-gray-800">
          <div className="flex items-center justify-between text-gray-400 text-xs mb-2">
            <span>Active Workers</span>
            <Activity size={14} />
          </div>
          <div className="text-lg font-semibold text-white">{health?.workers?.activeCount ?? 0}</div>
          <div className="text-xs text-gray-500 mt-1">DB: {health?.database || 'unknown'}</div>
        </div>

        <div className="p-4 rounded-xl bg-gray-900 border border-gray-800">
          <div className="text-xs text-gray-400 mb-2">Queue Depth / Active</div>
          <div className="text-lg font-semibold text-white">
            {metrics?.queueDepth ?? 0} / {metrics?.activeJobs ?? 0}
          </div>
          <div className="text-xs text-gray-500 mt-1">Avg wait: {metrics?.avgQueueWaitMs ?? 0}ms</div>
        </div>

        <div className="p-4 rounded-xl bg-gray-900 border border-gray-800">
          <div className="text-xs text-gray-400 mb-2">Completed / Failed</div>
          <div className="text-lg font-semibold text-emerald-400">
            {metrics?.completedJobs ?? 0} <span className="text-gray-500">/</span> <span className="text-red-400">{metrics?.failedJobs ?? 0}</span>
          </div>
          <div className="text-xs text-gray-500 mt-1">Retries: {metrics?.retryCount ?? 0}</div>
        </div>

        <div className="p-4 rounded-xl bg-gray-900 border border-gray-800">
          <div className="text-xs text-gray-400 mb-2">Avg Duration / Heal Rate</div>
          <div className="text-lg font-semibold text-white">{metrics?.avgExecutionDurationMs ?? 0}ms</div>
          <div className="text-xs text-gray-500 mt-1">
            Healing: {metrics?.healingSuccessRate !== null && metrics?.healingSuccessRate !== undefined ? `${metrics.healingSuccessRate}%` : 'N/A'}
          </div>
        </div>
      </div>

      {/* Main Grid: Jobs + Live Stream */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Jobs Table */}
        <div className="lg:col-span-2 rounded-xl bg-gray-900 border border-gray-800 overflow-hidden">
          <div className="p-4 border-b border-gray-800 flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold text-white">Job Executions</h3>
            <div className="flex gap-1 bg-black/40 p-1 rounded-lg border border-gray-800">
              {(['ALL', 'RUNNING', 'QUEUED', 'COMPLETED', 'FAILED'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setJobTab(tab)}
                  className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
                    jobTab === tab ? 'bg-emerald-500/20 text-emerald-400' : 'text-gray-400 hover:text-white'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-gray-800 max-h-[420px] overflow-auto">
            {filteredJobs.length === 0 ? (
              <div className="p-8 text-center text-gray-500 text-sm">
                No jobs recorded in this view.
              </div>
            ) : (
              filteredJobs.map(job => (
                <div key={job.id} className="p-4 flex flex-col gap-2 hover:bg-gray-800/40">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`text-xs px-2 py-0.5 rounded border ${statusBadge(job.status)}`}>
                          {job.status}
                        </span>
                        <span className="text-sm font-medium text-white truncate">
                          {job.scraper?.name || job.scraper?.url || job.scraper_id}
                        </span>
                        <span className="text-xs text-gray-500">{job.job_type}</span>
                      </div>
                      <div className="text-xs text-gray-500 mt-1">
                        Stage: {job.current_stage || '—'} · Attempt {job.attempt_count}/{job.max_attempts} · Priority {job.priority}
                        {job.duration_ms ? ` · ${job.duration_ms}ms` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {(job.status === 'QUEUED' || job.status === 'RUNNING' || job.status === 'RETRYING') && (
                        <button
                          onClick={() => void handleCancelJob(job.id)}
                          className="p-1.5 rounded bg-gray-800 text-gray-300 hover:text-red-400"
                          title="Cancel job"
                        >
                          <Ban size={14} />
                        </button>
                      )}
                      {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
                        <button
                          onClick={() => void handleRetryJob(job.id)}
                          className="p-1.5 rounded bg-gray-800 text-gray-300 hover:text-emerald-400"
                          title="Retry job"
                        >
                          <RefreshCw size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-gray-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all ${job.status === 'FAILED' ? 'bg-red-500' : 'bg-emerald-500'}`}
                      style={{ width: `${Math.min(100, Math.max(0, job.progress || 0))}%` }}
                    />
                  </div>
                  {job.failure_message && (
                    <div className="text-xs text-red-400 truncate">
                      {job.failure_code ? `${job.failure_code}: ` : ''}{job.failure_message}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Real-time Activity Stream */}
        <div className="rounded-xl bg-gray-900 border border-gray-800 overflow-hidden flex flex-col">
          <div className="p-4 border-b border-gray-800 flex items-center justify-between">
            <h3 className="font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              Real-Time Timeline
            </h3>
            <span className="text-xs text-gray-500">SSE Live</span>
          </div>
          <div className="p-4 space-y-3 max-h-[420px] overflow-auto flex-1">
            {liveEvents.length === 0 ? (
              <div className="text-sm text-gray-500 text-center py-8">
                Waiting for live execution events…
              </div>
            ) : (
              liveEvents.map((evt, idx) => (
                <div key={`${evt.jobId}-${evt.timestamp}-${idx}`} className="text-xs border-l-2 border-emerald-500/40 pl-3 py-1">
                  <div className="flex items-center justify-between text-gray-300 font-medium">
                    <span>{evt.eventType}</span>
                    <span className="text-gray-500">{new Date(evt.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <div className="text-gray-400 mt-0.5">{evt.message}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Schedules Section */}
      <div className="rounded-xl bg-gray-900 border border-gray-800 overflow-hidden">
        <div className="p-4 border-b border-gray-800 flex items-center justify-between">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Clock size={16} className="text-emerald-400" />
            Recurring Schedules
          </h3>
          <button
            onClick={() => setShowScheduleForm(v => !v)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20 text-xs font-medium"
          >
            <Plus size={14} />
            New Schedule
          </button>
        </div>

        {showScheduleForm && (
          <form onSubmit={e => void handleCreateSchedule(e)} className="p-4 bg-black/30 border-b border-gray-800 grid grid-cols-1 md:grid-cols-6 gap-3">
            <select
              value={schedScraperId}
              onChange={e => setSchedScraperId(e.target.value)}
              className="bg-gray-950 border border-gray-800 rounded px-3 py-2 text-xs text-white"
              required
            >
              {scrapers.map(s => (
                <option key={s.id} value={s.id}>{s.name || s.url}</option>
              ))}
            </select>
            <input
              value={schedName}
              onChange={e => setSchedName(e.target.value)}
              placeholder="Schedule name"
              className="bg-gray-950 border border-gray-800 rounded px-3 py-2 text-xs text-white"
              required
            />
            <select
              value={schedFrequency}
              onChange={e => setSchedFrequency(e.target.value as any)}
              className="bg-gray-950 border border-gray-800 rounded px-3 py-2 text-xs text-white"
            >
              <option value="INTERVAL_MINUTES">Every N Minutes</option>
              <option value="HOURLY">Hourly</option>
              <option value="DAILY">Daily</option>
              <option value="WEEKLY">Weekly</option>
              <option value="CRON">Custom Cron</option>
            </select>
            {schedFrequency === 'INTERVAL_MINUTES' ? (
              <input
                type="number"
                min={1}
                max={1440}
                value={schedInterval}
                onChange={e => setSchedInterval(Number(e.target.value))}
                className="bg-gray-950 border border-gray-800 rounded px-3 py-2 text-xs text-white"
              />
            ) : schedFrequency === 'CRON' ? (
              <input
                value={schedCron}
                onChange={e => setSchedCron(e.target.value)}
                placeholder="0 */6 * * *"
                className="bg-gray-950 border border-gray-800 rounded px-3 py-2 text-xs text-white"
              />
            ) : (
              <div className="px-3 py-2 text-xs text-gray-500 flex items-center">Auto cron</div>
            )}
            <input
              value={schedTimezone}
              onChange={e => setSchedTimezone(e.target.value)}
              placeholder="UTC"
              className="bg-gray-950 border border-gray-800 rounded px-3 py-2 text-xs text-white"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded bg-emerald-500 text-black font-semibold text-xs hover:bg-emerald-400"
            >
              Create
            </button>
          </form>
        )}

        <div className="divide-y divide-gray-800">
          {schedules.length === 0 ? (
            <div className="p-8 text-center text-gray-500 text-sm">
              No recurring schedules configured yet.
            </div>
          ) : (
            schedules.map(sched => (
              <div key={sched.id} className="p-4 flex items-center justify-between gap-4 hover:bg-gray-800/40">
                <div>
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${sched.enabled ? 'bg-emerald-500' : 'bg-gray-600'}`} />
                    <span className="text-sm font-medium text-white">{sched.name}</span>
                    <span className="text-xs text-gray-500">({sched.scraper?.name || sched.scraper_id})</span>
                    <code className="text-xs px-1.5 py-0.5 rounded bg-black/50 text-emerald-400 border border-gray-800">
                      {sched.cron_expression}
                    </code>
                    <span className="text-xs text-gray-500">{sched.timezone}</span>
                  </div>
                  <div className="text-xs text-gray-500 mt-1">
                    Next: {sched.next_run_at ? new Date(sched.next_run_at).toLocaleString() : 'Paused'} · Last: {sched.last_run_at ? new Date(sched.last_run_at).toLocaleString() : 'Never'}
                    {sched.last_status ? ` (${sched.last_status})` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void handleTriggerSchedule(sched.id)}
                    className="p-1.5 rounded bg-gray-800 text-gray-300 hover:text-emerald-400"
                    title="Trigger now"
                  >
                    <Play size={14} />
                  </button>
                  <button
                    onClick={() => void handleToggleSchedule(sched)}
                    className="p-1.5 rounded bg-gray-800 text-gray-300 hover:text-amber-400"
                    title={sched.enabled ? 'Pause schedule' : 'Resume schedule'}
                  >
                    {sched.enabled ? <Pause size={14} /> : <Play size={14} />}
                  </button>
                  <button
                    onClick={() => void handleDeleteSchedule(sched.id)}
                    className="p-1.5 rounded bg-gray-800 text-gray-300 hover:text-red-400"
                    title="Delete schedule"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Notifications Section */}
      <div className="rounded-xl bg-gray-900 border border-gray-800 overflow-hidden">
        <div className="p-4 border-b border-gray-800 flex items-center justify-between">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Bell size={16} className="text-emerald-400" />
            Notifications
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 text-xs rounded-full bg-emerald-500/20 text-emerald-400">
                {unreadCount} unread
              </span>
            )}
          </h3>
          {unreadCount > 0 && (
            <button
              onClick={() => void handleMarkAllRead()}
              className="text-xs text-gray-400 hover:text-white"
            >
              Mark all read
            </button>
          )}
        </div>
        <div className="divide-y divide-gray-800 max-h-[300px] overflow-auto">
          {notifications.length === 0 ? (
            <div className="p-8 text-center text-gray-500 text-sm">No notifications yet.</div>
          ) : (
            notifications.map(n => (
              <div
                key={n.id}
                className={`p-4 flex items-start justify-between gap-4 ${n.is_read ? 'opacity-60' : 'bg-emerald-500/5'}`}
              >
                <div className="flex items-start gap-3">
                  {n.severity === 'CRITICAL' || n.severity === 'ERROR' ? (
                    <XCircle size={16} className="text-red-400 mt-0.5 shrink-0" />
                  ) : n.severity === 'WARNING' ? (
                    <AlertTriangle size={16} className="text-amber-400 mt-0.5 shrink-0" />
                  ) : (
                    <CheckCircle2 size={16} className="text-emerald-400 mt-0.5 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-medium text-white">{n.title}</div>
                    <div className="text-xs text-gray-400 mt-0.5">{n.message}</div>
                    <div className="text-xs text-gray-600 mt-1">
                      {n.event_type} · {new Date(n.created_at).toLocaleString()}
                    </div>
                  </div>
                </div>
                {!n.is_read && (
                  <button
                    onClick={() => void handleMarkRead(n.id)}
                    className="text-xs text-emerald-400 hover:underline shrink-0"
                  >
                    Mark read
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
