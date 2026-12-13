import { useEffect, useState, type KeyboardEvent } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { Incident } from '../api/types';
import { formatAgo, formatDuration, humanizeCheckError } from '../utils/format';
import { EmptyState } from './EmptyState';
import { Tooltip } from './Tooltip';

type IncidentFilter = 'ALL' | 'OPEN' | 'RESOLVED';

interface IncidentsViewProps {
  incidents: Incident[];
  /** Number of incidents requested from the API (the list is the most recent N). */
  pageSize: number;
  monitorNameById: Map<number, string>;
  onSelectMonitor: (monitorId: number) => void;
  onRefresh: () => Promise<void>;
}

const WEEK_MS = 7 * 24 * 3_600_000;

function durationMs(inc: Incident, nowMs: number): number {
  const end = inc.resolvedAt ? new Date(inc.resolvedAt).getTime() : nowMs;
  return end - new Date(inc.openedAt).getTime();
}

function formatStart(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function IncidentsView({
  incidents,
  pageSize,
  monitorNameById,
  onSelectMonitor,
  onRefresh,
}: IncidentsViewProps) {
  const [filter, setFilter] = useState<IncidentFilter>('ALL');
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const openIncidents = incidents.filter((i) => i.status === 'OPEN');
  const resolvedIncidents = incidents.filter((i) => i.status === 'RESOLVED');

  // Tick every second only while something is ongoing (live "down for" counters).
  const hasOpen = openIncidents.length > 0;
  useEffect(() => {
    if (!hasOpen) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasOpen]);

  const lastWeek = incidents.filter((i) => nowMs - new Date(i.openedAt).getTime() <= WEEK_MS).length;
  const mttrMs = resolvedIncidents.length
    ? resolvedIncidents.reduce((sum, i) => sum + durationMs(i, nowMs), 0) / resolvedIncidents.length
    : null;

  // Ongoing first (they need attention), then newest first.
  const visible = incidents
    .filter((i) => filter === 'ALL' || i.status === filter)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'OPEN' ? -1 : 1;
      return new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime();
    });

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  function handleRowKey(e: KeyboardEvent, monitorId: number) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectMonitor(monitorId);
    }
  }

  const filters: { key: IncidentFilter; label: string; count: number }[] = [
    { key: 'ALL', label: 'All', count: incidents.length },
    { key: 'OPEN', label: 'Ongoing', count: openIncidents.length },
    { key: 'RESOLVED', label: 'Resolved', count: resolvedIncidents.length },
  ];

  return (
    <section className="card dash-enter stack">
      <div className="section-header">
        <h2>
          Incidents <span className="mono muted">({incidents.length})</span>
        </h2>
        <button type="button" className="btn-ghost" disabled={refreshing} onClick={handleRefresh}>
          <RefreshCw size={14} className={refreshing ? 'spinning' : undefined} aria-hidden="true" />
          {refreshing ? 'Syncing...' : 'Refresh'}
        </button>
      </div>

      {incidents.length === 0 ? (
        <EmptyState icon={ShieldCheck} tone="good" title="No downtime recorded">
          Every endpoint has stayed healthy. Incidents will appear here when a site goes down.
        </EmptyState>
      ) : (
        <>
          <div className="stats-grid">
            <div className={`stat-box${hasOpen ? ' stat-box-alert' : ''}`}>
              <span className="muted stat-label">Ongoing now</span>
              <strong className={hasOpen ? 'text-down' : 'text-up'}>{openIncidents.length}</strong>
              <small className="mono muted">
                {hasOpen ? 'Needs attention' : 'Everything recovered'}
              </small>
            </div>
            <div className="stat-box">
              <span className="muted stat-label">Last 7 days</span>
              <strong>{lastWeek}</strong>
              <small className="mono muted">
                {lastWeek === 1 ? 'incident opened' : 'incidents opened'}
              </small>
            </div>
            <div className="stat-box">
              <span className="muted stat-label">Mean time to recovery</span>
              <strong>{mttrMs != null ? formatDuration(mttrMs) : '—'}</strong>
              <small className="mono muted">
                {resolvedIncidents.length
                  ? `across ${resolvedIncidents.length} resolved`
                  : 'No resolved incidents yet'}
              </small>
            </div>
          </div>

          {incidents.length >= pageSize && (
            <p className="muted stat-caveat">
              Based on the {pageSize} most recent incidents.
            </p>
          )}

          <div className="filter-pills" role="group" aria-label="Filter incidents by status">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`filter-pill${filter === f.key ? ' active' : ''}`}
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label} <span className="mono">{f.count}</span>
              </button>
            ))}
          </div>

          {visible.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              tone={filter === 'OPEN' ? 'good' : 'neutral'}
              title={filter === 'OPEN' ? 'Nothing is down right now' : 'No incidents match this filter'}
            />
          ) : (
            <div className="table-wrap">
              <table className="incidents-table">
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Duration</th>
                    <th>Cause</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((inc) => {
                    const site = monitorNameById.get(inc.monitorId) ?? `Monitor #${inc.monitorId}`;
                    const open = inc.status === 'OPEN';
                    return (
                      <tr
                        key={inc.id}
                        className={`clickable${open ? ' incident-open' : ''}`}
                        tabIndex={0}
                        aria-label={`${site}: ${open ? 'ongoing' : 'resolved'} incident. Open monitor details.`}
                        onClick={() => onSelectMonitor(inc.monitorId)}
                        onKeyDown={(e) => handleRowKey(e, inc.monitorId)}
                      >
                        <td data-label="Site" className="fw-600 incident-site">{site}</td>
                        <td data-label="Status">
                          {open ? (
                            <span className="badge badge-down">
                              <span className="dot dot-down" />
                              ONGOING
                            </span>
                          ) : (
                            <span className="badge badge-up">RESOLVED</span>
                          )}
                        </td>
                        <Tooltip content={`Opened ${new Date(inc.openedAt).toLocaleString()}`}>
                          <td data-label="Started" className="mono">
                            {formatStart(inc.openedAt)}
                            <span className="muted incident-ago"> · {formatAgo(inc.openedAt, nowMs)}</span>
                          </td>
                        </Tooltip>
                        <Tooltip
                          content={
                            inc.resolvedAt
                              ? `Resolved ${new Date(inc.resolvedAt).toLocaleString()}`
                              : 'Still down: the counter is live'
                          }
                        >
                          <td data-label="Duration" className={`mono${open ? ' text-down' : ''}`}>
                            {open ? 'down for ' : ''}
                            {formatDuration(durationMs(inc, nowMs))}
                          </td>
                        </Tooltip>
                        <Tooltip
                          content={
                            <div className="tip-body">
                              <div className="tip-title">Raw error</div>
                              <div className="mono tip-raw">{inc.lastError ?? 'Not recorded'}</div>
                            </div>
                          }
                        >
                          <td data-label="Cause" className="muted">
                            {humanizeCheckError(inc.lastError)}
                          </td>
                        </Tooltip>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
