import { useCallback, useEffect, useRef, useState } from 'react';
import { authApi, clearToken, getToken, incidentsApi, monitorsApi } from './api/client';
import type { CheckResult, Incident, Monitor, UptimeResponse, UserProfile } from './api/types';
import { AuthForm } from './components/AuthForm';
import { GlobalGlobe } from './components/GlobalGlobe';
import { MonitorDashboard } from './components/MonitorDashboard';
import { MonitorDetail } from './components/MonitorDetail';
import './App.css';

type Tab = 'monitors' | 'incidents';

function formatFriendlyDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function parseHash(): { tab: Tab; selectedId: number | null } {
  const hash = window.location.hash;
  if (hash === '#incidents') {
    return { tab: 'incidents', selectedId: null };
  }
  const match = /^#monitor=(\d+)$/.exec(hash);
  if (match) {
    return { tab: 'monitors', selectedId: Number(match[1]) };
  }
  return { tab: 'monitors', selectedId: null };
}

function useCountUp(target: number, durationMs = 420): number {
  const [value, setValue] = useState(target);
  const prevRef = useRef(0);

  useEffect(() => {
    const start = prevRef.current;
    if (start === target) return;
    const startTime = performance.now();
    let rafId = 0;

    function tick(now: number) {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setValue(Math.round(start + (target - start) * eased));
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        prevRef.current = target;
      }
    }

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return value;
}

export function App() {
  const [authenticated, setAuthenticated] = useState<boolean>(() => Boolean(getToken()));
  const [tab, setTab] = useState<Tab>(() => parseHash().tab);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [recentByMonitor, setRecentByMonitor] = useState<Record<number, CheckResult[]>>({});
  const [uptimeByMonitor, setUptimeByMonitor] = useState<Record<number, UptimeResponse>>({});
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(() => parseHash().selectedId);
  const [hoveredMonitorId, setHoveredMonitorId] = useState<number | null>(null);
  const [initialLoading, setInitialLoading] = useState<boolean>(() => Boolean(getToken()));
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [me, monPage, incPage] = await Promise.all([
        authApi.me(),
        monitorsApi.list(0, 50),
        incidentsApi.listAll(0, 30),
      ]);
      setUser(me);
      setMonitors(monPage.content);
      setIncidents(incPage.content);

      const detailEntries = await Promise.all(
        monPage.content.map(async (m) => {
          const [res, up] = await Promise.all([
            monitorsApi.results(m.id, 0, 20),
            monitorsApi.uptime(m.id),
          ]);
          return { id: m.id, results: res.content, uptime: up };
        })
      );
      setRecentByMonitor(
        Object.fromEntries(detailEntries.map((d) => [d.id, d.results]))
      );
      setUptimeByMonitor(
        Object.fromEntries(detailEntries.map((d) => [d.id, d.uptime]))
      );
      setLastSyncedAt(new Date());
    } catch {
      if (!getToken()) {
        setAuthenticated(false);
      }
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    void loadData();
    const timer = window.setInterval(() => {
      void loadData();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [authenticated, loadData]);

  useEffect(() => {
    function handleHashChange() {
      const parsed = parseHash();
      setTab(parsed.tab);
      setSelectedId(parsed.selectedId);
    }
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  function navigate(nextTab: Tab, nextSelectedId: number | null) {
    const nextHash =
      nextTab === 'incidents'
        ? '#incidents'
        : nextSelectedId != null
        ? `#monitor=${nextSelectedId}`
        : '';
    if (window.location.hash !== nextHash) {
      if (nextHash) {
        window.location.hash = nextHash;
      } else {
        window.history.pushState(null, '', window.location.pathname + window.location.search);
      }
    }
    setTab(nextTab);
    setSelectedId(nextSelectedId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleLogout() {
    clearToken();
    setAuthenticated(false);
    setUser(null);
    setMonitors([]);
    setRecentByMonitor({});
    setUptimeByMonitor({});
    setIncidents([]);
    setSelectedId(null);
    setHoveredMonitorId(null);
    setInitialLoading(false);
    setLastSyncedAt(null);
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }

  async function handleManualSync() {
    setSyncing(true);
    try {
      await loadData();
    } finally {
      setSyncing(false);
    }
  }

  const activeMonitors = monitors.filter((m) => m.enabled);
  const upCount = activeMonitors.filter((m) => m.lastStatus === 'UP').length;
  const downCount = activeMonitors.filter((m) => m.lastStatus === 'DOWN').length;
  const pendingCount = activeMonitors.filter((m) => m.lastStatus == null).length;
  const openIncidents = incidents.filter((i) => i.status === 'OPEN').length;

  const latencies = monitors
    .map((m) => m.lastResponseMs)
    .filter((ms): ms is number => ms != null);
  const avgLatency = latencies.length
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : null;

  const animatedUp = useCountUp(initialLoading ? 0 : upCount, 550);
  const animatedIncidents = useCountUp(initialLoading ? 0 : openIncidents, 550);
  const animatedLatency = useCountUp(initialLoading ? 0 : (avgLatency ?? 0), 550);

  if (!authenticated) {
    return (
      <AuthForm
        onAuthenticated={() => {
          setInitialLoading(true);
          setAuthenticated(true);
        }}
      />
    );
  }

  const selectedMonitor = monitors.find((m) => m.id === selectedId) ?? null;
  const monitorNameById = new Map(monitors.map((m) => [m.id, m.name]));

  const heroState = downCount > 0 ? 'down' : pendingCount > 0 || monitors.length === 0 ? 'degraded' : 'up';
  const heroTitle =
    monitors.length === 0
      ? 'No sites monitored yet'
      : downCount > 0
      ? `${downCount} ${downCount === 1 ? 'site' : 'sites'} down`
      : pendingCount > 0 && upCount === 0
      ? `${pendingCount} ${pendingCount === 1 ? 'site' : 'sites'} awaiting first check`
      : 'All active sites operational';

  return (
    <div className="app-shell">
      <svg
        className="app-telemetry-bg"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="appRadarGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0.22" />
            <stop offset="60%" stopColor="#38bdf8" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="appPulseLine" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0" />
            <stop offset="30%" stopColor="#10b981" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.65" />
            <stop offset="70%" stopColor="#10b981" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Ambient radar rings */}
        <circle cx="1220" cy="140" r="340" fill="url(#appRadarGlow)" />
        <circle cx="1220" cy="140" r="140" fill="none" stroke="#10b981" strokeOpacity="0.14" strokeWidth="1" />
        <circle cx="1220" cy="140" r="240" fill="none" stroke="#10b981" strokeOpacity="0.1" strokeWidth="1" strokeDasharray="4 6" />
        <circle cx="1220" cy="140" r="340" fill="none" stroke="#38bdf8" strokeOpacity="0.08" strokeWidth="1" />
      </svg>

      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className={`dot dot-${heroState}`} />
            <strong>PulseOps</strong>
          </div>

          <nav className="nav-pills">
            <button
              type="button"
              className={`nav-pill ${tab === 'monitors' ? 'active' : ''}`}
              onClick={() => navigate('monitors', null)}
            >
              Monitors
            </button>
            <button
              type="button"
              className={`nav-pill ${tab === 'incidents' ? 'active' : ''}`}
              onClick={() => navigate('incidents', null)}
            >
              Incidents
              {openIncidents > 0 && <span className="nav-count">{openIncidents}</span>}
            </button>
          </nav>
        </div>

        <div className="topbar-right">
          {user?.email === 'demo@pulseops.dev' && (
            <span className="demo-pill" title="Shared live demo sandbox">
              DEMO
            </span>
          )}
          <button
            type="button"
            className="btn-ghost sync-btn"
            disabled={syncing}
            onClick={handleManualSync}
            title={lastSyncedAt ? `Last synced at ${lastSyncedAt.toLocaleTimeString()}` : 'Sync now'}
          >
            <span className={`sync-icon ${syncing ? 'spinning' : ''}`} aria-hidden="true">
              ↻
            </span>
            {syncing ? 'Syncing' : 'Sync'}
          </button>
          {user && <span className="user-pill">{user.email}</span>}
          <button type="button" className="btn-ghost" onClick={handleLogout}>
            Sign out
          </button>
        </div>
      </header>

      <main className="container stack-lg">
        {tab === 'monitors' && selectedMonitor ? (
          <MonitorDetail
            monitor={selectedMonitor}
            onBack={() => navigate('monitors', null)}
            onRefresh={loadData}
          />
        ) : tab === 'monitors' ? (
          <>
            <section className={`status-hero status-hero-${heroState}`}>
              <div>
                <div className="hero-main">
                  <span className={`dot dot-${heroState} hero-dot`} />
                  <span className="hero-label">{heroTitle}</span>
                </div>
                <div className="hero-sub">
                  Dashboard syncs every 15s · Per-monitor check intervals
                  {user ? ` · Alerts → ${user.email}` : ''}
                </div>
              </div>

              <div className="hero-metrics">
                <div className="hero-metric">
                  <span>Operational</span>
                  {initialLoading ? (
                    <span className="skeleton skeleton-num" />
                  ) : (
                    <strong>{animatedUp}/{activeMonitors.length}</strong>
                  )}
                </div>
                <div className="hero-metric">
                  <span>Open incidents</span>
                  {initialLoading ? (
                    <span className="skeleton skeleton-num" />
                  ) : (
                    <strong>{animatedIncidents}</strong>
                  )}
                </div>
                <div className="hero-metric">
                  <span>Avg latency</span>
                  {initialLoading ? (
                    <span className="skeleton skeleton-num" />
                  ) : (
                    <strong>{avgLatency != null ? `${animatedLatency} ms` : '—'}</strong>
                  )}
                </div>
              </div>
            </section>

            {initialLoading ? (
              <section className="card stack">
                <div className="skeleton skeleton-header" />
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
              </section>
            ) : (
              <div className={`dash-enter${monitors.length > 0 ? ' dashboard-grid' : ''}`}>
                <MonitorDashboard
                  monitors={monitors}
                  recentByMonitor={recentByMonitor}
                  uptimeByMonitor={uptimeByMonitor}
                  hoveredMonitorId={hoveredMonitorId}
                  onHoverMonitor={setHoveredMonitorId}
                  onSelect={(id) => navigate('monitors', id)}
                  onRefresh={loadData}
                />

                {monitors.length > 0 && (
                  <GlobalGlobe
                    monitors={monitors}
                    hoveredMonitorId={hoveredMonitorId}
                    onHoverMonitor={setHoveredMonitorId}
                    onSelect={(id) => navigate('monitors', id)}
                  />
                )}
              </div>
            )}
          </>
        ) : (
          <section className="card dash-enter">
            <div className="section-header">
              <h2>Incidents <span className="mono muted">({incidents.length})</span></h2>
              <button type="button" className="btn-ghost" onClick={loadData}>
                Refresh
              </button>
            </div>
            {incidents.length === 0 ? (
              <div className="empty-state">
                No downtime recorded — all endpoints have stayed healthy.
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Site</th>
                      <th>Status</th>
                      <th>Opened</th>
                      <th>Resolved</th>
                      <th>Cause</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incidents.map((inc) => (
                      <tr
                        key={inc.id}
                        className="clickable"
                        onClick={() => navigate('monitors', inc.monitorId)}
                      >
                        <td className="fw-600">
                          {monitorNameById.get(inc.monitorId) ?? `Monitor #${inc.monitorId}`}
                        </td>
                        <td>
                          <span
                            className={
                              inc.status === 'OPEN' ? 'badge badge-down' : 'badge badge-up'
                            }
                          >
                            {inc.status}
                          </span>
                        </td>
                        <td className="mono" title={new Date(inc.openedAt).toLocaleString()}>
                          {formatFriendlyDate(inc.openedAt)}
                        </td>
                        <td
                          className="mono"
                          title={inc.resolvedAt ? new Date(inc.resolvedAt).toLocaleString() : undefined}
                        >
                          {inc.resolvedAt ? formatFriendlyDate(inc.resolvedAt) : 'Ongoing'}
                        </td>
                        <td className="muted">{inc.lastError ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>

      <footer className="app-footer mono muted">
        <span>Built by maahdichebbi</span>
        <span>·</span>
        <a
          href="https://github.com/maahdichebbi/pulseops"
          target="_blank"
          rel="noreferrer"
          className="footer-link"
        >
          GitHub
        </a>
        <span>·</span>
        <span>v1.0.0</span>
      </footer>
    </div>
  );
}

export default App;
