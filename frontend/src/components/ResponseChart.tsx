import { useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { CheckResult } from '../api/types';
import { CheckTip } from './CheckTip';

interface ResponseChartProps {
  /** Check results, newest first (as the API returns them). */
  results: CheckResult[];
}

const HEIGHT = 220;
const PAD = { top: 14, right: 14, bottom: 26, left: 46 };

/** Rounds up to a "clean" axis maximum: 1, 2, 2.5 or 5 × 10^n. */
function niceCeil(v: number): number {
  if (v <= 0) return 100;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * pow >= v) return m * pow;
  }
  return 10 * pow;
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/**
 * Tracks an element's width. A callback ref (not useRef) so it also works when the
 * element mounts later, e.g. after the "waiting for data" state is replaced.
 */
function useWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

function timeLabel(ms: number, spanMs: number): string {
  const d = new Date(ms);
  return spanMs > 36 * 3_600_000
    ? d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric' })
    : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * Response time over time, one chart for the whole story:
 * successful checks are the line (latency); failed checks are red markers on the
 * timeline, and the line breaks across them so a gap never looks like a fast check.
 * X is real time (a "Check now" lands where it happened), Y starts at 0 ms.
 */
export function ResponseChart({ results }: ResponseChartProps) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);

  const checks = [...results].reverse(); // oldest -> newest
  const latencies = checks
    .filter((c) => c.success && c.latencyMs != null)
    .map((c) => c.latencyMs as number);

  if (checks.length < 2 || latencies.length < 1) {
    return (
      <div className="chart-empty muted">
        Waiting for at least 2 completed checks to plot response times.
      </div>
    );
  }

  const sorted = [...latencies].sort((a, b) => a - b);
  const avg = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
  const p95 = percentile(sorted, 0.95);
  const max = sorted[sorted.length - 1];
  // One outlier must not flatten everything else: cap the axis and flag what's above it.
  const capped = max > p95 * 2.5;
  const yMax = niceCeil(capped ? p95 * 1.5 : max * 1.1);

  const t0 = new Date(checks[0].checkedAt).getTime();
  const t1 = new Date(checks[checks.length - 1].checkedAt).getTime();
  const span = Math.max(t1 - t0, 1);

  const plotW = Math.max(width - PAD.left - PAD.right, 10);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (iso: string) => PAD.left + ((new Date(iso).getTime() - t0) / span) * plotW;
  const y = (ms: number) => PAD.top + plotH - (Math.min(ms, yMax) / yMax) * plotH;
  const baseY = PAD.top + plotH;

  // Line segments: runs of successful checks, broken at every failure.
  const runs: { x: number; y: number }[][] = [];
  let run: { x: number; y: number }[] = [];
  for (const c of checks) {
    if (c.success && c.latencyMs != null) {
      run.push({ x: x(c.checkedAt), y: y(c.latencyMs) });
    } else {
      if (run.length) runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);

  const linePath = runs
    .map((r) => r.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' '))
    .join(' ');
  const areaPath = runs
    .filter((r) => r.length > 1)
    .map(
      (r) =>
        `M${r[0].x.toFixed(1)} ${baseY} ` +
        r.map((p) => `L${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') +
        ` L${r[r.length - 1].x.toFixed(1)} ${baseY} Z`
    )
    .join(' ');

  const yTicks = [0, yMax / 2, yMax];
  const xTickCount = width > 640 ? 5 : 3;
  const xTicks = Array.from({ length: xTickCount }, (_, i) => t0 + (span * i) / (xTickCount - 1));
  const failures = checks.filter((c) => !c.success);
  const avgY = y(avg);

  const activeCheck = active != null ? checks[active] : null;
  const activeX = activeCheck ? x(activeCheck.checkedAt) : 0;

  function nearestIndex(px: number): number {
    let best = 0;
    let bestDist = Infinity;
    checks.forEach((c, i) => {
      const d = Math.abs(x(c.checkedAt) - px);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  }

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    setActive(nearestIndex(e.clientX - rect.left));
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.key === 'ArrowLeft' ? -1 : 1;
      setActive((i) => Math.min(checks.length - 1, Math.max(0, (i ?? checks.length) + step)));
    } else if (e.key === 'Escape') {
      setActive(null);
    }
  }

  const flipTip = activeX > width - 240;

  return (
    <div className="response-chart">
      <div className="chart-legend">
        <span className="legend-item">
          <span className="legend-line" />
          Response time
        </span>
        <span className="legend-item">
          <span className="legend-ref" />
          Average {avg} ms
        </span>
        {failures.length > 0 && (
          <span className="legend-item">
            <span className="legend-fail" />
            Failed check ({failures.length})
          </span>
        )}
        {capped && <span className="legend-note">Spikes above {yMax.toLocaleString()} ms are clipped</span>}
      </div>

      <div
        ref={wrapRef}
        className="chart-wrap"
        tabIndex={0}
        role="group"
        aria-label={`Response time chart, ${checks.length} checks. Use left and right arrows to inspect checks.`}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
      >
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setActive(null)}
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="rc-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Grid + y ticks */}
            {yTicks.map((t) => (
              <g key={t}>
                <line className="chart-grid" x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} />
                <text className="chart-axis" x={PAD.left - 8} y={y(t) + 3.5} textAnchor="end">
                  {t >= 1000 ? `${(t / 1000).toLocaleString()}s` : `${t} ms`}
                </text>
              </g>
            ))}

            {/* X ticks */}
            {xTicks.map((t, i) => (
              <text
                key={t}
                className="chart-axis"
                x={PAD.left + ((t - t0) / span) * plotW}
                y={HEIGHT - 6}
                textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
              >
                {timeLabel(t, span)}
              </text>
            ))}

            {/* Failed checks: a red band through the plot + a ringed marker on the baseline */}
            {failures.map((c) => (
              <rect
                key={`band-${c.id}`}
                className="chart-fail-band"
                x={x(c.checkedAt) - 1.5}
                y={PAD.top}
                width={3}
                height={plotH}
              />
            ))}

            <path d={areaPath} fill="url(#rc-area)" />

            {/* Average reference line, named at its end */}
            <line className="chart-ref" x1={PAD.left} x2={PAD.left + plotW} y1={avgY} y2={avgY} />

            <path className="chart-line" d={linePath} />

            {failures.map((c) => (
              <circle key={`fail-${c.id}`} className="chart-fail-dot" cx={x(c.checkedAt)} cy={baseY} r={4.5} />
            ))}

            {/* Capped spikes: marker pinned to the top edge */}
            {checks
              .filter((c) => c.success && c.latencyMs != null && c.latencyMs > yMax)
              .map((c) => (
                <path
                  key={`cap-${c.id}`}
                  className="chart-cap"
                  d={`M${x(c.checkedAt) - 4} ${PAD.top + 5} L${x(c.checkedAt)} ${PAD.top - 1} L${x(c.checkedAt) + 4} ${PAD.top + 5} Z`}
                />
              ))}

            {/* Crosshair */}
            {activeCheck && (
              <g>
                <line className="chart-crosshair" x1={activeX} x2={activeX} y1={PAD.top} y2={baseY} />
                <circle
                  className={activeCheck.success ? 'chart-active-dot' : 'chart-active-dot fail'}
                  cx={activeX}
                  cy={activeCheck.success && activeCheck.latencyMs != null ? y(activeCheck.latencyMs) : baseY}
                  r={5}
                />
              </g>
            )}
          </svg>
        )}

        {activeCheck && (
          <div
            className={`tip chart-tip${flipTip ? ' flip' : ''}`}
            style={{ left: activeX, top: PAD.top }}
            role="status"
          >
            <CheckTip check={activeCheck} />
          </div>
        )}
      </div>
    </div>
  );
}
