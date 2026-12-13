import { useEffect, useRef, useState } from 'react';
import type { CheckResult, Monitor, UptimeResponse } from '../api/types';
import {
  ArrowUpDown,
  ChevronRight,
  Ellipsis,
  Pause,
  Pencil,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  SearchX,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { CheckTip } from './CheckTip';
import {
  checkNowWithFeedback,
  deleteMonitorWithFeedback,
  toggleMonitorWithFeedback,
} from './feedback-actions';
import { MonitorFormModal } from './MonitorFormModal';
import { StatusBadge } from './StatusBadge';
import { EmptyState } from './EmptyState';
import { SelectMenu, type SelectOption } from './SelectMenu';
import { Tooltip } from './Tooltip';
import { useFeedback } from './feedback-context';

interface MonitorDashboardProps {
  monitors: Monitor[];
  recentByMonitor: Record<number, CheckResult[]>;
  uptimeByMonitor: Record<number, UptimeResponse>;
  hoveredMonitorId?: number | null;
  onHoverMonitor?: (id: number | null) => void;
  onSelect: (id: number) => void;
  onRefresh: () => Promise<void>;
}

type SortKey = 'status' | 'name' | 'uptime' | 'latency';

const SORT_STORAGE_KEY = 'pulseops_monitor_sort';
const SORT_OPTIONS: SelectOption<SortKey>[] = [
  { value: 'status', label: 'Status', hint: 'Down first' },
  { value: 'name', label: 'Name', hint: 'A to Z' },
  { value: 'uptime', label: 'Uptime', hint: 'Lowest first' },
  { value: 'latency', label: 'Latency', hint: 'Slowest first' },
];

function loadSortKey(): SortKey {
  const saved = window.localStorage.getItem(SORT_STORAGE_KEY);
  return SORT_OPTIONS.some((o) => o.value === saved) ? (saved as SortKey) : 'status';
}

/** Lower = needs attention sooner. */
function statusRank(m: Monitor): number {
  if (!m.enabled) return 3;
  if (m.lastStatus === 'DOWN') return 0;
  if (m.lastStatus == null) return 1;
  return 2;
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
  const { toast, confirm } = useFeedback();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>(loadSortKey);
  /** null = closed, 'new' = add form, a monitor = edit form. */
  const [formTarget, setFormTarget] = useState<Monitor | 'new' | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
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
    setFormTarget('new');
  }

  function openEditModal(m: Monitor) {
    setFormTarget(m);
  }

  async function handleCheckNow(m: Monitor) {
    setBusyId(m.id);
    try {
      if (await checkNowWithFeedback(m, toast)) {
        await onRefresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(m: Monitor) {
    setBusyId(m.id);
    try {
      if (await toggleMonitorWithFeedback(m, toast)) await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(m: Monitor) {
    setBusyId(m.id);
    try {
      if (await deleteMonitorWithFeedback(m, { toast, confirm })) await onRefresh();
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

  const byName = (a: Monitor, b: Monitor) => a.name.localeCompare(b.name);
  const uptimeOf = (m: Monitor) => uptimeByMonitor[m.id]?.last24Hours?.uptimePercentage;
  const sortedMonitors = [...filteredMonitors].sort((a, b) => {
    switch (sortKey) {
      case 'status':
        return statusRank(a) - statusRank(b) || byName(a, b);
      case 'uptime':
        // Lowest uptime first; monitors with no data yet go last.
        return (uptimeOf(a) ?? 101) - (uptimeOf(b) ?? 101) || byName(a, b);
      case 'latency':
        // Slowest first; never-checked go last.
        return (b.lastResponseMs ?? -1) - (a.lastResponseMs ?? -1) || byName(a, b);
      default:
        return byName(a, b);
    }
  });

  function handleSortChange(next: SortKey) {
    setSortKey(next);
    window.localStorage.setItem(SORT_STORAGE_KEY, next);
  }

  return (
    <>
      {formTarget && (
        <MonitorFormModal
          monitor={formTarget === 'new' ? null : formTarget}
          onClose={() => setFormTarget(null)}
          onSaved={onRefresh}
        />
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
              <RefreshCw size={14} className={refreshing ? 'spinning' : undefined} aria-hidden="true" />
              {refreshing ? 'Syncing...' : 'Refresh'}
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={openCreateModal}
            >
              <Plus size={15} aria-hidden="true" />
              Add site
            </button>
          </div>
        </div>

        {monitors.length > 0 && (
          <div className="filter-bar">
            <div className="filter-pills" role="group" aria-label="Filter monitors by status">
              <button
                type="button"
                className={`filter-pill${statusFilter === 'ALL' ? ' active' : ''}`}
                aria-pressed={statusFilter === 'ALL'}
                onClick={() => setStatusFilter('ALL')}
              >
                All <span className="filter-count mono">{monitors.length}</span>
              </button>
              <button
                type="button"
                className={`filter-pill${statusFilter === 'UP' ? ' active' : ''}`}
                aria-pressed={statusFilter === 'UP'}
                onClick={() => setStatusFilter('UP')}
              >
                <span className="dot dot-up" aria-hidden="true" />
                Up <span className="filter-count mono">{upCount}</span>
              </button>
              <button
                type="button"
                className={`filter-pill${statusFilter === 'DOWN' ? ' active' : ''}`}
                aria-pressed={statusFilter === 'DOWN'}
                onClick={() => setStatusFilter('DOWN')}
              >
                <span className="dot dot-down" aria-hidden="true" />
                Down <span className="filter-count mono">{downCount}</span>
              </button>
              <button
                type="button"
                className={`filter-pill${statusFilter === 'PAUSED' ? ' active' : ''}`}
                aria-pressed={statusFilter === 'PAUSED'}
                onClick={() => setStatusFilter('PAUSED')}
              >
                <span className="dot dot-paused" aria-hidden="true" />
                Paused <span className="filter-count mono">{pausedCount}</span>
              </button>
            </div>

            <div className="filter-bar-right">
              <SelectMenu
                value={sortKey}
                options={SORT_OPTIONS}
                onChange={handleSortChange}
                prefix="Sort"
                icon={<ArrowUpDown size={14} aria-hidden="true" />}
                ariaLabel="Sort monitors"
              />
              <div className="search-field">
                <Search size={14} className="search-field-icon" aria-hidden="true" />
                <input
                  type="text"
                  className="search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setSearchQuery('');
                  }}
                  placeholder="Search sites"
                  aria-label="Search monitors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {monitors.length === 0 ? (
          <EmptyState
            icon={Radar}
            title="No sites monitored yet"
            action={
              <button type="button" className="btn-primary" onClick={openCreateModal}>
                <Plus size={15} aria-hidden="true" />
                Add your first site
              </button>
            }
          >
            Add a URL and PulseOps will check it on a schedule and email you when it goes down.
          </EmptyState>
        ) : filteredMonitors.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No monitors match"
            action={
              <button
                type="button"
                className="btn-ghost"
                onClick={() => { setStatusFilter('ALL'); setSearchQuery(''); }}
              >
                Clear filters
              </button>
            }
          >
            Try another status or search term.
          </EmptyState>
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
                {sortedMonitors.map((m) => {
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
                      <td data-label="State">
                        <StatusBadge monitor={m} flash={!!flippedDownIds[m.id]} />
                      </td>
                      <td data-label="Site" className="site-cell">
                        <div className="fw-600">{m.name}</div>
                        <div className="mono muted" style={{ fontSize: '0.76rem' }}>{m.url}</div>
                      </td>
                      <Tooltip content={uptimeHistoryTitle}>
                        <td data-label="Uptime (24h)" className="mono uptime-cell">
                          <span className={uptimeClass}>{formatUptime(up24)}</span>
                        </td>
                      </Tooltip>
                      <td data-label="Recent checks">
                        <div className="timeline-strip" aria-label="Last 20 checks, oldest to newest">
                          {Array.from({ length: emptySlots }).map((_, idx) => (
                            <div key={`e-${idx}`} className="tl-cell tl-empty" />
                          ))}
                          {history.map((r) => (
                            <Tooltip key={r.id} content={<CheckTip check={r} />}>
                              <div
                                className={`tl-cell ${r.success ? 'tl-up' : 'tl-down'}${r.id === pulsingId ? ' tl-new-pulse' : ''
                                  }`}
                              />
                            </Tooltip>
                          ))}
                        </div>
                      </td>
                      <td data-label="Latency" className="mono">
                        <div className="latency-cell">
                          <span>{m.lastResponseMs != null ? `${m.lastResponseMs} ms` : '—'}</span>
                          <MiniSparkline checks={history} />
                        </div>
                      </td>
                      <Tooltip
                        content={
                          m.lastCheckedAt
                            ? `${new Date(m.lastCheckedAt).toLocaleString()} · ${formatCountdown(m, nowMs)}`
                            : formatCountdown(m, nowMs)
                        }
                      >
                        <td data-label="Last checked" className="mono muted last-checked-cell">
                          {formatRelativeTime(m.lastCheckedAt)}
                        </td>
                      </Tooltip>
                      <td className="actions" onClick={(e) => e.stopPropagation()}>
                        <div className="actions-inner">
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => onSelect(m.id)}
                          >
                            Inspect
                            <ChevronRight size={14} aria-hidden="true" />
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
                              <Ellipsis size={16} aria-hidden="true" />
                            </button>
                            {openMenuId === m.id && (
                              <div className="row-menu" role="menu">
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item"
                                  onClick={() => { setOpenMenuId(null); void handleCheckNow(m); }}
                                >
                                  <Zap size={14} aria-hidden="true" />
                                  Check now
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item"
                                  onClick={() => { setOpenMenuId(null); openEditModal(m); }}
                                >
                                  <Pencil size={14} aria-hidden="true" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item"
                                  onClick={() => { setOpenMenuId(null); void handleToggle(m); }}
                                >
                                  {m.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                                  {m.enabled ? 'Pause' : 'Resume'}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="row-menu-item row-menu-danger"
                                  onClick={() => { setOpenMenuId(null); void handleDelete(m); }}
                                >
                                  <Trash2 size={14} aria-hidden="true" />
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
