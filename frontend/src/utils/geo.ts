import { geoDistance } from 'd3-geo';
import type { Monitor } from '../api/types';

/** Where checks run from: Azure Austria East (Vienna), as [lon, lat]. */
export const PROBE_COORDS: [number, number] = [16.3738, 48.2082]; // Azure Austria East (Vienna)

/** Great-circle distance in km from the probe (Vienna) to the monitor's resolved location. */
export function probeDistanceKm(monitor: Monitor): number | null {
  if (monitor.geoLat == null || monitor.geoLon == null) return null;
  return Math.round(geoDistance(PROBE_COORDS, [monitor.geoLon, monitor.geoLat]) * 6371);
}
