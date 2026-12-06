import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError, monitorsApi } from '../api/client';
import type { CheckResult, Monitor, UptimeResponse } from '../api/types';

interface MonitorDashboardProps {
  monitors: Monitor[];
  recentByMonitor: Record<number, CheckResult[]>;
  uptimeByMonitor: Record<number, UptimeResponse>;
  hoveredMonitorId?: number | null;
  onHoverMonitor?: (id: number | null) => void;
  onSelect: (id: number) => void;
  onRefresh: () => Promise<void>;
}

function formatCountdown(m: Monitor, nowMs: number): string {
  if (!m.enabled) return 'Paused';
  if (!m.lastCheckedAt) return 'Checking soon';
  const nextMs = new Date(m.lastCheckedAt).getTime() + m.intervalMinutes * 60_000;
  const remSec = Math.max(0, Math.ceil((nextMs - nowMs) / 1000));
  if (remSec === 0) return 'Due now';
  const mins = Math.floor(remSec / 60);
  const secs = String(remSec % 60).padStart(2, '0');
  return `next check in ${mins}:${secs}`;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function formatUptime(pct: number | null | undefined): string {
  if (pct == null) return '—';
  return `${pct.toFixed(pct === 100 ? 0 : 1)}%`;
}

function MiniSparkline({ checks }: { checks: CheckResult[] }) {
  const points = checks
    .map((c) => c.latencyMs)
    .filter((ms): ms is number => ms != null);
  if (points.length < 2) return null;

  const w = 52;
  const h = 18;
  const pad = 2;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = Math.max(1, max - min);

  const coords = points
    .map((val, i) => {
      const x = pad + (i / (points.length - 1)) * (w - pad * 2);
      const y = h - pad - ((val - min) / range) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className="mini-sparkline"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke="#34d399"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords}
      />
    </svg>
  );
}

type StatusFilter = 'ALL' | 'UP' | 'DOWN' | 'PAUSED';

export function MonitorDashboard({
  monitors,
  recentByMonitor,
  uptimeByMonitor,
  hoveredMonitorId = null,
  onHoverMonitor,
  onSelect,
  onRefresh,
}: MonitorDashboardProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<Monitor | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState(5);
  const [timeoutSeconds, setTimeoutSeconds] = useState(10);
  const [failureThreshold, setFailureThreshold] = useState(3);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const prevLatestCheckRef = useRef<Record<number, number>>({});
  const [pulsingCheckByMonitor, setPulsingCheckByMonitor] = useState<Record<number, number>>({});

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const newlyLanded: Record<number, number> = {};
    for (const m of monitors) {
      const latestId = recentByMonitor[m.id]?.[0]?.id;
      if (latestId == null) continue;
      const prevId = prevLatestCheckRef.current[m.id];
      if (prevId != null && prevId !== latestId) {
        newlyLanded[m.id] = latestId;
      }
      prevLatestCheckRef.current[m.id] = latestId;
    }
    if (Object.keys(newlyLanded).length > 0) {
      setPulsingCheckByMonitor((prev) => ({ ...prev, ...newlyLanded }));
    }
  }, [monitors, recentByMonitor]);

  useEffect(() => {
    if (openMenuId == null) return;
    function handleDocClick() {
      setOpenMenuId(null);
    }
    function handleKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') setOpenMenuId(null);
    }
    document.addEventListener('click', handleDocClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleDocClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  // Track previous statuses so only a real UP -> DOWN transition triggers the flip pulse
  const prevStatusRef = useRef<Record<number, Monitor['lastStatus']>>({});
  const [flippedDownIds, setFlippedDownIds] = useState<Record<number, boolean>>({});

  useEffect(() => {
    const nextFlipped: Record<number, boolean> = {};
    for (const m of monitors) {
      const prev = prevStatusRef.current[m.id];
      if (prev === 'UP' && m.lastStatus === 'DOWN') {
        nextFlipped[m.id] = true;
      }
      prevStatusRef.current[m.id] = m.lastStatus;
    }
    if (Object.keys(nextFlipped).length > 0) {
      setFlippedDownIds(nextFlipped);
    }
  }, [monitors]);

  function openCreateModal() {
    setEditingMonitor(null);
    setName('');
    setUrl('');
    setIntervalMinutes(5);
    setTimeoutSeconds(10);
    setFailureThreshold(3);
    setError(null);
    setFieldErrors([]);
    setShowModal(true);
  }

  function openEditModal(m: Monitor) {
    setEditingMonitor(m);
    setName(m.name);
    setUrl(m.url);
    setIntervalMinutes(m.intervalMinutes);
    setTimeoutSeconds(m.timeoutSeconds);
    setFailureThreshold(m.failureThreshold);
    setError(null);
    setFieldErrors([]);
    setShowModal(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors([]);
    setSubmitting(true);

    try {
      const payload = {
        name,
        url,
        intervalMinutes,
        timeoutSeconds,
        failureThreshold,
      };
      if (editingMonitor) {
        await monitorsApi.update(editingMonitor.id, payload);
      } else {
        await monitorsApi.create(payload);
      }
      setName('');
      setUrl('');
      setEditingMonitor(null);
      setShowModal(false);
      await onRefresh();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
        setFieldErrors(err.fieldErrors.map((f) => `${f.field}: ${f.message}`));
      } else {
        setError('Could not reach the PulseOps API to save this monitor.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCheckNow(m: Monitor) {
    setActionError(null);
    setBusyId(m.id);
    try {
      await monitorsApi.checkNow(m.id);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof ApiRequestError ? err.message : 'Check failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(m: Monitor) {
    setActionError(null);
    setBusyId(m.id);
    try {
      if (m.enabled) {
        await monitorsApi.pause(m.id);
      } else {
        await monitorsApi.resume(m.id);
      }
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof ApiRequestError ? err.message : 'Could not update monitor state.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(m: Monitor) {
    if (!window.confirm(`Delete monitor "${m.name}"? This also removes its check history and incidents.`)) {
      return;
    }
    setActionError(null);
    setBusyId(m.id);
    try {
      await monitorsApi.remove(m.id);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof ApiRequestError ? err.message : 'Could not delete monitor.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRefreshClick() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  function statusBadge(m: Monitor) {
    if (!m.enabled) {
      return (
        <span className="badge badge-paused">
          <span className="dot dot-paused" />
          PAUSED
        </span>
      );
    }
    if (m.lastStatus === 'UP') {
      return (
        <span className="badge badge-up">
          <span className="dot dot-up" />
          UP
        </span>
      );
    }
    if (m.lastStatus === 'DOWN') {
      return (
        <span className={`badge badge-down ${flippedDownIds[m.id] ? 'badge-flip-down' : ''}`}>
          <span className="dot dot-down" />
          DOWN
        </span>
      );
    }
    return (
      <span className="badge badge-degraded">
        <span className="dot dot-degraded" />
        PENDING
      </span>
    );
  }

  const upCount = monitors.filter((m) => m.enabled && m.lastStatus === 'UP').length;
  const downCount = monitors.filter((m) => m.enabled && m.lastStatus === 'DOWN').length;
  const pausedCount = monitors.filter((m) => !m.enabled).length;

  const query = searchQuery.trim().toLowerCase();
  const filteredMonitors = monitors.filter((m) => {
    if (statusFilter === 'UP' && !(m.enabled && m.lastStatus === 'UP')) return false;
    if (statusFilter === 'DOWN' && !(m.enabled && m.lastStatus === 'DOWN')) return false;
    if (statusFilter === 'PAUSED' && m.enabled) return false;
    if (query && !m.name.toLowerCase().includes(query) && !m.url.toLowerCase().includes(query)) {
      return false;
    }
    return true;
  });

  return (
    <>
      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="modal-card stack" onClick={(e) => e.stopPropagation()}>
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 style={{ margin: 0 }}>
                {editingMonitor ? 'Edit monitor' : 'Add site to monitor'}
              </h2>
              <button type="button" className="btn-ghost" onClick={() => setShowModal(false)}>
                Close
              </button>
            </div>

            <form onSubmit={handleSave} className="stack">
              <label className="field">
                <span>Site name</span>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="GitHub API"
                />
              </label>

              <label className="field">
                <span>HTTPS or HTTP URL</span>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://api.github.com"
                />
              </label>

              <div className="form-row-3">
                <label className="field">
                  <span>Interval (min)</span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={intervalMinutes}
                    onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                  />
                </label>

                <label className="field">
                  <span>Timeout (sec)</span>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={timeoutSeconds}
                    onChange={(e) => setTimeoutSeconds(Number(e.target.value))}
                  />
                </label>

                <label className="field">
                  <span>Failure threshold</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={failureThreshold}
                    onChange={(e) => setFailureThreshold(Number(e.target.value))}
                  />
                </label>
              </div>

              {error && (
                <div className="alert-error">
                  <div>{error}</div>
                  {fieldErrors.map((fe) => (
                    <div key={fe} className="field-err mono">{fe}</div>
                  ))}
                </div>
              )}

              <div className="modal-actions">
                <button type="button" className="btn-ghost" onClick={() => setShowModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={submitting}>
                  {submitting
                    ? 'Saving...'
                    : editingMonitor
                    ? 'Save changes'
                    : 'Start monitoring'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <section className="card monitors-card">
        <div className="section-header">
          <h2>Monitored sites <span className="mono muted">({monitors.length})</span></h2>
          <div className="toolbar">
            <button
              type="button"
              className="btn-ghost"
              disabled={refreshing}
              onClick={handleRefreshClick}
            >
              {refreshing ? 'Syncing...' : 'Refresh'}
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={openCreateModal}
            >
              + Add site
            </button>
          </div>
        </div>

        {actionError && (
          <div className="alert-error" style={{ marginBottom: '0.85rem' }}>
            {actionError}
          </div>
        )}

        {monitors.length > 0 && (
          <div className="filter-bar">
            <div className="filter-pills" role="group" aria-label="Filter monitors by status">
              <button
                type="button"
                className={`filter-pill${statusFilter === 'ALL' ? ' active' : ''}`}
                onClick={() => setStatusFilter('ALL')}
              >
                All <span className="mono">{monitors.length}</span>
              </button>
              <button
                type="button"
                className={`filter-pill${statusFilter === 'UP' ? ' active' : ''}`}
                onClick={() => setStatusFilter('UP')}
              >
                Up <span className="mono">{upCount}</span>
              </button>
              <button
                type="button"
                className={`filter-pill${statusFilter === 'DOWN' ? ' active' : ''}`}
                onClick={() => setStatusFilter('DOWN')}
              >
                Down <span className="mono">{downCount}</span>
              </button>
              <button
                type="button"
                className={`filter-pill${statusFilter === 'PAUSED' ? ' active' : ''}`}
                onClick={() => setStatusFilter('PAUSED')}
              >
                Paused <span className="mono">{pausedCount}</span>
              </button>
            </div>

            <input
              type="search"
              className="search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search sites..."
              aria-label="Search monitors"
            />
          </div>
        )}

        {monitors.length === 0 ? (
          <div className="empty-state">
            Nothing to show yet — add your first site to start monitoring.
          </div>
        ) : filteredMonitors.length === 0 ? (
          <div className="empty-state">
            No monitors match your filter.{' '}
            <button
              type="button"
              className="btn-ghost"
              style={{ marginLeft: '0.5rem' }}
              onClick={() => { setStatusFilter('ALL'); setSearchQuery(''); }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="table-wrap monitors-table-wrap">
            <table className="monitors-table">
              <thead>
                <tr>
                  <th>State</th>
                  <th>Site</th>
                  <th>Uptime</th>
                  <th>Recent checks</th>
                  <th>Latency</th>
                  <th>Last checked</th>
                  <th style={{ textAlign: 'right' }}>Controls</th>
                </tr>
              </thead>
              <tbody>
                {filteredMonitors.map((m) => {
                  const history = [...(recentByMonitor[m.id] ?? [])].slice(0, 20).reverse();
                  const emptySlots = Math.max(0, 20 - history.length);
                  const uptime = uptimeByMonitor[m.id];
                  const up24 = uptime?.last24Hours?.uptimePercentage;
                  const up30 = uptime?.last30Days?.uptimePercentage;
                  const uptimeClass =
                    up24 == null
                      ? 'muted'
                      : up24 >= 99
                      ? 'uptime-good'
                      : up24 >= 95
                      ? 'uptime-warn'
                      : 'uptime-bad';

                  const ageHours = Math.max(
                    1,
                    Math.floor((nowMs - new Date(m.createdAt).getTime()) / 3_600_000)
                  );
                  const uptimeHistoryTitle = [
                    `24h: ${formatUptime(up24)} · 30d: ${formatUptime(up30)}`,
                    ageHours < 720
                      ? `based on ${ageHours} ${ageHours === 1 ? 'hour' : 'hours'} of history`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  const pulsingId = pulsingCheckByMonitor[m.id];

                  return (
                    <tr
                      key={m.id}
                      className={`clickable${hoveredMonitorId === m.id ? ' row-highlighted' : ''}`}
                      onMouseEnter={() => onHoverMonitor?.(m.id)}
                      onMouseLeave={() => onHoverMonitor?.(null)}
                      onClick={() => onSelect(m.id)}
                    >
                      <td data-label="State">{statusBadge(m)}</td>
                      <td data-label="Site" className="site-cell">
                        <div className="fw-600">{m.name}</div>
                        <div className="mono muted" style={{ fontSize: '0.76rem' }}>{m.url}</div>
                      </td>
                      <td data-label="Uptime (24h)" className="mono uptime-cell" title={uptimeHistoryTitle}>
                        <span className={uptimeClass}>{formatUptime(up24)}</span>
                      </td>
                      <td data-label="Recent checks">
                        <div className="timeline-strip" title="Last 20 checks (oldest → newest)">
                          {Array.from({ length: emptySlots }).map((_, idx) => (
                            <div key={`e-${idx}`} className="tl-cell tl-empty" />
                          ))}
                          {history.map((r) => (
                            <div
                              key={r.id}
                              className={`tl-cell ${r.success ? 'tl-up' : 'tl-down'}${
                                r.id === pulsingId ? ' tl-new-pulse' : ''
                              }`}
                              title={`${r.success ? 'UP' : 'DOWN'} · HTTP ${r.statusCode ?? '—'} · ${r.latencyMs ?? 0} ms · ${new Date(r.checkedAt).toLocaleTimeString()}`}
                            />
                          ))}
                        </div>
                      </td>
                      <td data-label="Latency" className="mono">
                        <div className="latency-cell">
                          <span>{m.lastResponseMs != null ? `${m.lastResponseMs} ms` : '—'}</span>
                          <MiniSparkline checks={history} />
                        </div>
                      </td>
                      <td
                        data-label="Last checked"
                        className="mono muted last-checked-cell"
                        title={
                          m.lastCheckedAt
                            ? `${new Date(m.lastCheckedAt).toLocaleString()} · ${formatCountdown(m, nowMs)}`
                            : formatCountdown(m, nowMs)
                        }
                      >
                        {formatRelativeTime(m.lastCheckedAt)}
                      </td>
                      <td className="actions" onClick={(e) => e.stopPropagation()}>
                        <div className="actions-inner">
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => onSelect(m.id)}
                          >
                            Inspect
                          </button>
                          <div className="row-menu-wrap">
                            <button
                              type="button"
                              className="btn-ghost row-menu-btn"
                              aria-label={`More actions for ${m.name}`}
                              aria-expanded={openMenuId === m.id}
                              disabled={busyId === m.id}
                              onClick={() => setOpenMenuId(openMenuId === m.id ? null : m.id)}
                            >
                              ⋯
                            </button>
                            {openMenuId === m.id && (
                              <div className="row-menu" role="menu">
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item"
                                  onClick={() => { setOpenMenuId(null); void handleCheckNow(m); }}
                                >
                                  Check now
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item"
                                  onClick={() => { setOpenMenuId(null); openEditModal(m); }}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item"
                                  onClick={() => { setOpenMenuId(null); void handleToggle(m); }}
                                >
                                  {m.enabled ? 'Pause' : 'Resume'}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item row-menu-danger"
                                  onClick={() => { setOpenMenuId(null); void handleDelete(m); }}
                                >
                                  Delete
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
