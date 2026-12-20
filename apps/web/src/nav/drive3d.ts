import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect } from "react";
import type { Maneuver } from "../directions/valhalla.ts";
import { bearingDeg, type LngLat, pointAlong, type Snap } from "../lib/geo.ts";

/** Look through bends, but never aim down the exit street before reaching the junction. */
export function driveCamera(
  shape: LngLat[],
  cum: number[],
  snap: Snap,
  toTurn: number,
  speed: number,
  bearing: number,
  sinceTurn = Infinity,
) {
  const ahead = Math.min(toTurn, Math.max(12, Math.min(60, speed * 2.5)));
  if (ahead > 2) {
    const target = pointAlong(shape, cum, snap.alongM + ahead, snap.index).point;
    const delta = ((bearingDeg(snap.point, target) - bearing + 540) % 360) - 180;
    // On a hairpin the chord can point backwards.
    bearing += Math.max(-28, Math.min(28, delta));
  }
  const fast = Math.max(0, Math.min(1, (speed - 13) / 17));
  // Hold the close view through the turn and ease back over the following 100 m.
  const close = Math.max(0, Math.min(1, Math.max((280 - toTurn) / 210, (115 - sinceTurn) / 100)));
  return {
    bearing,
    pitch: 63 + 5 * close,
    zoom: 17.35 + 0.9 * close - fast * (1.45 - 0.65 * close),
  };
}

/**
 * A ribbon along the actual road, raised just above the route. Sample either side of
 * each cross section to round the bend and smooth small steps in a divided road.
 * The tip stops before the next instruction, even at two very close turns.
 */
export function turnArrow(
  shape: LngLat[],
  cum: number[],
  turn: Pick<Maneuver, "beginShapeIndex" | "type">,
  after?: number,
) {
  const index = turn.beginShapeIndex;
  const at = cum[index];
  const end = cum[after ?? shape.length - 1];
  if (at === undefined || end === undefined || end - at < 9) return;
  const start = Math.max(0, at - 32);
  let first = index;
  while (first > 0 && (cum[first] ?? 0) > start) first--;
  const sample = (d: number) => pointAlong(shape, cum, d, first).point;
  let tip = Math.min(at + 26, end - 1);
  // A turn lane can start well before the road turns (e.g. Cologne, Tunisstraße).
  // Follow it through the bend instead of ending with a straight-ahead arrow.
  if (turn.type >= 10 && turn.type <= 15) {
    const incoming = bearingDeg(sample(Math.max(start, at - 12)), sample(at));
    const angle = turn.type === 12 || turn.type === 13 ? 145 : 55;
    while (tip + 8 < Math.min(end, at + 145)) {
      const heading = bearingDeg(sample(tip - 10), sample(tip));
      const delta = ((heading - incoming + 540) % 360) - 180;
      if ((turn.type <= 12 ? delta : -delta) >= angle) break;
      tip += 8;
    }
  }
  const neck = tip - 8;
  const left: LngLat[] = [];
  const right: LngLat[] = [];
  const steps = Math.max(1, Math.ceil((neck - start) / 2));
  for (let i = 0; i <= steps; i++) {
    const d = start + ((neck - start) * i) / steps;
    const a = sample(Math.max(start, d - 4));
    const b = sample(i === steps ? tip : d + 4);
    const p = sample(d);
    const x = (a[0] + 2 * p[0] + b[0]) / 4;
    const y = (a[1] + 2 * p[1] + b[1]) / 4;
    const angle = (bearingDeg(a, b) * Math.PI) / 180;
    const dx = Math.cos(angle) / (111320 * Math.cos((y * Math.PI) / 180));
    const dy = -Math.sin(angle) / 111320;
    for (const w of i === steps ? [1.25, 4.5] : [1.25]) {
      left.push([x - dx * w, y - dy * w]);
      right.push([x + dx * w, y + dy * w]);
    }
  }
  return [...left, sample(tip), ...right.reverse(), left[0] as LngLat];
}

const ARROW = "owm-turn-arrow";

export function useTurnArrow(
  map: MapLibreMap | null,
  shape: LngLat[] | undefined,
  cum: number[],
  turn?: Maneuver,
  after?: number,
) {
  useEffect(() => {
    if (!map || !shape || !turn) return;
    const ring = turnArrow(shape, cum, turn, after);
    if (!ring) return;
    map.addSource(ARROW, {
      type: "geojson",
      tolerance: 0,
      maxzoom: 18,
      data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } },
    });
    map.addLayer({
      id: `${ARROW}-rim`,
      type: "line",
      source: ARROW,
      minzoom: 16.5,
      layout: { "line-join": "round" },
      paint: {
        "line-color": "#133880",
        "line-width": 6,
        "line-translate": [0, -3],
        "line-translate-anchor": "viewport",
      },
    });
    map.addLayer({
      id: ARROW,
      type: "fill-extrusion",
      source: ARROW,
      minzoom: 16.5,
      paint: {
        "fill-extrusion-color": "#ffffff",
        "fill-extrusion-base": 0.35,
        "fill-extrusion-height": 1.3,
      },
    });
    return () => {
      map.removeLayer(ARROW);
      map.removeLayer(`${ARROW}-rim`);
      map.removeSource(ARROW);
    };
  }, [map, shape, cum, turn, after]);
}
