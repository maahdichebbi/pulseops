import { useMemo } from 'react';
import { geoDistance, geoGraticule10, geoMercator, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldAtlas from 'world-atlas/countries-110m.json';
import type { Monitor } from '../api/types';
import { PROBE_COORDS } from '../utils/geo';

/** Drawing size: close to the rendered size, so pins and labels aren't shrunk. */
const MAP_W = 480;
const MAP_H = 330;


/**
 * Real Natural Earth world map plotting the resolved target server coordinates.
 */
export function ServerMap({ monitor }: { monitor: Monitor }) {
  const hasCoords = monitor.geoLat != null && monitor.geoLon != null;

  const { countryPaths, graticulePath, pin, probePin, arcPath, distanceKm } =
    useMemo(() => {
      const width = MAP_W;
      const height = MAP_H;
      const projection = geoMercator();

      if (hasCoords) {
        const route = {
          type: 'LineString' as const,
          coordinates: [PROBE_COORDS, [monitor.geoLon!, monitor.geoLat!]] as [number, number][],
        };
        projection.fitExtent(
          [
            [64, 56],
            [width - 64, height - 64],
          ],
          route
        );
        if (projection.scale() > 520) {
          const midLon = (PROBE_COORDS[0] + monitor.geoLon!) / 2;
          const midLat = (PROBE_COORDS[1] + monitor.geoLat!) / 2;
          projection
            .scale(520)
            .center([midLon, midLat])
            .translate([width / 2, height / 2]);
        } else if (projection.scale() < 80) {
          projection.scale(80);
        }
      } else {
        projection.scale(80).center([10, 30]).translate([width / 2, height / 2]);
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
    <div className="map-stage">
        <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className="map-svg" role="img" aria-label={
          distanceKm != null
            ? `Map: probe in Vienna to ${locationLabel || 'target'}, ${distanceKm.toLocaleString()} km`
            : 'Map: target location not resolved yet'
        }>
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
              x={probePin[0] + 10}
              y={probePin[1] + 4}
              fill="#7dd3fc"
              fontSize="11"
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

        {!hasCoords && <div className="map-hud mono">Location pending next check</div>}
    </div>
  );
}
