import { useEffect, useMemo, useState } from 'react';
import { geoDistance, geoGraticule10, geoMercator, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldAtlas from 'world-atlas/countries-110m.json';
import { incidentsApi, monitorsApi } from '../api/client';
import type { CheckResult, Incident, Monitor, UptimeResponse } from '../api/types';

interface MonitorDetailProps {
  monitor: Monitor;
  onBack: () => void;
  onRefresh: () => Promise<void>;
}

function LatencySparkline({ results }: { results: CheckResult[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const points = [...results]
    .reverse()
    .filter((r): r is CheckResult & { latencyMs: number } => r.latencyMs != null);

  if (points.length < 2) {
    return (
      <p className="muted" style={{ margin: 0, fontSize: '0.82rem' }}>
        Waiting for at least 2 completed checks to plot response times.
      </p>
    );
  }

  const width = 440;
  const height = 104;
  const padX = 8;
  const padTop = 10;
  const padBottom = 10;

  const values = points.map((p) => p.latencyMs);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const avg = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
  const sorted = [...values].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const yMax = max > p95 * 2 && p95 > min ? Math.ceil(p95 * 1.25) : max;
  const hasCappedSpikes = max > yMax;
  const range = Math.max(yMax - min, 1);

  const coords = points.map((p, idx) => {
    const x = padX + (idx / (points.length - 1)) * (width - padX * 2);
    const clamped = Math.min(p.latencyMs, yMax);
    const y =
      height -
      padBottom -
      ((clamped - min) / range) * (height - padTop - padBottom);
    return { x, y, point: p, capped: p.latencyMs > yMax };
  });

  const avgY =
    height -
    padBottom -
    ((Math.min(avg, yMax) - min) / range) * (height - padTop - padBottom);

  const linePoints = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');
  const areaPoints = `${padX},${height - padBottom} ${linePoints} ${width - padX},${height - padBottom}`;

  const active = hoverIdx != null ? coords[hoverIdx] : null;

  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h3 style={{ margin: 0 }}>Latency history</h3>
        <span className="mono" style={{ fontSize: '0.78rem' }}>
          {active ? (
            <>
              <strong>{active.point.latencyMs} ms</strong>{' '}
              <span className="muted">
                · {new Date(active.point.checkedAt).toLocaleTimeString()}
              </span>
            </>
          ) : (
            <span className="muted">avg {avg} ms</span>
          )}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="sparkline-svg"
        style={{ height: '104px' }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="latFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#eef1f6" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#eef1f6" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {/* Top / bottom bounds and average baseline */}
        <line x1={padX} y1={padTop} x2={width - padX} y2={padTop} stroke="#1a202e" strokeWidth="0.7" />
        <line
          x1={padX}
          y1={avgY}
          x2={width - padX}
          y2={avgY}
          stroke="#2a3347"
          strokeWidth="0.8"
          strokeDasharray="3 3"
        />
        <line x1={padX} y1={height - padBottom} x2={width - padX} y2={height - padBottom} stroke="#1a202e" strokeWidth="0.7" />

        <polygon points={areaPoints} fill="url(#latFill)" />
        <polyline
          fill="none"
          stroke="#cbd5e1"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={linePoints}
        />

        {/* Highlight capped outlier spikes with a red dot and peak label */}
        {coords
          .filter((c) => c.capped)
          .map((c) => {
            const isPeak = c.point.latencyMs === max;
            const anchor = c.x > width - 70 ? 'end' : c.x < 70 ? 'start' : 'middle';
            return (
              <g key={`spike-${c.point.id}`}>
                <circle
                  cx={c.x}
                  cy={c.y}
                  r="3.2"
                  fill="#ef4444"
                  stroke="#090b0f"
                  strokeWidth="1.2"
                />
                {isPeak && (
                  <text
                    x={c.x}
                    y={Math.max(8, c.y - 5)}
                    textAnchor={anchor}
                    fill="#f87171"
                    fontSize="8.5"
                    fontFamily="var(--font-mono)"
                  >
                    {c.point.latencyMs} ms
                  </text>
                )}
              </g>
            );
          })}

        {/* Crosshair + highlighted point on hover */}
        {active && (
          <g>
            <line
              x1={active.x}
              y1={padTop}
              x2={active.x}
              y2={height - padBottom}
              stroke="#3b465e"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <circle
              cx={active.x}
              cy={active.y}
              r="3.8"
              fill={active.point.success ? '#22c55e' : '#ef4444'}
              stroke="#090b0f"
              strokeWidth="1.5"
            />
          </g>
        )}

        {/* Invisible wide hit columns for smooth hover */}
        {coords.map((c, idx) => {
          const colW = (width - padX * 2) / coords.length;
          return (
            <rect
              key={c.point.id}
              x={c.x - colW / 2}
              y={0}
              width={colW}
              height={height}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHoverIdx(idx)}
            />
          );
        })}
      </svg>

      <div
        style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem' }}
        className="muted mono"
        title={hasCappedSpikes ? `Y-axis capped at ${yMax} ms so spikes don't flatten the chart` : undefined}
      >
        <span>min {min} ms</span>
        <span>max {max} ms</span>
      </div>
    </div>
  );
}

const PROBE_COORDS: [number, number] = [16.3738, 48.2082]; // Azure Austria East (Vienna)

/**
 * Real Natural Earth world map plotting the resolved target server coordinates.
 */
function ServerWorldMap({ monitor }: { monitor: Monitor }) {
  const hasCoords = monitor.geoLat != null && monitor.geoLon != null;

  const { countryPaths, graticulePath, pin, probePin, arcPath, distanceKm } =
    useMemo(() => {
      const width = 640;
      const height = 300;
      const projection = geoMercator();

      if (hasCoords) {
        const route = {
          type: 'LineString' as const,
          coordinates: [PROBE_COORDS, [monitor.geoLon!, monitor.geoLat!]] as [number, number][],
        };
        projection.fitExtent(
          [
            [115, 58],
            [width - 115, height - 72],
          ],
          route
        );
        if (projection.scale() > 420) {
          const midLon = (PROBE_COORDS[0] + monitor.geoLon!) / 2;
          const midLat = (PROBE_COORDS[1] + monitor.geoLat!) / 2;
          projection
            .scale(420)
            .center([midLon, midLat])
            .translate([width / 2, height / 2]);
        } else if (projection.scale() < 95) {
          projection.scale(95);
        }
      } else {
        projection.scale(105).center([10, 25]).translate([width / 2, height / 2]);
      }

      const pathGen = geoPath(projection);

      const topology = worldAtlas as unknown as Topology<{
        countries: GeometryCollection;
      }>;
      const countries = feature(topology, topology.objects.countries);
      const paths = countries.features
        .filter((f) => String(f.id) !== '010') // Hide Antarctica on Mercator
        .map((f, idx) => ({
          id: f.id ?? idx,
          d: pathGen(f) ?? '',
        }));

      const graticule = pathGen(geoGraticule10()) ?? '';

      const projected = hasCoords
        ? projection([monitor.geoLon!, monitor.geoLat!])
        : null;
      const probe = projection(PROBE_COORDS);
      let arc: string | null = null;
      if (probe && projected) {
        const dx = projected[0] - probe[0];
        const dy = projected[1] - probe[1];
        const distPx = Math.hypot(dx, dy);
        const lift = Math.min(75, Math.max(22, distPx * 0.24));
        const mx = (probe[0] + projected[0]) / 2;
        const my = (probe[1] + projected[1]) / 2 - lift;
        arc = `M ${probe[0].toFixed(1)} ${probe[1].toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${projected[0].toFixed(1)} ${projected[1].toFixed(1)}`;
      }
      const dist = hasCoords
        ? Math.round(geoDistance(PROBE_COORDS, [monitor.geoLon!, monitor.geoLat!]) * 6371)
        : null;

      return {
        countryPaths: paths,
        graticulePath: graticule,
        pin: projected,
        probePin: probe,
        arcPath: arc,
        distanceKm: dist,
      };
    }, [hasCoords, monitor.geoLat, monitor.geoLon]);

  const pinColor =
    !monitor.enabled
      ? '#8690a2'
      : monitor.lastStatus === 'DOWN'
      ? '#ef4444'
      : monitor.lastStatus === 'UP'
      ? '#22c55e'
      : '#eab308';

  const locationLabel = [monitor.geoCity, monitor.geoCountry].filter(Boolean).join(', ');

  return (
    <div className="viz-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0 }}>Server location</h3>
        <span className="mono muted" style={{ fontSize: '0.75rem' }}>
          {monitor.targetIp ?? 'Unresolved'}
        </span>
      </div>

      <div className="map-stage">
        <svg
          viewBox="0 0 640 300"
          style={{
            display: 'block',
            width: '100%',
            height: 'auto',
            aspectRatio: '640 / 300',
            background: 'radial-gradient(circle at 50% 45%, #0e1624 0%, #070a10 85%)',
            borderRadius: '10px',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}
        >
        <defs>
          <radialGradient id="oceanGrad" cx="50%" cy="45%" r="60%">
            <stop offset="0%" stopColor="#111b2c" />
            <stop offset="100%" stopColor="#070a11" />
          </radialGradient>
          {probePin && pin && (
            <linearGradient
              id="routeBeam"
              gradientUnits="userSpaceOnUse"
              x1={probePin[0]}
              y1={probePin[1]}
              x2={pin[0]}
              y2={pin[1]}
            >
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.85" />
              <stop offset="100%" stopColor={pinColor} stopOpacity="0.95" />
            </linearGradient>
          )}
        </defs>

        <path d={graticulePath} fill="none" stroke="#162134" strokeWidth="0.55" />

        <g>
          {countryPaths.map((c) => (
            <path
              key={c.id}
              d={c.d}
              fill="#192336"
              stroke="#2b3a55"
              strokeWidth="0.65"
            />
          ))}
        </g>

        {arcPath && (
          <g>
            <path
              d={arcPath}
              fill="none"
              stroke="url(#routeBeam)"
              strokeOpacity="0.55"
              strokeWidth="1.4"
              strokeDasharray="3 4"
              strokeLinecap="round"
            />
            <g
              className="route-packet"
              style={{ offsetPath: `path("${arcPath}")` }}
            >
              <circle r="5" fill={pinColor} fillOpacity="0.22" />
              <circle r="2.4" fill={pinColor} stroke="#090b0f" strokeWidth="0.8" />
            </g>
          </g>
        )}

        {probePin && (
          <g>
            <circle cx={probePin[0]} cy={probePin[1]} r="6.5" fill="#38bdf8" fillOpacity="0.16" />
            <circle cx={probePin[0]} cy={probePin[1]} r="3.5" fill="#38bdf8" stroke="#090b0f" strokeWidth="1.2" />
            <text
              x={probePin[0] + 9}
              y={probePin[1] + 3}
              fill="#7dd3fc"
              fontSize="8.5"
              fontFamily="var(--font-mono)"
            >
              Austria East
            </text>
          </g>
        )}

        {pin && (
          <g>
            <circle
              cx={pin[0]}
              cy={pin[1]}
              r="5"
              fill="none"
              stroke={pinColor}
              strokeWidth="1.5"
              className="map-pulse-ring"
              style={{ transformOrigin: `${pin[0]}px ${pin[1]}px` }}
            />
            <circle cx={pin[0]} cy={pin[1]} r="10" fill={pinColor} fillOpacity="0.18" />
            <circle cx={pin[0]} cy={pin[1]} r="4.5" fill={pinColor} stroke="#090b0f" strokeWidth="1.5" />
          </g>
        )}
        </svg>

        {distanceKm != null && (
          <div className="map-hud mono">
            Vienna → {locationLabel || 'Target'} · {distanceKm.toLocaleString()} km
            {monitor.lastResponseMs != null ? ` · ${monitor.lastResponseMs} ms` : ''}
          </div>
        )}
      </div>

      {!hasCoords && (
        <div className="muted" style={{ fontSize: '0.78rem' }}>
          Location pending next check
        </div>
      )}
    </div>
  );
}

function formatFriendlyDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function historyCaveat(createdAt: string, windowHours: number): string | null {
  const ageHours = Math.max(1, Math.floor((Date.now() - new Date(createdAt).getTime()) / 3_600_000));
  if (ageHours >= windowHours) return null;
  return `based on ${ageHours} ${ageHours === 1 ? 'hour' : 'hours'} of history`;
}

export function MonitorDetail({ monitor, onBack, onRefresh }: MonitorDetailProps) {
  const [uptime, setUptime] = useState<UptimeResponse | null>(null);
  const [results, setResults] = useState<CheckResult[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [hoveredCheck, setHoveredCheck] = useState<CheckResult | null>(null);

  async function loadDetail(showSpinner: boolean) {
    if (showSpinner) setLoading(true);
    try {
      const [u, r, inc] = await Promise.all([
        monitorsApi.uptime(monitor.id),
        monitorsApi.results(monitor.id, 0, 30),
        incidentsApi.listForMonitor(monitor.id, 0, 10),
      ]);
      setUptime(u);
      setResults(r.content);
      setIncidents(inc.content);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDetail(true);
  }, [monitor.id, monitor.lastCheckedAt]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await Promise.all([onRefresh(), loadDetail(false)]);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCheckNow() {
    setChecking(true);
    try {
      await monitorsApi.checkNow(monitor.id);
      await Promise.all([onRefresh(), loadDetail(false)]);
    } finally {
      setChecking(false);
    }
  }

  function formatPct(pct: number | null | undefined) {
    return pct == null ? '—' : `${pct.toFixed(2)}%`;
  }

  const bars = [...results].slice(0, 30).reverse();

  return (
    <div className="stack-lg dash-enter">
      <div className="detail-topbar">
        <button type="button" className="btn-ghost" onClick={onBack}>
          ← All monitors
        </button>
        <div className="toolbar">
          <button
            type="button"
            className="btn-primary"
            disabled={checking}
            onClick={handleCheckNow}
          >
            {checking ? 'Checking...' : 'Check now'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={refreshing}
            onClick={handleRefresh}
          >
            {refreshing ? 'Syncing...' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="detail-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0 }}>{monitor.name}</h2>
            {!monitor.enabled ? (
              <span className="badge badge-paused">
                <span className="dot dot-paused" />
                PAUSED
              </span>
            ) : monitor.lastStatus === 'UP' ? (
              <span className="badge badge-up">
                <span className="dot dot-up" />
                UP
              </span>
            ) : monitor.lastStatus === 'DOWN' ? (
              <span className="badge badge-down">
                <span className="dot dot-down" />
                DOWN
              </span>
            ) : (
              <span className="badge badge-degraded">
                <span className="dot dot-degraded" />
                PENDING
              </span>
            )}
          </div>
          <a
            href={monitor.url}
            target="_blank"
            rel="noreferrer"
            className="mono muted external-url-link"
            style={{ fontSize: '0.8rem' }}
          >
            {monitor.url} ↗
          </a>
        </div>
        <span className="mono muted" style={{ fontSize: '0.78rem' }}>
          {monitor.intervalMinutes}m interval · {monitor.timeoutSeconds}s timeout · Alerts after{' '}
          {monitor.failureThreshold} failed {monitor.failureThreshold === 1 ? 'check' : 'checks'}
        </span>
      </div>

      {loading ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>Loading check history...</p>
        </div>
      ) : (
        <>
          {uptime && (
            <div className="stats-grid">
              <div className="stat-box">
                <span className="muted" style={{ fontSize: '0.78rem' }}>Last 24 hours</span>
                <strong>{formatPct(uptime.last24Hours.uptimePercentage)}</strong>
                <small className="mono muted">
                  {uptime.last24Hours.totalChecks === 0
                    ? 'Waiting for checks'
                    : `${uptime.last24Hours.successfulChecks}/${uptime.last24Hours.totalChecks} passed`}
                  {historyCaveat(monitor.createdAt, 24)
                    ? ` · ${historyCaveat(monitor.createdAt, 24)}`
                    : ''}
                </small>
              </div>
              <div className="stat-box">
                <span className="muted" style={{ fontSize: '0.78rem' }}>Last 7 days</span>
                <strong>{formatPct(uptime.last7Days.uptimePercentage)}</strong>
                <small className="mono muted">
                  {uptime.last7Days.totalChecks === 0
                    ? 'Waiting for checks'
                    : `${uptime.last7Days.successfulChecks}/${uptime.last7Days.totalChecks} passed`}
                  {historyCaveat(monitor.createdAt, 168)
                    ? ` · ${historyCaveat(monitor.createdAt, 168)}`
                    : ''}
                </small>
              </div>
              <div className="stat-box">
                <span className="muted" style={{ fontSize: '0.78rem' }}>Last 30 days</span>
                <strong>{formatPct(uptime.last30Days.uptimePercentage)}</strong>
                <small className="mono muted">
                  {uptime.last30Days.totalChecks === 0
                    ? 'Waiting for checks'
                    : `${uptime.last30Days.successfulChecks}/${uptime.last30Days.totalChecks} passed`}
                  {historyCaveat(monitor.createdAt, 720)
                    ? ` · ${historyCaveat(monitor.createdAt, 720)}`
                    : ''}
                </small>
              </div>
            </div>
          )}

          <div className="viz-grid">
            <div className="viz-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <h3 style={{ margin: 0 }}>Check timeline ({bars.length})</h3>
                <span className="mono" style={{ fontSize: '0.76rem' }}>
                  {hoveredCheck ? (
                    <>
                      <span style={{ color: hoveredCheck.success ? 'var(--up)' : 'var(--down)' }}>
                        {hoveredCheck.success ? 'UP' : 'DOWN'}
                      </span>{' '}
                      <span className="muted">
                        {hoveredCheck.statusCode ?? '—'} · {hoveredCheck.latencyMs ?? 0} ms ·{' '}
                        {new Date(hoveredCheck.checkedAt).toLocaleTimeString()}
                      </span>
                    </>
                  ) : (
                    <span className="muted">Last {bars.length} checks</span>
                  )}
                </span>
              </div>

              <div
                className="timeline-strip tall"
                onMouseLeave={() => setHoveredCheck(null)}
              >
                {Array.from({ length: Math.max(0, 30 - bars.length) }).map((_, idx) => (
                  <div key={`empty-${idx}`} className="tl-cell tl-empty" />
                ))}
                {bars.map((r) => (
                  <div
                    key={r.id}
                    className={`tl-cell ${r.success ? 'tl-up' : 'tl-down'} ${
                      hoveredCheck && hoveredCheck.id !== r.id ? 'tl-dim' : ''
                    }`}
                    onMouseEnter={() => setHoveredCheck(r)}
                  />
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem' }} className="muted mono">
                <span>{bars.length > 0 ? new Date(bars[0].checkedAt).toLocaleTimeString() : '—'}</span>
                <span>{bars.length > 0 ? new Date(bars[bars.length - 1].checkedAt).toLocaleTimeString() : '—'}</span>
              </div>
            </div>

            <div className="viz-box">
              <LatencySparkline results={results} />
            </div>
          </div>

          <ServerWorldMap monitor={monitor} />

          <section className="card">
            <h3>Check log</h3>
            {results.length === 0 ? (
              <div className="empty-state">
                Waiting for the first check — results appear here automatically.
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Result</th>
                      <th>HTTP</th>
                      <th>Latency</th>
                      <th>Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.slice(0, 15).map((r) => (
                      <tr key={r.id}>
                        <td className="mono" title={new Date(r.checkedAt).toLocaleString()}>
                          {formatFriendlyDate(r.checkedAt)}
                        </td>
                        <td>
                          <span className={r.success ? 'badge badge-up' : 'badge badge-down'}>
                            {r.success ? 'UP' : 'DOWN'}
                          </span>
                        </td>
                        <td className="mono">{r.statusCode ?? '—'}</td>
                        <td className="mono">{r.latencyMs != null ? `${r.latencyMs} ms` : '—'}</td>
                        <td className="muted">{r.errorDetail ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <h3>Incidents for this site</h3>
            {incidents.length === 0 ? (
              <div className="empty-state">
                No downtime recorded — this endpoint has stayed healthy.
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Opened</th>
                      <th>Resolved</th>
                      <th>Cause</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incidents.map((inc) => (
                      <tr key={inc.id}>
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
        </>
      )}
    </div>
  );
}
