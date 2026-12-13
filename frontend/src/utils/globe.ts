import { geoDistance, geoEquirectangular, geoInterpolate, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import worldAtlas from 'world-atlas/countries-110m.json';

/** A point on (or above) the unit sphere. */
export type Vec3 = [number, number, number];

const RAD = Math.PI / 180;

export function toVec(lon: number, lat: number): Vec3 {
  const l = lon * RAD;
  const p = lat * RAD;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

export interface Projected {
  x: number;
  y: number;
  /** > 0: on the hemisphere facing the viewer. */
  depth: number;
}

/**
 * Orthographic projection of a sphere vector, with the same rotation convention
 * as d3's `projection.rotate([lambda, phi])`. Written by hand because it runs
 * thousands of times per frame and must handle points lifted above the surface.
 */
export function project(
  v: Vec3,
  lambdaDeg: number,
  phiDeg: number,
  radius: number,
  cx: number,
  cy: number,
  altitude = 1
): Projected {
  const cl = Math.cos(lambdaDeg * RAD);
  const sl = Math.sin(lambdaDeg * RAD);
  const cp = Math.cos(phiDeg * RAD);
  const sp = Math.sin(phiDeg * RAD);
  const x1 = v[0] * cl - v[1] * sl;
  const y1 = v[0] * sl + v[1] * cl;
  const depth = x1 * cp - v[2] * sp;
  const z2 = v[2] * cp + x1 * sp;
  return { x: cx + radius * altitude * y1, y: cy - radius * altitude * z2, depth: depth * altitude };
}

/** A lifted point is visible if it faces us, or sticks out past the sphere's rim. */
export function isVisible(p: Projected, radius: number, cx: number, cy: number): boolean {
  if (p.depth > 0) return true;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return dx * dx + dy * dy > radius * radius;
}

// ── Land dots ───────────────────────────────────────────────────────────────

let landDotsCache: Float32Array | null = null;

/**
 * Evenly spaced points covering land, as packed [x, y, z] unit vectors.
 * Rasterises the world once onto a small offscreen canvas and samples its pixels:
 * ~10 ms, versus seconds for point-in-polygon tests on every country.
 */
export function landDots(step = 1.2): Float32Array {
  if (landDotsCache) return landDotsCache;

  const W = 720;
  const H = 360;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return new Float32Array();

  const topology = worldAtlas as unknown as Topology<{ countries: GeometryCollection }>;
  const land = feature(topology, topology.objects.countries);
  const projection = geoEquirectangular().scale(W / (2 * Math.PI)).translate([W / 2, H / 2]);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  geoPath(projection, ctx)(land);
  ctx.fill();
  const pixels = ctx.getImageData(0, 0, W, H).data;

  const out: number[] = [];
  for (let lat = -56; lat <= 82; lat += step) {
    // Fewer dots toward the poles, so spacing stays even on the sphere.
    const count = Math.max(1, Math.round((360 / step) * Math.cos(lat * RAD)));
    for (let i = 0; i < count; i++) {
      const lon = -180 + (i / count) * 360;
      const px = Math.min(W - 1, Math.floor(((lon + 180) / 360) * W));
      const py = Math.min(H - 1, Math.floor(((90 - lat) / 180) * H));
      if (pixels[(py * W + px) * 4 + 3] > 128) out.push(...toVec(lon, lat));
    }
  }
  landDotsCache = new Float32Array(out);
  return landDotsCache;
}

// ── Arcs ────────────────────────────────────────────────────────────────────

export interface ArcPoint {
  v: Vec3;
  /** Multiplier on the sphere radius: 1 = surface. */
  altitude: number;
}

/**
 * Great-circle arc from a to b, lifted off the surface in a smooth hump.
 * Longer routes fly higher, like flight paths.
 */
export function liftedArc(a: [number, number], b: [number, number], samples = 64): ArcPoint[] {
  const interp = geoInterpolate(a, b);
  const angle = geoDistance(a, b); // radians, 0..PI
  const peak = 0.04 + 0.32 * (angle / Math.PI);
  const pts: ArcPoint[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const [lon, lat] = interp(t);
    pts.push({ v: toVec(lon, lat), altitude: 1 + peak * Math.sin(Math.PI * t) });
  }
  return pts;
}
