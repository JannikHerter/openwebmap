import { bboxOf, bearingDeg, cumulative, type LngLat, pointAlong, snapToLine } from "../lib/geo.ts";
import { type Stretch, stretchesIn, tileOf } from "./outside.ts";
import { covers, type SkyTable } from "./sky.ts";
import { type Hidden, hiddenAt } from "./sun.ts";

/** How much of a way lies in the sun, and how much behind trees: shares of its length. */
export interface SunAlong {
  sun: number;
  trees: number;
}

export interface Way {
  shape: LngLat[];
  /** When it starts, and how long it takes. */
  start: number;
  timeS: number;
}

const STEP_M = 20;
/** A street's line and the route's come from the same map: farther off it is another street. */
const NEAR_M = 12;
const PARALLEL_DEG = 30;
/** With less of the way known, or the sun down for more of it, there is no share to tell. */
const KNOWN = 0.8;
/** The sun moves by a degree in four minutes. */
const SAME_SUN_MS = 5 * 60_000;
/** ~1.5 km each, ~100 kB in a big city: more isn't loaded for a line of text. */
const MAX_TILES = 16;

const CELL = 0.0005;
const cellOf = (degrees: number) => Math.floor(degrees / CELL);
/** At 60° north a degree of longitude is half as long as one of latitude. */
const RIM = [0.00025, 0.00012] as const;

/** The middles of streets, found by place. */
export function byPlace(stretches: Stretch[]) {
  const cells = new Map<string, Stretch[]>();
  for (const { line, s, ...kinds } of stretches) {
    if (s) continue;
    for (let i = 1; i < line.length; i++) {
      const part = [line[i - 1], line[i]] as [LngLat, LngLat];
      const stretch = { ...kinds, line: part };
      const [[x0, y0], [x1, y1]] = part;
      for (let x = cellOf(Math.min(x0, x1) - RIM[0]); x <= cellOf(Math.max(x0, x1) + RIM[0]); x++)
        for (
          let y = cellOf(Math.min(y0, y1) - RIM[1]);
          y <= cellOf(Math.max(y0, y1) + RIM[1]);
          y++
        ) {
          const key = `${x},${y}`;
          const cell = cells.get(key);
          if (cell) cell.push(stretch);
          else cells.set(key, [stretch]);
        }
    }
  }
  return (p: LngLat) => cells.get(`${cellOf(p[0])},${cellOf(p[1])}`) ?? [];
}

/** The shares of one way; undefined where too little is known, or in the dark. */
export function sunAlong(
  sky: SkyTable,
  near: (p: LngLat) => Stretch[],
  { shape, start, timeS }: Way,
): SunAlong | undefined {
  const lengths = cumulative(shape);
  const total = lengths.at(-1) ?? 0;
  const steps = Math.max(1, Math.round(total / STEP_M));
  const suns = new Map<number, Hidden | undefined>();
  let [known, sun, trees, from] = [0, 0, 0, 0];
  for (let i = 0; i < steps; i++) {
    const along = ((i + 0.5) * total) / steps;
    const { point: p, index } = pointAlong(shape, lengths, along, from);
    from = index;
    const bearing = bearingDeg(shape[index] as LngLat, shape[index + 1] as LngLat);
    let best: { stretch: Stretch; distance: number } | undefined;
    for (const stretch of near(p)) {
      const [a, b] = stretch.line as [LngLat, LngLat];
      const turn = Math.abs(((bearingDeg(a, b) - bearing + 450) % 180) - 90);
      if (turn > PARALLEL_DEG) continue;
      const distance = snapToLine(stretch.line, p)?.distanceM ?? Number.POSITIVE_INFINITY;
      if (distance <= NEAR_M && distance < (best?.distance ?? Number.POSITIVE_INFINITY))
        best = { stretch, distance };
    }
    if (!best) continue;
    const slot = Math.round((start + (along / total) * timeS * 1000) / SAME_SUN_MS);
    if (!suns.has(slot)) suns.set(slot, hiddenAt(sky, slot * SAME_SUN_MS, p));
    const hidden = suns.get(slot);
    const { c, t } = best.stretch;
    // the sun is down, or a table that doesn't have this kind
    if (hidden?.solid[c] === undefined || hidden.trees[t] === undefined) continue;
    known++;
    if (hidden.solid[c]) continue;
    if (hidden.trees[t]) trees++;
    else sun++;
  }
  return known / steps >= KNOWN ? { sun: sun / known, trees: trees / known } : undefined;
}

/** The tiles a way goes through. */
function tilesOf(shape: LngLat[]) {
  const tiles = new Map<string, [number, number]>();
  const lengths = cumulative(shape);
  let from = 0;
  for (let m = 0; m <= (lengths.at(-1) ?? 0); m += STEP_M) {
    const { point, index } = pointAlong(shape, lengths, m, from);
    from = index;
    const tile = tileOf(point);
    tiles.set(String(tile), tile);
  }
  return tiles;
}

/** The streets of the tiles read last, to ask again without reading them again. */
export type Streets = Map<string, Promise<(p: LngLat) => Stretch[]>>;

/**
 * The shares of a route and its alternatives, in their order. A way that leaves the area, or
 * needs too many tiles beside those before it, has none.
 */
export async function sunOf(
  sky: SkyTable,
  ways: Way[],
  streets: Streets,
): Promise<(SunAlong | undefined)[]> {
  let wanted = new Map<string, [number, number]>();
  const read = ways.map(({ shape }) => {
    const [west, south, east, north] = bboxOf(shape);
    if (!covers(sky, [west, south]) || !covers(sky, [east, north])) return false;
    const more = new Map([...wanted, ...tilesOf(shape)]);
    if (more.size > MAX_TILES) return false;
    wanted = more;
    return true;
  });
  for (const key of streets.keys()) if (!wanted.has(key)) streets.delete(key);
  const found = new Map(
    await Promise.all(
      [...wanted].map(async ([key, tile]) => {
        let part = streets.get(key);
        if (!part) {
          part = stretchesIn(sky.tiles, tile).then(byPlace);
          streets.set(key, part);
          part.catch(() => streets.delete(key));
        }
        return [key, await part] as const;
      }),
    ),
  );
  const near = (p: LngLat) => found.get(String(tileOf(p)))?.(p) ?? [];
  return ways.map((way, i) => (read[i] ? sunAlong(sky, near, way) : undefined));
}
