import type { StreetLink, StreetPicture } from "@openwebmap/shared";
import { bearingDeg, distanceM, type LngLat } from "../lib/geo.ts";

/** A picture to walk to from the current one: the ring of arrows under a 360° picture. */
export interface Way {
  link: StreetLink;
  /** Degrees clockwise from north. */
  bearing: number;
  distance: number;
}

/** Closer than this, a picture of another sequence is the same spot (another date). */
const SAME_SPOT_M = 4;
/** Further away, a "related" picture is no step to take. */
const MAX_STEP_M = 40;
/** Two arrows less than this apart point the same way: only the better one is shown. */
const MIN_ANGLE = 40;
const MAX_WAYS = 6;

/** The smallest angle between two bearings, 0–180. */
export function angleBetween(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/**
 * Where one can walk: along the sequence (previous, next) and into other sequences close by
 * (side streets, the other side of a square), one arrow per direction. The sequence's own
 * neighbours win a direction, then the closer picture.
 */
export function walkTargets(picture: StreetPicture): Way[] {
  const from = picture.lngLat;
  const candidates: Array<Way & { rank: number }> = [];
  const add = (link: StreetLink | undefined, rank: number) => {
    // an answer cached from before neighbours had positions
    if (!link?.lngLat) return;
    const distance = distanceM(from, link.lngLat);
    if (rank > 0 && (distance < SAME_SPOT_M || distance > MAX_STEP_M)) return;
    candidates.push({ link, bearing: bearingDeg(from, link.lngLat), distance, rank });
  };
  add(picture.next, 0);
  add(picture.prev, 0);
  for (const link of picture.related ?? []) add(link, 1);
  candidates.sort((a, b) => a.rank - b.rank || a.distance - b.distance);
  const ways: Way[] = [];
  for (const c of candidates) {
    if (ways.length >= MAX_WAYS) break;
    if (ways.some((w) => angleBetween(w.bearing, c.bearing) < MIN_ANGLE)) continue;
    ways.push({ link: c.link, bearing: c.bearing, distance: c.distance });
  }
  return ways;
}

/** The way closest to a direction (within 60°): the arrow keys step along it. */
export function wayToward(ways: Way[], bearing: number): Way | undefined {
  let best: Way | undefined;
  for (const w of ways) {
    const diff = angleBetween(w.bearing, bearing);
    if (diff <= 60 && (!best || diff < angleBetween(best.bearing, bearing))) best = w;
  }
  return best;
}

/** The same spot on other dates (one per month, newest first), the current picture included. */
export function otherDates(picture: StreetPicture): StreetLink[] {
  const here: StreetLink = {
    collection: picture.collection,
    id: picture.id,
    lngLat: picture.lngLat,
    ...(picture.takenAt ? { takenAt: picture.takenAt } : {}),
  };
  const month = (l: StreetLink) => l.takenAt?.slice(0, 7) ?? "";
  const byMonth = new Map<string, StreetLink>([[month(here), here]]);
  for (const link of picture.related ?? []) {
    const d = distanceM(picture.lngLat, link.lngLat);
    if (!link.takenAt || d > SAME_SPOT_M * 3 || month(link) === month(here)) continue;
    const known = byMonth.get(month(link));
    if (!known || d < distanceM(picture.lngLat, known.lngLat)) byMonth.set(month(link), link);
  }
  return [...byMonth.values()].sort((a, b) => month(b).localeCompare(month(a)));
}

/**
 * Where to look first: towards the place asked about, else the way the camera faced. Without
 * the camera's heading, the middle of the picture.
 */
export function initialYaw(picture: StreetPicture, target: LngLat | undefined): number {
  if (picture.azimuth === undefined) return 0;
  if (target && distanceM(picture.lngLat, target) > 3) return bearingDeg(picture.lngLat, target);
  return picture.azimuth;
}

/** One of eight compass points for a bearing: 0 = north, 1 = north-east … 7 = north-west. */
export function compassPoint(bearing: number): number {
  return Math.round((((bearing % 360) + 360) % 360) / 45) % 8;
}

/**
 * The full-resolution tiles (`cols` × `rows` over the whole picture) needed for a view, so
 * only those are loaded. `heading` is the bearing of the picture's centre column.
 */
export function visibleTiles(
  view: { yaw: number; pitch: number; hfov: number; vfov: number },
  heading: number,
  grid: { cols: number; rows: number },
): Array<[col: number, row: number]> {
  const out = new Set<string>();
  const top = Math.min(90, view.pitch + view.vfov * 0.55);
  const bottom = Math.max(-90, view.pitch - view.vfov * 0.55);
  // looking up or down, the view spans more bearings: all of them near the poles
  const nearPole = Math.max(Math.abs(top), Math.abs(bottom)) > 70;
  const halfWidth = nearPole
    ? 180
    : (view.hfov * 0.5) / Math.cos((Math.max(Math.abs(top), Math.abs(bottom)) * Math.PI) / 180);
  for (let lat = bottom; lat <= top + 1e-9; lat += Math.min(5, top - bottom || 5)) {
    const row = Math.min(grid.rows - 1, Math.floor(((90 - lat) / 180) * grid.rows));
    for (let d = -Math.min(180, halfWidth); d <= Math.min(180, halfWidth); d += 5) {
      const u = (((0.5 + (view.yaw + d - heading) / 360) % 1) + 1) % 1;
      out.add(`${Math.min(grid.cols - 1, Math.floor(u * grid.cols))},${row}`);
    }
  }
  return [...out].map((k) => k.split(",").map(Number) as [number, number]);
}
