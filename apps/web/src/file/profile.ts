import { climb, type ElevationProfile, smoothHeights } from "../directions/valhalla.ts";
import type { Line } from "../importer/shapes.ts";
import { distanceM, type LngLat, lineLength } from "../lib/geo.ts";

/*
 * Length, climb and height profile of a track in a file. The heights are the file's own or those of
 * our terrain (heights.ts), counted the same way as a route's. The Android app's
 * core/file/Profile.kt does the same.
 */

/** As far apart as the samples of a route's profile. */
const STEP_M = 30;
/** More samples than this only cost time: from 600 km on they are further apart. */
export const MAX_SAMPLES = 20_000;
/** So many points of a profile are drawn: a phone has fewer pixels for it. */
export const MAX_DRAWN = 600;

/** A track's length, without the way across its gaps. */
export const lengthM = (lines: Line[]) => lines.reduce((sum, l) => sum + lineLength(l.points), 0);

/** Points at even distances along a track. */
export interface Samples {
  points: LngLat[];
  /** How far along the track each is; a gap adds nothing. */
  distancesM: number[];
  /** The file's heights there, if it has them (NaN where it doesn't say). */
  heightsM?: number[];
  /** Where in `points` each line begins. */
  starts: number[];
}

export function sample(lines: Line[]): Samples {
  const step = Math.max(STEP_M, lengthM(lines) / MAX_SAMPLES);
  const points: LngLat[] = [];
  const distancesM: number[] = [];
  const heightsM: number[] = [];
  const starts: number[] = [];
  let offset = 0;
  for (const { points: line, heights: known } of lines) {
    const heights = known && withoutGaps(known);
    starts.push(points.length);
    const add = (at: LngLat, along: number, height = Number.NaN) => {
      points.push(at);
      distancesM.push(offset + along);
      heightsM.push(height);
    };
    let along = 0;
    let next = step;
    for (const [i, b] of line.entries()) {
      const a = line[i - 1];
      if (!a) {
        add(b, 0, heights?.[0]);
        continue;
      }
      const from = heights?.[i - 1] ?? Number.NaN;
      const to = heights?.[i] ?? Number.NaN;
      const d = distanceM(a, b);
      for (; next < along + d; next += step) {
        const f = (next - along) / d;
        add([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], next, from + (to - from) * f);
      }
      along += d;
      if (i === line.length - 1 && along > 0) add(b, along, to);
    }
    offset += along;
  }
  const known = lines.some((l) => l.heights);
  return { points, distancesM, starts, ...(known ? { heightsM } : {}) };
}

export interface TrackProfile extends ElevationProfile {
  points: LngLat[];
  starts: number[];
}

/**
 * The profile with these heights (one a sample); undefined when too many are missing to say
 * anything, or for a track without a length.
 */
export function profileOf(samples: Samples, heights: number[]): TrackProfile | undefined {
  const { points, distancesM, starts } = samples;
  const known = heights.reduce((n, h) => n + (Number.isNaN(h) ? 0 : 1), 0);
  if (points.length < 2 || !distancesM.at(-1) || known < heights.length * 0.9) return undefined;
  const full = withoutGaps(heights);
  // What lies between two lines was not walked: each goes on at the height where the one before it
  // ended. (Counted one by one, a watch that pauses at every stop would lose each short climb.)
  const breaks = new Set(starts);
  let jump = 0;
  const walked = full.map((h, i) => {
    if (i && breaks.has(i)) jump += h - (full[i - 1] as number);
    return h - jump;
  });
  const drawn = drawnOf(full);
  const at = <T>(values: T[]) => drawn.map((i) => values[i] as T);
  return {
    points: at(points),
    distancesM: at(distancesM),
    heightsM: at(full),
    starts: firstDrawn(drawn, starts),
    ...climb(smoothHeights(walked), 5),
  };
}

/** Which samples are drawn: of every so many the lowest and the highest, so no summit is lost. */
function drawnOf(heights: number[]): number[] {
  if (heights.length <= MAX_DRAWN) return heights.map((_, i) => i);
  const size = Math.ceil(heights.length / (MAX_DRAWN / 2 - 1));
  const drawn = new Set([0]);
  for (let from = 0; from < heights.length; from += size) {
    let low = from;
    let high = from;
    for (let i = from; i < Math.min(from + size, heights.length); i++) {
      if ((heights[i] as number) < (heights[low] as number)) low = i;
      if ((heights[i] as number) > (heights[high] as number)) high = i;
    }
    drawn.add(Math.min(low, high)).add(Math.max(low, high));
  }
  return [...drawn.add(heights.length - 1)];
}

/** The first drawn sample of each line, each once. */
function firstDrawn(drawn: number[], starts: number[]): number[] {
  const first: number[] = [];
  let d = 0;
  for (const start of starts) {
    while (d < drawn.length && (drawn[d] as number) < start) d++;
    if (d < drawn.length && first.at(-1) !== d) first.push(d);
  }
  return first;
}

/** Missing heights (NaN) evenly between the ones around them. */
function withoutGaps(heights: number[]): number[] {
  const full = [...heights];
  let last = -1;
  for (let i = 0; i <= full.length; i++) {
    if (i < full.length && Number.isNaN(full[i])) continue;
    const from = full[last] ?? full[i];
    const to = full[i] ?? from;
    if (from === undefined || to === undefined) break;
    for (let k = last + 1; k < i; k++) full[k] = from + ((to - from) * (k - last)) / (i - last);
    last = i;
  }
  return full;
}
