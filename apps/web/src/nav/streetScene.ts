import type { FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo } from "react";
import type { Lane, RouteDetails } from "../directions/routeDetails.ts";
import { bearingDeg, type LngLat, pointAlong } from "../lib/geo.ts";
import { useDark } from "../lib/theme.ts";
import { streetColor, streetWidth } from "../map/basemap/layers.ts";
import { gl } from "../map/gl.ts";
import { BUILDINGS_3D_LAYER, CANOPY_LAYER, LABELS_START_LAYER } from "../map/style.ts";

const SOURCE = "owm-street";
const PAINT = "owm-markings";
const RECOMMENDED = "#007878";

/** Schematic widths in metres. Only paint directions when the two traces agree
 * at the end of the approach. Never use a lane offset for position matching. */
export function streetScene(
  shape: LngLat[],
  cum: number[],
  details: RouteDetails,
  at: number,
  junction?: number,
  lanes?: Lane[],
  dark = false,
  driveOnLeft = false,
) {
  const data: FeatureCollection = { type: "FeatureCollection", features: [] };
  const signs: { point: LngLat; limit?: number }[] = [];
  // Signs stand on the side people drive on, a U-turn goes to the other one.
  const side = driveOnLeft ? -1 : 1;
  let laneOffset: number | undefined;
  // Keep the approach intact until even a long turn has cleared its tip.
  const start = at - 170;
  const first = pointAlong(shape, cum, start - 3).index;
  const sample = (m: number) => pointAlong(shape, cum, m, first).point;
  const across = (m: number, from: number, to: number) => {
    const [x, y] = sample(m);
    const angle =
      (bearingDeg(sample(Math.max(from, m - 3)), sample(Math.min(to, m + 3))) * Math.PI) / 180;
    const dx = Math.cos(angle) / (111320 * Math.cos((y * Math.PI) / 180));
    const dy = -Math.sin(angle) / 111320;
    return (offset: number): LngLat => [x + offset * dx, y + offset * dy];
  };
  function polygon(color: string, ring: LngLat[], guidance = false) {
    data.features.push({
      type: "Feature",
      properties: { color, guidance },
      geometry: { type: "Polygon", coordinates: [[...ring, ring[0] as LngLat]] },
    });
  }
  for (const [index, edge] of details.streets.entries()) {
    if (edge.toM < start) continue;
    if (edge.fromM > at + 400) break;
    const count = edge.lanes;
    const from = Math.max(start, edge.fromM);
    const to = Math.min(at + 400, edge.toM);
    // Fit markings inside the existing basemap road. At z18 a Mercator
    // world spans 512 * 2^18 pixels. Both widths double with each zoom.
    const mpp = (40075017 * Math.cos((sample(from)[1] * Math.PI) / 180)) / (512 * 2 ** 18);
    const half = (streetWidth(edge.roadClass) / 2 - 3) * mpp;
    const next = details.streets[index + 1];
    const approach =
      lanes?.some((lane) => lane.valid) &&
      lanes.length === count &&
      junction !== undefined &&
      Math.abs(junction - edge.toM) < 1 &&
      to - from >= 20
        ? lanes
        : undefined;
    const row = (m: number) => across(m, edge.fromM, edge.toM);
    if (
      edge.signal &&
      edge.toM >= at &&
      edge.toM < at + 160 &&
      !(next?.fromM === to && next.limit)
    ) {
      signs.push({ point: row(to)(side * (half + 4)) });
    }
    if (edge.limit && edge.fromM >= at && edge.fromM < at + 160)
      signs.push({ point: row(from)(side * (half + 5)), limit: edge.limit });
    if (count < 2 || count > 10 || to <= from) continue;
    const laneWidth = (2 * half) / count;
    for (let i = 1; i < count; i++) {
      const x = i * laneWidth - half;
      for (let m = edge.fromM + Math.ceil((from - edge.fromM) / 7) * 7; m < to; m += 7) {
        const a = row(m);
        const b = row(Math.min(to, m + 3.5));
        polygon("#ffffff", [a(x - 0.09), b(x - 0.09), b(x + 0.09), a(x + 0.09)]);
      }
    }
    if (!approach) continue;
    const rows: ReturnType<typeof row>[] = [];
    for (let m = Math.max(from, to - 55); m < to; m += 2) rows.push(row(m));
    rows.push(row(to));
    // Hide the centre stripe under the lane guidance. Otherwise blue can
    // point straight ahead through the arrows for a different turn.
    function band(color: string, center: number, radius: number) {
      polygon(
        color,
        [...rows.map((r) => r(center - radius)), ...rows.map((r) => r(center + radius)).reverse()],
        true,
      );
    }
    band(streetColor(dark), 0, 8 * mpp);
    for (const [i, lane] of approach.entries()) {
      const center = (i + 0.5) * laneWidth - half;
      if (lane.valid) {
        band(RECOMMENDED, center, laneWidth / 2 - 0.1);
        if (laneOffset === undefined || Math.abs(center) < Math.abs(laneOffset))
          laneOffset = center;
      }
      const paint = (coords: LngLat[], flip = 1) =>
        polygon(
          lane.valid ? "#23ffd2" : "#ffffff",
          coords.map(([x, y]) =>
            row(to - 17 + y)(center + flip * x * Math.min(1, laneWidth / 3.5)),
          ),
        );
      for (const direction of lane.indications) {
        if (direction === "straight") {
          paint([
            [-0.24, -3],
            [-0.24, 2],
            [-1.1, 2],
            [0, 5],
            [1.1, 2],
            [0.24, 2],
            [0.24, -3],
          ]);
        } else if (direction === "uturn") {
          paint(
            [
              [0.3, -3],
              [0.3, 2],
              [-0.5, 2],
              [-0.5, 0],
              [0, 0],
              [-0.75, -2.5],
              [-1.5, 0],
              [-1, 0],
              [-1, 3],
              [0.8, 3],
              [0.8, -3],
            ],
            side,
          );
        } else if (direction.endsWith("left") || direction.endsWith("right")) {
          const s = direction.endsWith("left") ? -1 : 1;
          const rise = direction.startsWith("slight") ? 2 : direction.startsWith("sharp") ? -2 : 0;
          paint([
            [-0.24 * s, -3],
            [-0.24 * s, 1],
            [0.55 * s, 1 + rise * 0.4],
            [0.55 * s, 2.4 + rise * 0.4],
            [1.55 * s, 0.5 + rise],
            [0.55 * s, -1.4 + rise * 0.4],
            [0.55 * s, rise * 0.4],
            [0.24 * s, 0],
            [0.24 * s, -3],
          ]);
        }
      }
    }
  }
  return { data, signs, laneOffset };
}

export function useStreetScene(
  map: MapLibreMap | null,
  shape: LngLat[] | undefined,
  cum: number[],
  details: RouteDetails | undefined,
  along?: number,
  junction?: number,
  lanes?: Lane[],
  driveOnLeft?: boolean,
) {
  // Retile only the few hundred metres near the vehicle, in batches.
  const dark = useDark();
  const at = along === undefined ? undefined : Math.floor(along / 50) * 50;
  const scene = useMemo(
    () =>
      shape && details && at !== undefined
        ? streetScene(shape, cum, details, at, junction, lanes, dark, driveOnLeft)
        : undefined,
    [shape, cum, details, at, junction, lanes, dark, driveOnLeft],
  );
  const enabled = !!scene;
  useEffect(() => {
    if (!map || !enabled) return;
    map.addSource(SOURCE, {
      type: "geojson",
      tolerance: 0,
      maxzoom: 18,
      data: { type: "FeatureCollection", features: [] },
    });
    for (const id of [SOURCE, PAINT]) {
      map.addLayer(
        {
          id,
          type: "fill",
          source: SOURCE,
          minzoom: 16.5,
          metadata: { "owm:below-labels": true },
          filter: ["==", "guidance", id === SOURCE],
          paint: { "fill-color": ["get", "color"] },
        },
        id === SOURCE
          ? "owm-route-traffic"
          : !map.getLayer(CANOPY_LAYER) && map.getLayer(BUILDINGS_3D_LAYER)
            ? BUILDINGS_3D_LAYER
            : LABELS_START_LAYER,
      );
    }
    return () => {
      map.removeLayer(PAINT);
      map.removeLayer(SOURCE);
      map.removeSource(SOURCE);
    };
  }, [map, enabled]);
  useEffect(() => {
    if (!map || !scene) return;
    map.getSource<GeoJSONSource>(SOURCE)?.setData(scene.data);
    const markers = scene.signs.map(({ point, limit }) => {
      const element = document.createElement("div");
      element.className = limit ? "street-post street-limit" : "street-post street-signal";
      if (limit) element.textContent = String(limit);
      element.setAttribute("aria-hidden", "true");
      return new gl.Marker({ element, anchor: "bottom", offset: [0, -24] })
        .setLngLat(point)
        .addTo(map);
    });
    return () => {
      for (const marker of markers) marker.remove();
    };
  }, [map, scene]);
  return scene?.laneOffset;
}
