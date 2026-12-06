import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { geoDistance, geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldAtlas from 'world-atlas/countries-110m.json';
import type { Monitor } from '../api/types';

interface GlobalGlobeProps {
  monitors: Monitor[];
  hoveredMonitorId?: number | null;
  onHoverMonitor?: (id: number | null) => void;
  onSelect: (id: number) => void;
}

const SIZE = 320;
const PROBE_COORDS: [number, number] = [16.3738, 48.2082]; // Azure Austria East (Vienna)

export function GlobalGlobe({
  monitors,
  hoveredMonitorId = null,
  onHoverMonitor,
  onSelect,
}: GlobalGlobeProps) {
  const [rotation, setRotation] = useState<[number, number]>([-15, -20]);
  const [dragging, setDragging] = useState(false);
  const [pausedSpin, setPausedSpin] = useState(false);
  const [hovered, setHovered] = useState<Monitor | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; rot: [number, number] } | null>(null);

  // Gentle auto-rotation unless the user is dragging or hovering
  useEffect(() => {
    if (dragging || pausedSpin) return;
    const id = window.setInterval(() => {
      setRotation(([lon, lat]) => [(lon + 0.35) % 360, lat]);
    }, 40);
    return () => window.clearInterval(id);
  }, [dragging, pausedSpin]);

  const { landPaths, graticulePath, probePoint, arcs, visiblePins } = useMemo(() => {
    const projection = geoOrthographic()
      .scale(142)
      .translate([SIZE / 2, SIZE / 2])
      .rotate([rotation[0], rotation[1]])
      .clipAngle(90);

    const pathGen = geoPath(projection);
    const topology = worldAtlas as unknown as Topology<{
      countries: GeometryCollection;
    }>;
    const countries = feature(topology, topology.objects.countries);

    const land = countries.features
      .map((f, idx) => ({ id: f.id ?? idx, d: pathGen(f) ?? '' }))
      .filter((p) => p.d.length > 0);

    const grat = pathGen(geoGraticule10()) ?? '';

    const center: [number, number] = [-rotation[0], -rotation[1]];
    const probeVisible = geoDistance(PROBE_COORDS, center) < Math.PI / 2;
    const probe = probeVisible ? projection(PROBE_COORDS) : null;

    const geoMonitors = monitors.filter((m) => m.geoLat != null && m.geoLon != null);

    const arcPaths = geoMonitors
      .map((m) => {
        const d = pathGen({
          type: 'LineString',
          coordinates: [PROBE_COORDS, [m.geoLon!, m.geoLat!]],
        });
        return d ? { monitor: m, d } : null;
      })
      .filter((a): a is { monitor: Monitor; d: string } => a !== null);

    const pins = geoMonitors
      .filter((m) => geoDistance([m.geoLon!, m.geoLat!], center) < Math.PI / 2)
      .map((m) => {
        const coords = projection([m.geoLon!, m.geoLat!]);
        return coords ? { monitor: m, x: coords[0], y: coords[1] } : null;
      })
      .filter((p): p is { monitor: Monitor; x: number; y: number } => p !== null);

    return {
      landPaths: land,
      graticulePath: grat,
      probePoint: probe,
      arcs: arcPaths,
      visiblePins: pins,
    };
  }, [monitors, rotation]);

  function handlePointerDown(e: PointerEvent<SVGSVGElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, rot: rotation };
  }

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    const nextLon = dragStartRef.current.rot[0] + dx * 0.45;
    const nextLat = Math.max(-75, Math.min(75, dragStartRef.current.rot[1] - dy * 0.45));
    setRotation([nextLon, nextLat]);
  }

  function handlePointerUp(e: PointerEvent<SVGSVGElement>) {
    if (dragging) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
    dragStartRef.current = null;
  }

  function pinColor(m: Monitor) {
    if (!m.enabled) return '#8690a2';
    if (m.lastStatus === 'DOWN') return '#ef4444';
    if (m.lastStatus === 'UP') return '#22c55e';
    return '#eab308';
  }

  const geoMonitors = monitors.filter((m) => m.geoLat != null && m.geoLon != null);
  const geolocatedCount = geoMonitors.length;
  const activeReadout =
    hovered ?? monitors.find((m) => m.id === hoveredMonitorId) ?? null;

  function focusEndpoint(m: Monitor) {
    if (m.geoLon != null && m.geoLat != null) {
      setRotation([-m.geoLon, -m.geoLat]);
    }
    setHovered(m);
    onHoverMonitor?.(m.id);
  }

  return (
    <section className="card globe-card">
      <div className="globe-layout">
        <div className="globe-canvas-wrap">
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            className="globe-svg"
            style={{ cursor: dragging ? 'grabbing' : 'grab' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onMouseEnter={() => setPausedSpin(true)}
            onMouseLeave={() => {
              setPausedSpin(false);
              setHovered(null);
              onHoverMonitor?.(null);
            }}
          >
            <defs>
              <radialGradient id="globeSphereGrad" cx="38%" cy="32%" r="68%">
                <stop offset="0%" stopColor="#121a28" />
                <stop offset="65%" stopColor="#090d15" />
                <stop offset="100%" stopColor="#05070b" />
              </radialGradient>
              <radialGradient id="globeAtmo" cx="50%" cy="50%" r="50%">
                <stop offset="88%" stopColor="#60a5fa" stopOpacity="0" />
                <stop offset="94%" stopColor="#60a5fa" stopOpacity="0.09" />
                <stop offset="100%" stopColor="#60a5fa" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* 3D Atmosphere rim + Earth sphere */}
            <circle cx={SIZE / 2} cy={SIZE / 2} r={147} fill="url(#globeAtmo)" />
            <circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={142}
              fill="url(#globeSphereGrad)"
              stroke="#2a354b"
              strokeWidth="1"
            />
            <path d={graticulePath} fill="none" stroke="#151d2c" strokeWidth="0.6" />

            {/* Countries */}
            <g>
              {landPaths.map((c) => (
                <path
                  key={c.id}
                  d={c.d}
                  fill="#151b28"
                  stroke="#222a3c"
                  strokeWidth="0.5"
                />
              ))}
            </g>

            {/* Great-circle probe arcs (Azure Austria East -> endpoints) */}
            <g>
              {arcs.map(({ monitor, d }) => {
                const color = pinColor(monitor);
                const isHighlighted = hoveredMonitorId === monitor.id || hovered?.id === monitor.id;
                return (
                  <path
                    key={`arc-${monitor.id}`}
                    d={d}
                    fill="none"
                    className="globe-arc-flow"
                    stroke={color}
                    strokeOpacity={isHighlighted ? 0.95 : 0.48}
                    strokeWidth={isHighlighted ? 2.1 : 1.2}
                    strokeLinecap="round"
                  />
                );
              })}
            </g>

            {/* Azure Austria East probe origin */}
            {probePoint && (
              <g pointerEvents="none">
                <circle cx={probePoint[0]} cy={probePoint[1]} r="6.5" fill="#38bdf8" fillOpacity="0.18" />
                <circle cx={probePoint[0]} cy={probePoint[1]} r="3.2" fill="#38bdf8" stroke="#070a10" strokeWidth="1.2" />
                <text
                  x={probePoint[0] + 7}
                  y={probePoint[1] + 3}
                  fill="#7dd3fc"
                  fontSize="7.5"
                  fontFamily="var(--font-mono)"
                >
                  Austria East
                </text>
              </g>
            )}

            {/* Monitor pins */}
            {visiblePins.map(({ monitor, x, y }) => {
              const color = pinColor(monitor);
              const isHighlighted = hoveredMonitorId === monitor.id || hovered?.id === monitor.id;
              return (
                <g
                  key={monitor.id}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => {
                    setHovered(monitor);
                    onHoverMonitor?.(monitor.id);
                  }}
                  onMouseLeave={() => {
                    setHovered(null);
                    onHoverMonitor?.(null);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(monitor.id);
                  }}
                >
                  <circle
                    cx={x}
                    cy={y}
                    r={isHighlighted ? 8 : 5}
                    fill="none"
                    stroke={color}
                    strokeWidth={isHighlighted ? 2 : 1.4}
                    className="map-pulse-ring"
                    style={{ transformOrigin: `${x}px ${y}px` }}
                  />
                  <circle
                    cx={x}
                    cy={y}
                    r={isHighlighted ? 6 : 4.5}
                    fill={color}
                    stroke="#070a10"
                    strokeWidth="1.5"
                  />
                </g>
              );
            })}
          </svg>
        </div>

        <div className="globe-info">
          <div>
            <h3>Global endpoints</h3>
            <p className="muted" style={{ margin: '0.25rem 0 0', fontSize: '0.84rem' }}>
              Probing from Azure Austria East · Drag to spin, click any pin to inspect.
            </p>
          </div>

          <div className="globe-readout">
            {activeReadout ? (
              <>
                <div className="fw-600">{activeReadout.name}</div>
                <div className="mono muted" style={{ fontSize: '0.78rem' }}>
                  {[activeReadout.geoCity, activeReadout.geoCountry].filter(Boolean).join(', ')} · {activeReadout.targetIp}
                </div>
                <div className="mono" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
                  <span style={{ color: pinColor(activeReadout) }}>
                    {!activeReadout.enabled ? 'PAUSED' : activeReadout.lastStatus ?? 'PENDING'}
                  </span>
                  {activeReadout.lastResponseMs != null && ` · ${activeReadout.lastResponseMs} ms`}
                </div>
              </>
            ) : (
              <div className="mono muted" style={{ fontSize: '0.8rem' }}>
                {geolocatedCount} of {monitors.length} {monitors.length === 1 ? 'site' : 'sites'} mapped
              </div>
            )}
          </div>

          <div className="globe-legend mono">
            <span><i className="legend-dot" style={{ background: '#38bdf8' }} />Austria East</span>
            <span><i className="legend-dot" style={{ background: '#22c55e' }} />Up</span>
            <span><i className="legend-dot" style={{ background: '#ef4444' }} />Down</span>
            <span><i className="legend-dot" style={{ background: '#8690a2' }} />Paused</span>
          </div>

          {geoMonitors.length > 0 && (
            <div
              className="globe-chips"
              onMouseEnter={() => setPausedSpin(true)}
              onMouseLeave={() => {
                setPausedSpin(false);
                setHovered(null);
                onHoverMonitor?.(null);
              }}
            >
              {geoMonitors.map((m) => {
                const isSelected = hoveredMonitorId === m.id || hovered?.id === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`globe-chip${isSelected ? ' active' : ''}`}
                    onMouseEnter={() => focusEndpoint(m)}
                    onClick={() => onSelect(m.id)}
                  >
                    <span className="legend-dot" style={{ background: pinColor(m) }} />
                    {m.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
