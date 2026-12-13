import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, LogOut, RefreshCw, TriangleAlert } from 'lucide-react';
import { SESSION_EXPIRED_EVENT, authApi, clearToken, getToken, incidentsApi, monitorsApi } from './api/client';
import type { CheckResult, Incident, Monitor, UptimeResponse, UserProfile } from './api/types';
import { AuthForm } from './components/AuthForm';
import { ConnectionBanner } from './components/ConnectionBanner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GlobalGlobe } from './components/GlobalGlobe';
import { IncidentsView } from './components/IncidentsView';
import { MonitorDashboard } from './components/MonitorDashboard';
import { MonitorDetail } from './components/MonitorDetail';
import { Tooltip } from './components/Tooltip';
import { setFavicon } from './utils/favicon';
import { prefersReducedMotion, usePrefersReducedMotion } from './utils/motion';
import './App.css';

type Tab = 'monitors' | 'incidents';

/** How many recent incidents the dashboard loads. */
const INCIDENT_PAGE_SIZE = 30;

/**
 * Polling cadence. A hidden tab keeps polling, more slowly, because the tab title and
 * favicon are how a background tab tells you a site went down.
 */
const POLL_VISIBLE_MS = 15_000;
const POLL_HIDDEN_MS = 60_000;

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
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const start = prevRef.current;
    if (start === target) return;
    if (reducedMotion) {
      prevRef.current = target;
      return;
    }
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
  }, [target, durationMs, reducedMotion]);

  return reducedMotion ? target : value;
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
  const [connectionLost, setConnectionLost] = useState(false);
  /** Shown on the sign-in screen, e.g. after the session expired. */
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [me, monPage, incPage] = await Promise.all([
        authApi.me(),
        monitorsApi.list(0, 50),
        incidentsApi.listAll(0, INCIDENT_PAGE_SIZE),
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
      setConnectionLost(false);
    } catch {
      if (!getToken()) {
        // apiFetch clears the token on 401: the session expired, so sign out.
        setAuthenticated(false);
      } else {
        // Anything else (network error, proxy 502, timeout) means the data on screen
        // is no longer live. Keep it, but say so loudly instead of showing stale green.
        setConnectionLost(true);
      }
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    void loadData();

    // One timer, re-armed after each poll, so the cadence follows tab visibility.
    // `generation` makes sure only one polling loop is ever alive: starting a new loop
    // invalidates an older one whose request is still in flight. `cancelled` stops
    // re-arming after unmount/logout.
    let timer = 0;
    let generation = 0;
    let cancelled = false;

    const schedule = (gen: number) => {
      if (cancelled || gen !== generation) return;
      const delay = document.visibilityState === 'visible' ? POLL_VISIBLE_MS : POLL_HIDDEN_MS;
      timer = window.setTimeout(async () => {
        await loadData();
        schedule(gen);
      }, delay);
    };

    // Coming back to the tab: refresh at once, then resume the fast cadence.
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(timer);
      const gen = ++generation;
      void loadData().then(() => schedule(gen));
    };

    schedule(generation);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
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
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  const resetSession = useCallback(() => {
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
    setConnectionLost(false);
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  function handleLogout() {
    resetSession();
    setAuthNotice(null);
  }

  // Any API call that gets 401 (token expired after 60 min) signs out with an explanation,
  // instead of silently dropping the user back on the sign-in screen.
  useEffect(() => {
    function handleExpired() {
      resetSession();
      setAuthNotice('Your session expired. Please sign in again.');
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, handleExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleExpired);
  }, [resetSession]);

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

  // Tab title + favicon carry status, so a background tab still tells you something broke.
  useEffect(() => {
    if (!authenticated) {
      document.title = 'PulseOps';
      setFavicon('ok');
      return;
    }
    if (connectionLost) {
      document.title = '(offline) PulseOps';
      setFavicon('stale');
    } else if (downCount > 0) {
      document.title = `(${downCount} down) PulseOps`;
      setFavicon('down');
    } else {
      document.title = 'PulseOps';
      setFavicon('ok');
    }
  }, [authenticated, connectionLost, downCount]);

  if (!authenticated) {
    return (
      <AuthForm
        notice={authNotice}
        onAuthenticated={() => {
          setAuthNotice(null);
          setInitialLoading(true);
          setAuthenticated(true);
        }}
      />
    );
  }

  const selectedMonitor = monitors.find((m) => m.id === selectedId) ?? null;
  const monitorNameById = new Map(monitors.map((m) => [m.id, m.name]));

  const heroState = connectionLost
    ? 'stale'
    : downCount > 0
    ? 'down'
    : pendingCount > 0 || monitors.length === 0
    ? 'degraded'
    : 'up';
  const heroTitle = connectionLost
    ? 'Status unknown: cannot reach PulseOps'
    : monitors.length === 0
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
              <Activity size={15} aria-hidden="true" />
              Monitors
            </button>
            <button
              type="button"
              className={`nav-pill ${tab === 'incidents' ? 'active' : ''}`}
              onClick={() => navigate('incidents', null)}
            >
              <TriangleAlert size={15} aria-hidden="true" />
              Incidents
              {openIncidents > 0 && <span className="nav-count">{openIncidents}</span>}
            </button>
          </nav>
        </div>

        <div className="topbar-right">
          {user?.email === 'demo@pulseops.dev' && (
            <Tooltip content="Shared live demo sandbox: anyone can sign in to this account">
              <span className="demo-pill" tabIndex={0}>
                DEMO
              </span>
            </Tooltip>
          )}
          <Tooltip
            content={
              lastSyncedAt
                ? `Last synced at ${lastSyncedAt.toLocaleTimeString()} · auto-refreshes every 15s`
                : 'Fetch the latest status now'
            }
          >
            <button
              type="button"
              className="btn-ghost sync-btn"
              disabled={syncing}
              onClick={handleManualSync}
            >
              <RefreshCw size={14} className={`sync-icon ${syncing ? 'spinning' : ''}`} aria-hidden="true" />
              {syncing ? 'Syncing' : 'Sync'}
            </button>
          </Tooltip>
          {user && <span className="user-pill">{user.email}</span>}
          <button type="button" className="btn-ghost" onClick={handleLogout}>
            <LogOut size={14} aria-hidden="true" />
            Sign out
          </button>
        </div>
      </header>

      <main className="container stack-lg">
        {connectionLost && (
          <ConnectionBanner lastSyncedAt={lastSyncedAt} retrying={syncing} onRetry={handleManualSync} />
        )}

        {tab === 'monitors' && selectedMonitor ? (
          <MonitorDetail
            key={selectedMonitor.id}
            monitor={selectedMonitor}
            onBack={() => navigate('monitors', null)}
            onDeleted={() => navigate('monitors', null)}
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
                  // The globe is decoration: if it ever fails (old browser, no canvas), drop it, keep the app.
                  <ErrorBoundary fallback={null}>
                    <GlobalGlobe
                      monitors={monitors}
                      hoveredMonitorId={hoveredMonitorId}
                      onHoverMonitor={setHoveredMonitorId}
                      onSelect={(id) => navigate('monitors', id)}
                    />
                  </ErrorBoundary>
                )}
              </div>
            )}
          </>
        ) : (
          <IncidentsView
            incidents={incidents}
            pageSize={INCIDENT_PAGE_SIZE}
            monitorNameById={monitorNameById}
            onSelectMonitor={(id) => navigate('monitors', id)}
            onRefresh={loadData}
          />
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
