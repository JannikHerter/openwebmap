import type { LngLat } from "../lib/geo.ts";

/*
 * The lines and areas of a file, as it has them: for looking at them (openFile.ts), not for saving.
 * The Android app's core/importer/Shapes.kt does the same.
 */

/** A line without a gap: a track's segment, a route. A single point is one too. */
export interface Line {
  points: LngLat[];
  /** What the file says about the height of each, in metres; NaN where it says nothing. */
  heights?: number[];
}

/** A track, a route or an area with what belongs to it, under the file's name for it ("" for none). */
export interface Shape {
  name: string;
  /** Between two of them there is a gap: nobody knows the way there, so none is drawn. */
  lines: Line[];
  /** Areas, each its outline and then its holes. */
  areas: LngLat[][][];
}

/** So many points of all shapes together are kept: a day's recording has 86,400. */
export const MAX_POINTS = 300_000;
/** So many shapes: more can't be told apart in a list, nor on the map. */
export const MAX_SHAPES = 5_000;

/** Heights beyond these are no heights ("-9999", "-32768"); planes record theirs too. */
const isHeight = (h: number) => h > -1000 && h < 20_000;

/** Collects a line point by point, across the 180° line without a jump around the world. */
export class LineReader {
  private readonly points: LngLat[] = [];
  private readonly heights: number[] = [];

  add(at: LngLat | undefined, height = Number.NaN): void {
    if (!at) return;
    const last = this.points.at(-1);
    this.points.push(last ? [near(at[0], last[0]), at[1]] : at);
    this.heights.push(isHeight(height) ? height : Number.NaN);
  }

  /** The line, if it has a point at all. */
  done(): Line | undefined {
    const { points, heights } = this;
    if (!points.length) return undefined;
    // (0 everywhere is what programs write that don't know the height)
    return heights.some((h) => h) ? { points, heights } : { points };
  }
}

/** The same meridian, on the side of the 180° line that is nearer to `other`. */
export const near = (lon: number, other: number) => lon + 360 * Math.round((other - lon) / 360);

/** How much more is read; `cut` once something didn't fit. */
export interface Room {
  points: number;
  shapes: number;
  cut: boolean;
}

/** What fits of these shapes into the room that is left; a line is cut where it ends. */
export function fitting(shapes: Shape[], room: Room): Shape[] {
  const kept: Shape[] = [];
  for (const shape of shapes) {
    if (room.points <= 0 || room.shapes <= 0) {
      room.cut = true;
      break;
    }
    const lines: Line[] = [];
    for (const { points, heights } of shape.lines) {
      const n = Math.min(points.length, room.points);
      if (n < points.length) room.cut = true;
      if (n <= 0) break;
      room.points -= n;
      lines.push(
        n === points.length
          ? { points, ...(heights ? { heights } : {}) }
          : { points: points.slice(0, n), ...(heights ? { heights: heights.slice(0, n) } : {}) },
      );
    }
    // (half an outline is another area: whole or not at all)
    const areas = shape.areas.filter((rings) => {
      const n = rings.reduce((sum, ring) => sum + ring.length, 0);
      if (n > room.points) {
        room.cut = true;
        return false;
      }
      room.points -= n;
      return true;
    });
    if (!lines.length && !areas.length) continue;
    room.shapes--;
    kept.push({ name: shape.name, lines, areas });
  }
  return kept;
}
