import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  ExternalLink,
  Hourglass,
  Pause,
  Pencil,
  Play,
  ShieldCheck,
  Timer,
  Trash2,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import { incidentsApi, monitorsApi } from '../api/client';
import type { CheckResult, Incident, Monitor, UptimeResponse } from '../api/types';
import { formatAgo, formatDuration, humanizeCheckError } from '../utils/format';
import { probeDistanceKm } from '../utils/geo';
import { monitorState } from '../utils/monitor';
import { CheckTip } from './CheckTip';
import { EmptyState } from './EmptyState';
import {
  checkNowWithFeedback,
  deleteMonitorWithFeedback,
  toggleMonitorWithFeedback,
} from './feedback-actions';
import { useFeedback } from './feedback-context';
import { MonitorFormModal } from './MonitorFormModal';
import { ResponseChart } from './ResponseChart';
import { ServerMap } from './ServerMap';
import { StatusBadge } from './StatusBadge';
import { Tooltip } from './Tooltip';

interface MonitorDetailProps {
  monitor: Monitor;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  /** Called after the monitor was deleted (the page should close). */
  onDeleted: () => void;
}

/** Checks fetched per page: enough for meaningful avg/p95 and a readable chart. */
const RESULTS_PAGE = 100;
const INCIDENTS_LOADED = 20;
const LOG_STEP = 20;
const DAY_MS = 86_400_000;

// ── Derived numbers ───────────────────────────────────────────────────────────

interface CurrentState {
  /** Headline, e.g. "Up for 3d 4h". */
  text: string;
  tone: 'up' | 'down' | 'muted';
  /** Explains where the number comes from (tooltip). */
  detail?: string;
}

/**
 * How long the monitor has been in its current state.
 * Uses the open incident when down; otherwise the newest failure in the loaded checks
 * or the newest resolved incident, whichever is more recent. Approximate by design:
 * a failure older than the loaded checks and below the alert threshold is not visible here.
 */
function currentState(m: Monitor, results: CheckResult[], incidents: Incident[], nowMs: number): CurrentState {
  const state = monitorState(m);
  if (state === 'paused') return { text: 'Paused: no checks are running', tone: 'muted' };
  if (state === 'pending') return { text: 'Waiting for the first check', tone: 'muted' };

  if (state === 'down') {
    const open = incidents.find((i) => i.status === 'OPEN');
    if (open) {
      return {
        text: `Down for ${formatDuration(nowMs - new Date(open.openedAt).getTime())}`,
        tone: 'down',
        detail: `Incident open since ${new Date(open.openedAt).toLocaleString()}`,
      };
    }
    // Failing, but below the alert threshold: count from the start of the failure streak.
    let start: CheckResult | null = null;
    for (const r of results) {
      if (r.success) break;
      start = r;
    }
    return {
      text: start ? `Down for ${formatDuration(nowMs - new Date(start.checkedAt).getTime())}` : 'Down',
      tone: 'down',
      detail: `Failing, no incident yet: alerts after ${m.failureThreshold} failed checks in a row`,
    };
  }

  // UP
  const failIdx = results.findIndex((r) => !r.success);
  const recoveredAt = failIdx > 0 ? new Date(results[failIdx - 1].checkedAt).getTime() : null;
  const lastResolved = incidents.find((i) => i.resolvedAt)?.resolvedAt;
  const resolvedAt = lastResolved ? new Date(lastResolved).getTime() : null;
  const since = Math.max(recoveredAt ?? 0, resolvedAt ?? 0);

  if (since > 0) {
    return {
      text: `Up for ${formatDuration(nowMs - since)}`,
      tone: 'up',
      detail: `Healthy since ${new Date(since).toLocaleString()}`,
    };
  }
  return {
    text: `Up · no downtime in ${formatDuration(nowMs - new Date(m.createdAt).getTime())}`,
    tone: 'up',
    detail: `No failed checks or incidents since monitoring began (${new Date(m.createdAt).toLocaleDateString()})`,
  };
}

function nextCheckText(m: Monitor, nowMs: number): string | null {
  if (!m.enabled || !m.lastCheckedAt) return null;
  const rem = Math.ceil((new Date(m.lastCheckedAt).getTime() + m.intervalMinutes * 60_000 - nowMs) / 1000);
  if (rem <= 0) return 'next check due now';
  return `next in ${Math.floor(rem / 60)}:${String(rem % 60).padStart(2, '0')}`;
}

function formatPct(pct: number | null | undefined, digits = 2): string {
  return pct == null ? '—' : `${pct.toFixed(pct === 100 ? 0 : digits)}%`;
}

function uptimeTone(pct: number | null | undefined): string {
  if (pct == null) return '';
  return pct >= 99 ? 'uptime-good' : pct >= 95 ? 'uptime-warn' : 'uptime-bad';
}

function latencyTone(ms: number | null): string {
  if (ms == null) return 'muted';
  return ms < 300 ? '' : ms < 1000 ? 'uptime-warn' : 'uptime-bad';
}

function friendlyDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function incidentDuration(inc: Incident, nowMs: number): number {
  const end = inc.resolvedAt ? new Date(inc.resolvedAt).getTime() : nowMs;
  return end - new Date(inc.openedAt).getTime();
}

// ── Page ─────────────────────────────────────────────────────────────────────

export function MonitorDetail({ monitor, onBack, onRefresh, onDeleted }: MonitorDetailProps) {
  const feedback = useFeedback();
  const [uptime, setUptime] = useState<UptimeResponse | null>(null);
  const [results, setResults] = useState<CheckResult[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [pagesLoaded, setPagesLoaded] = useState(1);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<'check' | 'toggle' | 'delete' | null>(null);
  const [editing, setEditing] = useState(false);
  const [logCount, setLogCount] = useState(LOG_STEP);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadDetail = useCallback(
    async (pages: number) => {
      try {
        const [u, r, inc] = await Promise.all([
          monitorsApi.uptime(monitor.id),
          // Re-fetch everything already shown in one request, so polling never drops "Show more" rows.
          monitorsApi.results(monitor.id, 0, RESULTS_PAGE * pages),
          incidentsApi.listForMonitor(monitor.id, 0, INCIDENTS_LOADED),
        ]);
        setUptime(u);
        setResults(r.content);
        setTotalResults(r.totalElements);
        setIncidents(inc.content);
        setLoadError(false);
      } catch {
        setLoadError(true);
      } finally {
        setLoading(false);
      }
    },
    [monitor.id]
  );

  // Reload whenever a new check lands (App polls the monitor list).
  useEffect(() => {
    void loadDetail(pagesLoaded);
    // pagesLoaded is read, not tracked: "Show more" loads its own page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadDetail, monitor.lastCheckedAt, monitor.enabled]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  async function handleCheckNow() {
    setBusy('check');
    try {
      if (await checkNowWithFeedback(monitor, feedback.toast)) {
        await Promise.all([onRefresh(), loadDetail(pagesLoaded)]);
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleToggle() {
    setBusy('toggle');
    try {
      if (await toggleMonitorWithFeedback(monitor, feedback.toast)) await onRefresh();
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete() {
    setBusy('delete');
    try {
      if (await deleteMonitorWithFeedback(monitor, feedback)) {
        onDeleted();
        await onRefresh();
        return;
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleShowMore() {
    const next = logCount + LOG_STEP;
    if (next > results.length && results.length < totalResults) {
      setLoadingMore(true);
      try {
        const page = await monitorsApi.results(monitor.id, pagesLoaded, RESULTS_PAGE);
        setResults((prev) => {
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...page.content.filter((r) => !seen.has(r.id))];
        });
        setPagesLoaded((p) => p + 1);
      } catch {
        feedback.toast('Could not load older checks.', 'error');
      } finally {
        setLoadingMore(false);
      }
    }
    setLogCount(next);
  }

  const state = currentState(monitor, results, incidents, nowMs);
  const nextCheck = nextCheckText(monitor, nowMs);

  // Stats over the most recent page only, so the window is stable as the log grows.
  const recent = results.slice(0, RESULTS_PAGE);
  const latencies = recent
    .filter((r) => r.success && r.latencyMs != null)
    .map((r) => r.latencyMs as number)
    .sort((a, b) => a - b);
  const avgMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
  const p95Ms = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : null;
  const windowLabel =
    recent.length > 1
      ? `last ${recent.length} checks · ${formatDuration(nowMs - new Date(recent[recent.length - 1].checkedAt).getTime())}`
      : null;

  const incidents30d = incidents.filter((i) => nowMs - new Date(i.openedAt).getTime() <= 30 * DAY_MS);
  const resolved30d = incidents30d.filter((i) => i.resolvedAt);
  const mttrMs = resolved30d.length
    ? resolved30d.reduce((sum, i) => sum + incidentDuration(i, nowMs), 0) / resolved30d.length
    : null;
  const incidentsCapped = incidents30d.length === INCIDENTS_LOADED;

  const distanceKm = probeDistanceKm(monitor);
  const locationLabel = [monitor.geoCity, monitor.geoCountry].filter(Boolean).join(', ');
  const shownLog = results.slice(0, logCount);
  const canShowMore = logCount < results.length || results.length < totalResults;

  return (
    <div className="detail-page dash-enter">
      {editing && (
        <MonitorFormModal monitor={monitor} onClose={() => setEditing(false)} onSaved={onRefresh} />
      )}

      <div className="detail-topbar">
        <button type="button" className="btn-ghost" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          All monitors
        </button>
      </div>

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <header className={`detail-hero detail-hero-${monitorState(monitor)}`}>
        <div className="detail-hero-main">
          <div className="detail-title-row">
            <h1 className="detail-title">{monitor.name}</h1>
            <StatusBadge monitor={monitor} large />
          </div>
          <a href={monitor.url} target="_blank" rel="noreferrer" className="detail-url mono">
            {monitor.url}
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <div className="detail-state-line">
            <Tooltip content={state.detail ?? state.text}>
              <strong className={`detail-state detail-state-${state.tone}`} tabIndex={0}>
                {state.text}
              </strong>
            </Tooltip>
            {monitor.lastCheckedAt && (
              <span className="muted">· checked {formatAgo(monitor.lastCheckedAt, nowMs)}</span>
            )}
            {nextCheck && <span className="muted mono">· {nextCheck}</span>}
          </div>
          <div className="detail-chips">
            <span className="chip">
              <Clock size={12} aria-hidden="true" />
              Every {monitor.intervalMinutes} min
            </span>
            <span className="chip">
              <Timer size={12} aria-hidden="true" />
              {monitor.timeoutSeconds}s timeout
            </span>
            <span className="chip">
              <TriangleAlert size={12} aria-hidden="true" />
              Alert after {monitor.failureThreshold} failed {monitor.failureThreshold === 1 ? 'check' : 'checks'}
            </span>
          </div>
        </div>

        <div className="detail-actions">
          <button type="button" className="btn-primary" disabled={busy != null || !monitor.enabled} onClick={handleCheckNow}>
            <Zap size={14} aria-hidden="true" />
            {busy === 'check' ? 'Checking...' : 'Check now'}
          </button>
          <button type="button" className="btn-ghost" disabled={busy != null} onClick={() => setEditing(true)}>
            <Pencil size={14} aria-hidden="true" />
            Edit
          </button>
          <button type="button" className="btn-ghost" disabled={busy != null} onClick={handleToggle}>
            {monitor.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            {monitor.enabled ? 'Pause' : 'Resume'}
          </button>
          <Tooltip content="Delete monitor">
            <button
              type="button"
              className="btn-danger icon-only"
              disabled={busy != null}
              onClick={handleDelete}
              aria-label={`Delete ${monitor.name}`}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </header>

      {loading ? (
        <DetailSkeleton />
      ) : (
        <>
          {loadError && (
            <div className="alert-error">Could not load this monitor's history. Retrying on the next update.</div>
          )}

          {/* ── Stats ──────────────────────────────────────────────────────── */}
          <div className="detail-stats">
            <div className="stat-tile">
              <span className="stat-label">Uptime · 24h</span>
              <Tooltip
                content={
                  uptime
                    ? `${uptime.last24Hours.successfulChecks} of ${uptime.last24Hours.totalChecks} checks passed in the last 24h`
                    : 'No data'
                }
              >
                <strong className={`stat-value ${uptimeTone(uptime?.last24Hours.uptimePercentage)}`} tabIndex={0}>
                  {formatPct(uptime?.last24Hours.uptimePercentage)}
                </strong>
              </Tooltip>
              <span className="stat-sub mono">
                7d {formatPct(uptime?.last7Days.uptimePercentage)} · 30d {formatPct(uptime?.last30Days.uptimePercentage)}
              </span>
            </div>
            <div className="stat-tile">
              <span className="stat-label">Avg response</span>
              <strong className={`stat-value ${latencyTone(avgMs)}`}>{avgMs != null ? `${avgMs} ms` : '—'}</strong>
              <span className="stat-sub">{windowLabel ?? 'Waiting for checks'}</span>
            </div>
            <div className="stat-tile">
              <span className="stat-label">P95 response</span>
              <strong className={`stat-value ${latencyTone(p95Ms)}`}>{p95Ms != null ? `${p95Ms} ms` : '—'}</strong>
              <span className="stat-sub">95% of checks were faster</span>
            </div>
            <div className="stat-tile">
              <span className="stat-label">Incidents · 30d</span>
              <strong className={`stat-value${incidents30d.length ? ' uptime-bad' : ' uptime-good'}`}>
                {incidents30d.length}
                {incidentsCapped ? '+' : ''}
              </strong>
              <span className="stat-sub">
                {mttrMs != null
                  ? `avg recovery ${formatDuration(mttrMs)}`
                  : incidents30d.length
                    ? 'ongoing'
                    : 'no downtime'}
              </span>
            </div>
          </div>

          <div className="detail-layout">
            {/* ── Main column ─────────────────────────────────────────────── */}
            <div className="detail-main">
              <section className="card">
                <div className="card-head">
                  <h3>Response time</h3>
                  {windowLabel && <span className="muted card-head-meta">{windowLabel}</span>}
                </div>
                <ResponseChart results={recent} />
              </section>

              <section className="card">
                <div className="card-head">
                  <h3>Check log</h3>
                  {totalResults > 0 && (
                    <span className="muted card-head-meta mono">
                      {shownLog.length} of {totalResults.toLocaleString()}
                    </span>
                  )}
                </div>
                {results.length === 0 ? (
                  <EmptyState icon={Hourglass} title="Waiting for the first check">
                    Results appear here automatically.
                  </EmptyState>
                ) : (
                  <>
                    <div className="table-wrap">
                      <table className="log-table">
                        <thead>
                          <tr>
                            <th scope="col">Time</th>
                            <th scope="col">Result</th>
                            <th scope="col">HTTP</th>
                            <th scope="col" className="num">Response</th>
                            <th scope="col">Detail</th>
                          </tr>
                        </thead>
                        <tbody>
                          {shownLog.map((r) => (
                            <tr key={r.id} className={r.success ? undefined : 'log-row-fail'}>
                              <Tooltip content={new Date(r.checkedAt).toLocaleString()}>
                                <td className="mono">{friendlyDate(r.checkedAt)}</td>
                              </Tooltip>
                              <td>
                                <span className="log-result">
                                  <span className={`dot ${r.success ? 'dot-up' : 'dot-down'}`} aria-hidden="true" />
                                  {r.success ? 'Up' : 'Down'}
                                </span>
                              </td>
                              <td className="mono muted">{r.statusCode ?? '—'}</td>
                              <td className={`mono num ${latencyTone(r.latencyMs)}`}>
                                {r.latencyMs != null ? `${r.latencyMs} ms` : '—'}
                              </td>
                              {r.success ? (
                                <td className="muted">OK</td>
                              ) : (
                                <Tooltip content={<CheckTip check={r} />}>
                                  <td className="log-error">{humanizeCheckError(r.errorDetail)}</td>
                                </Tooltip>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {canShowMore && (
                      <div className="log-more">
                        <button type="button" className="btn-ghost" disabled={loadingMore} onClick={handleShowMore}>
                          {loadingMore ? 'Loading...' : 'Show older checks'}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </section>
            </div>

            {/* ── Side column ─────────────────────────────────────────────── */}
            <aside className="detail-side">
              <section className="card">
                <div className="card-head">
                  <h3>Server</h3>
                </div>
                <ServerMap monitor={monitor} />
                <dl className="kv">
                  <div>
                    <dt>IP address</dt>
                    <dd className="mono">{monitor.targetIp ?? 'Not resolved yet'}</dd>
                  </div>
                  <div>
                    <dt>Location</dt>
                    <dd>{locationLabel || 'Unknown'}</dd>
                  </div>
                  <div>
                    <dt>Distance from probe</dt>
                    <dd className="mono">{distanceKm != null ? `${distanceKm.toLocaleString()} km` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Probe</dt>
                    <dd>Vienna (Azure Austria East)</dd>
                  </div>
                  <div>
                    <dt>Monitoring since</dt>
                    <dd>{new Date(monitor.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</dd>
                  </div>
                </dl>
              </section>

              <section className="card">
                <div className="card-head">
                  <h3>Recent incidents</h3>
                </div>
                {incidents.length === 0 ? (
                  <EmptyState icon={ShieldCheck} tone="good" title="No downtime recorded">
                    This endpoint has stayed healthy.
                  </EmptyState>
                ) : (
                  <ul className="incident-list">
                    {incidents.slice(0, 8).map((inc) => {
                      const open = inc.status === 'OPEN';
                      return (
                        <li key={inc.id} className={`incident-item${open ? ' open' : ''}`}>
                          <span className={`dot ${open ? 'dot-down' : 'dot-up'}`} aria-hidden="true" />
                          <div className="incident-body">
                            <div className="incident-top">
                              <strong className={open ? 'text-down' : undefined}>
                                {open ? 'Ongoing' : 'Resolved'}
                              </strong>
                              <span className="mono muted">
                                {open ? 'down for ' : 'lasted '}
                                {formatDuration(incidentDuration(inc, nowMs))}
                              </span>
                            </div>
                            <Tooltip
                              content={
                                <div className="tip-body">
                                  <div className="tip-title">Raw error</div>
                                  <div className="mono tip-raw">{inc.lastError ?? 'Not recorded'}</div>
                                </div>
                              }
                            >
                              <div className="incident-cause" tabIndex={0}>
                                {humanizeCheckError(inc.lastError)}
                              </div>
                            </Tooltip>
                            <div className="incident-when mono">{friendlyDate(inc.openedAt)}</div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="stack-lg" aria-busy="true" aria-label="Loading monitor history">
      <div className="detail-stats">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="stat-tile">
            <span className="skeleton" style={{ width: '45%', height: 12 }} />
            <span className="skeleton" style={{ width: '60%', height: 26 }} />
            <span className="skeleton" style={{ width: '70%', height: 10 }} />
          </div>
        ))}
      </div>
      <div className="detail-layout">
        <div className="detail-main">
          <div className="card">
            <span className="skeleton" style={{ width: '30%', height: 14 }} />
            <span className="skeleton" style={{ width: '100%', height: 220, marginTop: 16 }} />
          </div>
        </div>
        <div className="detail-side">
          <div className="card">
            <span className="skeleton" style={{ width: '100%', height: 160 }} />
          </div>
        </div>
      </div>
    </div>
  );
}
