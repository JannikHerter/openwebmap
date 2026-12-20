import type { FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo } from "react";
import type { Lane, RouteDetails } from "../directions/routeDetails.ts";
import { bearingDeg, type LngLat, pointAlong } from "../lib/geo.ts";
import { gl } from "../map/gl.ts";
import { BUILDINGS_3D_LAYER, LABELS_START_LAYER } from "../map/style.ts";

const SOURCE = "owm-street";
const PAINT = "owm-markings";
const LANE = 3.5;
const ASPHALT = "#536174";
const ROUTE = "#365faa";
const RECOMMENDED = "#007f82";

/** Schematic widths in metres. Only paint directions when the two traces agree
 * at the end of the approach. Never use a lane offset for position matching. */
export function streetScene(
  shape: LngLat[],
  cum: number[],
  details: RouteDetails,
  at: number,
  junction?: number,
  lanes?: Lane[],
) {
  const data: FeatureCollection = { type: "FeatureCollection", features: [] };
  const signs: { point: LngLat; limit?: number }[] = [];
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
  function polygon(color: string, ring: LngLat[]) {
    data.features.push({
      type: "Feature",
      properties: { color },
      geometry: { type: "Polygon", coordinates: [[...ring, ring[0] as LngLat]] },
    });
  }
  for (const [index, edge] of details.streets.entries()) {
    if (edge.toM < start) continue;
    if (edge.fromM > at + 400) break;
    const count = edge.lanes;
    const half = (count * LANE) / 2;
    const from = Math.max(start, edge.fromM);
    const to = Math.min(at + 400, edge.toM);
    const previous = details.streets[index - 1];
    const next = details.streets[index + 1];
    const before = previous?.toM === edge.fromM ? previous.lanes : 0;
    const after = next?.fromM === edge.toM ? next.lanes : 0;
    const approach =
      lanes &&
      lanes.length === count &&
      junction !== undefined &&
      Math.abs(junction - edge.toM) < 1 &&
      to - from >= 20
        ? lanes
        : undefined;
    // Let added lanes open out over the first few metres of a wider stretch.
    const row = (m: number) => {
      const point = across(m, edge.fromM, edge.toM);
      const taper = Math.min(14, (edge.toM - edge.fromM) / 2);
      const width = Math.min(
        count,
        before >= 2 ? before + (count - before) * Math.min(1, (m - edge.fromM) / taper) : count,
        !approach && after >= 2
          ? after + (count - after) * Math.min(1, (edge.toM - m) / taper)
          : count,
      );
      return (x: number) => point(count ? (x * width) / count : x);
    };
    if (
      edge.signal &&
      edge.toM >= at &&
      edge.toM < at + 160 &&
      !(next?.fromM === to && next.limit)
    ) {
      signs.push({ point: across(to, from, to)(Math.max(half, (after * LANE) / 2, 4) + 4) });
    }
    if (edge.limit && edge.fromM >= at && edge.fromM < at + 160)
      signs.push({ point: across(from, from, to)(Math.max(half, 4) + 2), limit: edge.limit });
    if (count < 2 || count > 10 || to <= from) continue;
    const rows: ReturnType<typeof row>[] = [];
    for (let m = from; m < to; m += 3) rows.push(row(m));
    rows.push(row(to));
    function stripe(offset: number, width: number, color: string) {
      polygon(color, [
        ...rows.map((r) => r(offset - width / 2)),
        ...rows.map((r) => r(offset + width / 2)).reverse(),
      ]);
    }
    stripe(0, half * 2 + 0.9, approach ? ASPHALT : ROUTE);
    for (const side of [-half, half]) stripe(side, 0.28, "#ffffff");
    for (let i = 1; i < count; i++) {
      const x = i * LANE - half;
      for (let m = edge.fromM + Math.ceil((from - edge.fromM) / 7) * 7; m < to; m += 7) {
        const a = row(m);
        const b = row(Math.min(to, m + 3.5));
        polygon("#ffffff", [a(x - 0.16), b(x - 0.16), b(x + 0.16), a(x + 0.16)]);
      }
    }
    if (!approach) continue;
    for (const [i, lane] of approach.entries()) {
      const center = (i + 0.5) * LANE - half;
      if (lane.valid) {
        stripe(center, LANE - 0.35, RECOMMENDED);
        if (laneOffset === undefined || Math.abs(center) < Math.abs(laneOffset))
          laneOffset = center;
      }
      const paint = (coords: LngLat[]) =>
        polygon(
          lane.valid ? "#23ffd2" : "#ffffff",
          coords.map(([x, y]) => row(to - 17 + y)(center + x)),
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
          paint([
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
          ]);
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
) {
  // Retile only the few hundred metres near the vehicle, in batches.
  const at = along === undefined ? undefined : Math.floor(along / 50) * 50;
  const scene = useMemo(
    () =>
      shape && details && at !== undefined
        ? streetScene(shape, cum, details, at, junction, lanes)
        : undefined,
    [shape, cum, details, at, junction, lanes],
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
          filter: [id === SOURCE ? "in" : "!in", "color", ASPHALT, ROUTE, RECOMMENDED],
          paint: { "fill-color": ["get", "color"] },
        },
        id === SOURCE
          ? "owm-route-traffic"
          : map.getLayer(BUILDINGS_3D_LAYER)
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
