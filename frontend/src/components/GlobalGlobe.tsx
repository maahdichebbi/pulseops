import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { Monitor } from '../api/types';
import { PROBE_COORDS } from '../utils/geo';
import { isVisible, landDots, liftedArc, project, toVec, type ArcPoint, type Vec3 } from '../utils/globe';
import { monitorState } from '../utils/monitor';
import { usePrefersReducedMotion } from '../utils/motion';

interface GlobalGlobeProps {
  monitors: Monitor[];
  /** Hovered row in the monitor table: the globe turns to it. */
  hoveredMonitorId?: number | null;
  onHoverMonitor?: (id: number | null) => void;
  onSelect: (id: number) => void;
}

const STATUS_COLOR = {
  up: '#22c55e',
  down: '#ef4444',
  pending: '#eab308',
  paused: '#8690a2',
} as const;

const SPIN_DEG_PER_MS = 0.006; // ~6°/s idle spin
const OUTAGE_CYCLE_MS = 6000; // several sites down: show each in turn
const IDLE_AFTER_DRAG_MS = 3500; // let the user look before auto-motion resumes
const PIN_HIT_PX = 12;

interface GeoSite {
  monitor: Monitor;
  v: Vec3;
  arc: ArcPoint[];
  /** Random phase so pulses on different arcs don't march in lockstep. */
  phase: number;
}

interface PinOnScreen {
  id: number;
  x: number;
  y: number;
}

function shortestDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * Dotted 3D globe of every monitored endpoint, drawn on <canvas>.
 * All per-frame state (rotation, velocity, hover) lives in refs, so the animation
 * never re-renders React; React only renders the side panel and the tooltip text.
 */
export function GlobalGlobe({ monitors, hoveredMonitorId = null, onHoverMonitor, onSelect }: GlobalGlobeProps) {
  const reducedMotion = usePrefersReducedMotion();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  const [hoverPin, setHoverPin] = useState<Monitor | null>(null);
  const [chipFocus, setChipFocus] = useState<number | null>(null);

  const sites = useMemo<GeoSite[]>(
    () =>
      monitors
        .filter((m) => m.geoLat != null && m.geoLon != null)
        .map((m) => ({
          monitor: m,
          v: toVec(m.geoLon!, m.geoLat!),
          arc: liftedArc(PROBE_COORDS, [m.geoLon!, m.geoLat!]),
          phase: (m.id * 0.618) % 1,
        })),
    [monitors]
  );

  // Everything the animation loop reads, kept fresh without restarting the loop.
  const live = useRef({
    sites,
    reducedMotion,
    focusId: null as number | null,
    hoverId: null as number | null,
  });
  useLayoutEffect(() => {
    live.current.sites = sites;
    live.current.reducedMotion = reducedMotion;
    live.current.hoverId = hoverPin?.id ?? null;
    // Hovering a pin reports it to the table, which echoes it back as hoveredMonitorId:
    // that echo must not steer the globe, or the pin would slide out from under the cursor.
    live.current.focusId = hoverPin ? null : (chipFocus ?? hoveredMonitorId ?? null);
  });

  const motion = useRef({
    lambda: -15,
    phi: -25,
    velLambda: 0,
    velPhi: 0,
    dragging: false,
    pointerInside: false,
    lastInteraction: 0,
    drag: null as null | { x: number; y: number; lambda: number; phi: number; t: number; moved: boolean },
    pins: [] as PinOnScreen[],
  });

  // ── Render loop ───────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let dots: Float32Array | null = null;
    // Build the land grid off the critical path: first paint shows the sphere at once.
    const dotsTimer = window.setTimeout(() => {
      dots = landDots();
    }, 0);

    let size = 0;
    let dpr = 1;
    const resize = () => {
      size = Math.floor(wrap.clientWidth);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    // Don't burn frames while the globe is scrolled out of view.
    let onScreen = true;
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
    });
    io.observe(canvas);

    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(now - last, 64);
      last = now;
      if (!onScreen || size === 0) return;

      const L = live.current;
      const m = motion.current;
      const still = L.reducedMotion;

      // Pick what to look at: chip/table hover first, then any outage.
      const down = L.sites.filter((s) => monitorState(s.monitor) === 'down');
      let target: GeoSite | undefined = L.sites.find((s) => s.monitor.id === L.focusId);
      if (!target && down.length) target = down[Math.floor(now / OUTAGE_CYCLE_MS) % down.length];
      const idle = !m.dragging && now - m.lastInteraction > IDLE_AFTER_DRAG_MS;

      // ── Motion ───────────────────────────────────────────────────────────
      if (!m.dragging) {
        const coasting = Math.abs(m.velLambda) + Math.abs(m.velPhi) > 0.002;
        if (coasting && !still) {
          m.lambda += m.velLambda * dt;
          m.phi = Math.max(-75, Math.min(75, m.phi + m.velPhi * dt));
          const decay = Math.pow(0.94, dt / 16);
          m.velLambda *= decay;
          m.velPhi *= decay;
        } else if (target && (idle || L.focusId != null)) {
          const lon = target.monitor.geoLon!;
          const lat = target.monitor.geoLat!;
          const tl = -lon;
          const tp = Math.max(-55, Math.min(55, -lat));
          const k = still ? 1 : 1 - Math.pow(0.92, dt / 16);
          m.lambda += shortestDelta(m.lambda, tl) * k;
          m.phi += (tp - m.phi) * k;
        } else if (idle && !m.pointerInside && !still) {
          m.lambda += SPIN_DEG_PER_MS * dt;
          m.phi += (-25 - m.phi) * 0.01;
        }
      }

      // ── Draw ─────────────────────────────────────────────────────────────
      const R = size * 0.42;
      const cx = size / 2;
      const cy = size / 2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      // Atmosphere halo
      const halo = ctx.createRadialGradient(cx, cy, R * 0.92, cx, cy, R * 1.22);
      halo.addColorStop(0, 'rgba(56, 189, 248, 0.16)');
      halo.addColorStop(0.35, 'rgba(56, 189, 248, 0.06)');
      halo.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, size, size);

      // Sphere body, lit from the top-left
      const body = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
      body.addColorStop(0, '#132033');
      body.addColorStop(0.7, '#0a1019');
      body.addColorStop(1, '#06090f');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.18)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Land dots: brighter toward the centre (limb darkening sells the 3D)
      if (dots) {
        // Dot size tracks the 1.2° grid spacing so dots stay distinct, never a solid fill.
        const ds = Math.max(1.2, size / 240);
        for (let i = 0; i < dots.length; i += 3) {
          const p = project([dots[i], dots[i + 1], dots[i + 2]], m.lambda, m.phi, R, cx, cy);
          if (p.depth <= 0.02) continue;
          // Gentler falloff than before: edges stay readable, the centre still pops.
          const a = 0.32 + 0.6 * Math.sqrt(p.depth);
          ctx.fillStyle = `rgba(165, 195, 236, ${a.toFixed(3)})`;
          ctx.fillRect(p.x - ds / 2, p.y - ds / 2, ds, ds);
        }
      }

      // Arcs
      const highlight = L.hoverId ?? L.focusId;
      for (const s of L.sites) {
        const state = monitorState(s.monitor);
        if (state === 'paused') continue;
        const color = STATUS_COLOR[state];
        const hot = s.monitor.id === highlight;
        const pts = s.arc.map((a) => project(a.v, m.lambda, m.phi, R, cx, cy, a.altitude));
        const vis = pts.map((p) => isVisible(p, R, cx, cy));

        let alpha = hot ? 0.9 : 0.42;
        if (state === 'down' && !still) alpha *= 0.65 + 0.35 * Math.sin(now / 140);
        ctx.strokeStyle = hexToRgba(color, alpha);
        ctx.lineWidth = hot ? 2 : 1.3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          if (!vis[i]) continue;
          if (i === 0 || !vis[i - 1]) ctx.moveTo(pts[i].x, pts[i].y);
          else ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();

        // A short bright pulse travelling probe -> site
        if (!still) {
          const head = (((now / 1800 + s.phase) % 1) * (pts.length - 1)) | 0;
          for (let j = 0; j < 8; j++) {
            const i = head - j;
            if (i < 1 || !vis[i] || !vis[i - 1]) continue;
            ctx.strokeStyle = hexToRgba(state === 'down' ? '#fca5a5' : '#e0f2fe', 0.9 * (1 - j / 8));
            ctx.lineWidth = 2.2 - j * 0.15;
            ctx.beginPath();
            ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
            ctx.lineTo(pts[i].x, pts[i].y);
            ctx.stroke();
          }
        }
      }

      // Probe (Vienna)
      const probe = project(toVec(PROBE_COORDS[0], PROBE_COORDS[1]), m.lambda, m.phi, R, cx, cy);
      if (probe.depth > 0) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
        ctx.beginPath();
        ctx.arc(probe.x, probe.y, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#38bdf8';
        ctx.strokeStyle = '#06090f';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(probe.x, probe.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
        ctx.fillStyle = '#7dd3fc';
        ctx.fillText('Vienna probe', probe.x + 9, probe.y + 4);
      }

      // Pins
      const pins: PinOnScreen[] = [];
      for (const s of L.sites) {
        const p = project(s.v, m.lambda, m.phi, R, cx, cy);
        if (p.depth <= 0.05) continue;
        const state = monitorState(s.monitor);
        const color = STATUS_COLOR[state];
        const hot = s.monitor.id === highlight;
        pins.push({ id: s.monitor.id, x: p.x, y: p.y });

        if (state === 'down') {
          // Outage ripple: two expanding rings
          for (let r = 0; r < 2; r++) {
            const t = still ? 0.35 : ((now / 1600 + r / 2) % 1);
            ctx.strokeStyle = hexToRgba(color, 0.75 * (1 - t));
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 5 + t * 18, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          ctx.fillStyle = hexToRgba(color, 0.18);
          ctx.beginPath();
          ctx.arc(p.x, p.y, hot ? 11 : 8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = color;
        ctx.strokeStyle = hot ? '#eef1f6' : '#06090f';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, hot ? 5.5 : 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      m.pins = pins;

      // Keep the tooltip glued to its (moving) pin.
      const tip = tipRef.current;
      if (tip) {
        const pin = pins.find((p) => p.id === L.hoverId);
        if (pin) {
          tip.style.opacity = '1';
          tip.style.left = `${pin.x}px`;
          tip.style.top = `${pin.y}px`;
        } else {
          tip.style.opacity = '0';
        }
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(dotsTimer);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  // ── Pointer: drag with momentum, hover + click on pins ─────────────────────
  function pinAt(x: number, y: number): Monitor | null {
    let best: PinOnScreen | null = null;
    let bestD = PIN_HIT_PX * PIN_HIT_PX;
    for (const p of motion.current.pins) {
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best ? (sites.find((s) => s.monitor.id === best.id)?.monitor ?? null) : null;
  }

  function setHover(m: Monitor | null) {
    if ((m?.id ?? null) === (hoverPin?.id ?? null)) return;
    setHoverPin(m);
    onHoverMonitor?.(m?.id ?? null);
  }

  function localPoint(e: PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    const m = motion.current;
    e.currentTarget.setPointerCapture(e.pointerId);
    m.dragging = true;
    m.velLambda = 0;
    m.velPhi = 0;
    m.drag = { x: e.clientX, y: e.clientY, lambda: m.lambda, phi: m.phi, t: performance.now(), moved: false };
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const m = motion.current;
    if (m.dragging && m.drag) {
      const dx = e.clientX - m.drag.x;
      const dy = e.clientY - m.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) m.drag.moved = true;
      if (!m.drag.moved) return;
      const now = performance.now();
      const nextLambda = m.drag.lambda + dx * 0.4;
      const nextPhi = Math.max(-75, Math.min(75, m.drag.phi - dy * 0.4));
      const dt = Math.max(now - m.drag.t, 1);
      // Smoothed velocity in degrees/ms, for the throw on release.
      m.velLambda = m.velLambda * 0.5 + ((nextLambda - m.lambda) / dt) * 0.5;
      m.velPhi = m.velPhi * 0.5 + ((nextPhi - m.phi) / dt) * 0.5;
      m.lambda = nextLambda;
      m.phi = nextPhi;
      m.drag.t = now;
      m.lastInteraction = now;
      setHover(null);
      return;
    }
    const { x, y } = localPoint(e);
    setHover(pinAt(x, y));
  }

  function handlePointerUp(e: PointerEvent<HTMLCanvasElement>) {
    const m = motion.current;
    if (!m.dragging) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const wasClick = m.drag && !m.drag.moved;
    // A stale velocity (pointer held still, then released) must not fling the globe.
    if (m.drag && performance.now() - m.drag.t > 80) {
      m.velLambda = 0;
      m.velPhi = 0;
    }
    m.dragging = false;
    m.drag = null;
    m.lastInteraction = performance.now();
    if (wasClick) {
      const { x, y } = localPoint(e);
      const hit = pinAt(x, y);
      if (hit) onSelect(hit.id);
    }
  }

  // ── Side panel ────────────────────────────────────────────────────────────
  const downSites = sites.filter((s) => monitorState(s.monitor) === 'down');
  const focused =
    monitors.find((m) => m.id === (chipFocus ?? hoveredMonitorId)) ?? downSites[0]?.monitor ?? null;
  const summary = `${sites.length} of ${monitors.length} ${monitors.length === 1 ? 'site' : 'sites'} mapped${
    downSites.length ? `, ${downSites.length} down` : ''
  }`;

  return (
    <section className="card globe-card">
      <div className="globe-layout">
        <div className="globe-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className={`globe-canvas${hoverPin ? ' over-pin' : ''}`}
            role="img"
            aria-label={`Globe of monitored endpoints: ${summary}. Use the site list to inspect each one.`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerEnter={() => {
              motion.current.pointerInside = true;
            }}
            onPointerLeave={() => {
              motion.current.pointerInside = false;
              setHover(null);
            }}
          />
          <div ref={tipRef} className="tip globe-tip" aria-hidden="true">
            {hoverPin && <GlobeTipBody monitor={hoverPin} />}
          </div>
        </div>

        <div className="globe-info">
          <div>
            <h3>Global endpoints</h3>
            <p className="muted globe-sub">
              Probing from Vienna (Azure Austria East). Drag to spin, click a pin to inspect.
            </p>
          </div>

          <div className={`globe-readout${focused && monitorState(focused) === 'down' ? ' alert' : ''}`}>
            {focused ? (
              <GlobeTipBody monitor={focused} />
            ) : (
              <span className="mono muted">{summary}</span>
            )}
          </div>

          <div className="globe-legend mono">
            <span><i className="legend-dot" style={{ background: '#38bdf8' }} />Probe</span>
            <span><i className="legend-dot" style={{ background: STATUS_COLOR.up }} />Up</span>
            <span><i className="legend-dot" style={{ background: STATUS_COLOR.down }} />Down</span>
            <span><i className="legend-dot" style={{ background: STATUS_COLOR.pending }} />Pending</span>
            <span><i className="legend-dot" style={{ background: STATUS_COLOR.paused }} />Paused</span>
          </div>

          {sites.length > 0 && (
            <div className="globe-chips" role="list" aria-label="Mapped sites">
              {sites.map(({ monitor: m }) => (
                <button
                  key={m.id}
                  type="button"
                  role="listitem"
                  className={`globe-chip${(chipFocus ?? hoveredMonitorId) === m.id ? ' active' : ''}`}
                  onPointerEnter={() => {
                    setChipFocus(m.id);
                    onHoverMonitor?.(m.id);
                  }}
                  onPointerLeave={() => {
                    setChipFocus(null);
                    onHoverMonitor?.(null);
                  }}
                  onFocus={() => {
                    setChipFocus(m.id);
                    onHoverMonitor?.(m.id);
                  }}
                  onBlur={() => {
                    setChipFocus(null);
                    onHoverMonitor?.(null);
                  }}
                  onClick={() => onSelect(m.id)}
                >
                  <span className="legend-dot" style={{ background: STATUS_COLOR[monitorState(m)] }} />
                  {m.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function GlobeTipBody({ monitor: m }: { monitor: Monitor }) {
  const state = monitorState(m);
  const place = [m.geoCity, m.geoCountry].filter(Boolean).join(', ');
  return (
    <div className="tip-body">
      <div className="tip-title">{m.name}</div>
      <div className="tip-row">
        <span className="dot" style={{ background: STATUS_COLOR[state] }} />
        <strong>{state.toUpperCase()}</strong>
        {m.lastResponseMs != null && state !== 'paused' && <span className="mono muted">· {m.lastResponseMs} ms</span>}
      </div>
      <div className="tip-meta mono">
        {place || 'Location unknown'}
        {m.targetIp ? ` · ${m.targetIp}` : ''}
      </div>
    </div>
  );
}
