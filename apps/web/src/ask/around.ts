import { ASK_ROUTE_MAX, type AskAnswerRequest } from "@openwebmap/shared/ask";
import { encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import type { TravelMode } from "../directions/valhalla.ts";
import { distanceM, type LngLat, lineLength } from "../lib/geo.ts";
import type { currentView } from "../map/MapView.tsx";
import { type Bounds, lastPosition, searchPivot } from "../search/pivot.ts";
import type { AskedAt } from "../state.tsx";

/** Which part of the map to look at. Pure. */

/** To about 10 m: enough to look around. (The line of a way still begins where it begins.) */
export const rounded = ([lon, lat]: LngLat): LngLat => [
  Number(lon.toFixed(4)),
  Number(lat.toFixed(4)),
];

const NEAREST_EDGE_M = 1_000;
const FARTHEST_EDGE_M = 25_000;
/** From the middle of a box to its corner. */
export function reach([w, s, e, n]: Bounds): number {
  const half = distanceM([w, s], [e, n]) / 2;
  return Math.round(Math.min(FARTHEST_EDGE_M, Math.max(NEAREST_EDGE_M, half)));
}

/**
 * The part of the map in view: around its middle, or around the user while they are on it (the
 * search's rule, pivot.ts). With most of the view outside of the area there are facts for,
 * around the middle of the part inside.
 */
export function aroundView(
  view: ReturnType<typeof currentView>,
  [w, s, e, n]: Bounds,
  position = lastPosition(),
): Pick<AskedAt, "around" | "radiusM"> {
  const { bounds } = view;
  const middle = searchPivot(view.center, bounds, position, Date.now());
  if (!bounds) return { around: rounded(middle) };
  const inside = middle[0] >= w && middle[0] <= e && middle[1] >= s && middle[1] <= n;
  const part: Bounds = [
    Math.max(w, bounds[0]),
    Math.max(s, bounds[1]),
    Math.min(e, bounds[2]),
    Math.min(n, bounds[3]),
  ];
  if (inside || part[0] >= part[2] || part[1] >= part[3])
    return { around: rounded(middle), radiusM: reach(bounds) };
  return {
    around: rounded([(part[0] + part[2]) / 2, (part[1] + part[3]) / 2]),
    radiusM: reach(part),
  };
}

/** The biggest outlines of an area, as short as the service reads them. */
export function outlines(rings: LngLat[][]): string[] {
  const big = [...rings].sort((a, b) => b.length - a.length).slice(0, 20);
  for (let off = 30; ; off *= 3) {
    const encoded = big.map((ring) => encodePolyline(simplifyLine(ring, off), 6));
    if (off > 1500 || encoded.join("").length <= ASK_ROUTE_MAX) return encoded;
  }
}

/** The farthest off a way that still counts as on it. */
const OFF_WAY_M: Record<TravelMode, number> = {
  auto: 1500,
  bicycle: 700,
  pedestrian: 400,
  transit: 500,
};
const NEAREST_OFF_M = 300;

/**
 * The line to look along, and how far off it: a tenth of the way, so that a drive across town
 * isn't "on the way" to all of the town. A long way loses bends nobody needs here, until it is
 * as short as the service reads it.
 */
export function alongWay(line: LngLat[], mode: TravelMode): NonNullable<AskAnswerRequest["route"]> {
  const withinM = Math.round(
    Math.min(OFF_WAY_M[mode], Math.max(NEAREST_OFF_M, lineLength(line) / 10)),
  );
  let polyline = encodePolyline(line, 6);
  // (each pass has only the points the one before left)
  let kept = line;
  for (let off = 20; polyline.length > ASK_ROUTE_MAX && off < 1500; off *= 4) {
    kept = simplifyLine(kept, off);
    polyline = encodePolyline(kept, 6);
  }
  return { polyline, withinM };
}
