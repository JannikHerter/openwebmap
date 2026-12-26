import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { distanceM, type LngLat, snapToLine } from "../lib/geo.ts";
import { pmtilesArchive } from "../map/pmtiles.ts";
import type { Place } from "../search/photon.ts";
import { SKY_ZOOM, type SkyTable } from "./sky.ts";
import { hiddenAt } from "./sun.ts";

/** A stretch of street of the tiles: its kinds of sky, and which part of the street it is. */
export interface Stretch {
  line: LngLat[];
  /** Kind of solid things around it, and of the same with trees. */
  c: number;
  t: number;
  /** -1 the left pavement, 1 the right one, none: the middle. */
  s?: number;
  /** The middle of a street here with a line for a pavement. */
  m?: number;
}

const LARGEST_M = 300;
const AREAS = new Set(["locality", "district", "city", "county", "state", "country"]);

/** Whether a place has one street outside: a town or a park doesn't, however it is mapped. */
export function hasStreetOutside({ kind, category, bbox, osm, tags }: Place): boolean {
  // a shared link: how large it is, the lookup says
  if (osm && !tags) return false;
  if (AREAS.has(kind ?? "") || /^(place=(?!house)|boundary=)/.test(category ?? "")) return false;
  return !bbox || distanceM([bbox[0], bbox[1]], [bbox[2], bbox[3]]) <= LARGEST_M;
}

/** Farther from the street than this, a place has no "outside" we know. */
const NEAR_M = 40;

/**
 * The stretch in front of a place: the pavement on its side of the street, else the middle.
 * Undefined if no street with data is near.
 */
export function stretchAt(stretches: Stretch[], place: LngLat): Stretch | undefined {
  let best: { stretch: Stretch; distance: number } | undefined;
  for (const stretch of stretches) {
    const snap = snapToLine(stretch.line, place);
    if (!snap || snap.distanceM > NEAR_M) continue;
    if (stretch.s) {
      const [a, b] = [stretch.line[snap.index], stretch.line[snap.index + 1]] as [LngLat, LngLat];
      const east = Math.cos(place[1] * (Math.PI / 180));
      const right =
        (place[0] - a[0]) * east * (b[1] - a[1]) - (place[1] - a[1]) * (b[0] - a[0]) * east;
      if (right * stretch.s <= 0) continue;
    }
    // a pavement's line is that of its street: it wins over the middle, which is as far away
    const distance = snap.distanceM + (stretch.m ? 1 : 0);
    if (!best || distance < best.distance) best = { stretch, distance };
  }
  return best?.stretch;
}

const STEP_MS = 5 * 60_000;
/**
 * As exact as the times are: half of them are more than 15 to 20 minutes from those of the
 * point's own sky (docs/data-sources/street-sky.md).
 */
const ROUND_MS = 30 * 60_000;
/** A gap between two roofs is no time in the sun. */
const SHORTEST_MS = 10 * 60_000;

export interface Outside {
  /** The rest of today's daylight, or the next day's. */
  day: number;
  /** When the sun reaches the stretch, to the half hour. */
  sun: { from: number; to: number }[];
  /** At (other) times it comes through trees. */
  trees: boolean;
}

/** When a stretch is in the sun: until the next sunset, for a sky without clouds. */
export function sunOutside(
  sky: SkyTable,
  { c, t }: Stretch,
  place: LngLat,
  now: number,
): Outside | undefined {
  const own = (kinds: Float32Array, kind: number) => kinds.subarray(kind * 16, kind * 16 + 16);
  const here = { ...sky, solid: own(sky.solid, c), trees: own(sky.trees, t) };
  if (!here.solid.length || !here.trees.length) return undefined;
  const outside: Outside = { day: 0, sun: [], trees: false };
  // (two days: in the far north a day can be missing)
  for (let at = now; at < now + 48 * 3600_000; at += STEP_MS) {
    const hidden = hiddenAt(here, at, place);
    if (!hidden) {
      if (outside.day) break;
      continue;
    }
    outside.day ||= at;
    if (hidden.solid[0]) continue;
    if (hidden.trees[0]) {
      outside.trees = true;
      continue;
    }
    const last = outside.sun.at(-1);
    if (last?.to === at) last.to = at + STEP_MS;
    else outside.sun.push({ from: at, to: at + STEP_MS });
  }
  const rounded = (at: number) => Math.round(at / ROUND_MS) * ROUND_MS;
  const sun: Outside["sun"] = [];
  for (const span of outside.sun) {
    if (span.to - span.from < SHORTEST_MS) continue;
    // in the sun now: not "from in ten minutes"
    const from = span.from === now ? now - (now % ROUND_MS) : rounded(span.from);
    const to = Math.max(rounded(span.to), from + ROUND_MS);
    const last = sun.at(-1);
    if (last && last.to >= from) last.to = to;
    else sun.push({ from, to });
  }
  outside.sun = sun;
  return outside.day ? outside : undefined;
}

/** The tile a place is in. */
export function tileOf([lon, lat]: LngLat): [x: number, y: number] {
  const n = 2 ** SKY_ZOOM;
  const phi = lat * (Math.PI / 180);
  return [
    Math.floor(((lon + 180) / 360) * n),
    Math.floor(((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n),
  ];
}

/** The streets of one of the archive's tiles (with a rim of ~30 m around it). */
export async function stretchesIn(
  tiles: string,
  [x, y]: readonly [number, number],
  signal?: AbortSignal,
): Promise<Stretch[]> {
  const archive = pmtilesArchive(`${window.location.origin}${tiles}`);
  const tile = await archive.getZxy(SKY_ZOOM, x, y, signal);
  if (!tile) return [];
  const layer = new VectorTile(new PbfReader(new Uint8Array(tile.data))).layers.sky;
  return Array.from({ length: layer?.length ?? 0 }, (_, i) => layer?.feature(i)).flatMap((f) => {
    if (!f) return [];
    const { geometry } = f.toGeoJSON(x, y, SKY_ZOOM);
    const kinds = f.properties as unknown as Omit<Stretch, "line">;
    if (geometry.type === "LineString")
      return [{ ...kinds, line: geometry.coordinates as LngLat[] }];
    if (geometry.type === "MultiLineString")
      return geometry.coordinates.map((line) => ({ ...kinds, line: line as LngLat[] }));
    return [];
  });
}
