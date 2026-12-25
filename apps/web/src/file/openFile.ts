import { toSaved } from "../importer/item.ts";
import type { Imported } from "../importer/readFiles.ts";
import { near, type Shape } from "../importer/shapes.ts";
import type { LngLat } from "../lib/geo.ts";
import { cleanName } from "../place/lists.ts";
import { placeOnly } from "../place/saved.ts";
import { readSaved } from "../place/savedStore.ts";
import type { Place } from "../search/photon.ts";
import type { Action } from "../state.tsx";

/** A file somebody looks at: only in the app's memory, until it is closed. */
export interface OpenFile extends Imported {
  /** Another one each time: what the panel says of one file isn't said of the next. */
  id: number;
  /** What it is called, for its headline. */
  name: string;
  drawing: Shape[];
  /** Its places that have a position, for the map and their cards. */
  places: Place[];
}

let opened = 0;

/** Shows what was read of these files, with the first track selected. */
export function openFile(files: { name: string }[], read: Imported): Action {
  const { drawing = [] } = read;
  // (one that is only roughly known would lie next to the track it belongs to)
  const exact = read.items.filter((item) => item.lngLat && !item.approximate);
  const [first = "", ...others] = files.map(({ name }) => name.replace(/\.\w+$/, ""));
  const track = drawing.findIndex((shape) => shape.lines.some((line) => line.points.length > 1));
  return {
    type: "openFile",
    file: {
      ...read,
      id: ++opened,
      name: cleanName(others.length ? `${first} + ${others.length}` : first, 200),
      drawing,
      places: toSaved(exact, readSaved()).map(placeOnly),
    },
    shape: track < 0 ? undefined : track,
  };
}

/** What lies on the map of these: west, south, east, north. East of 180° across that line. */
export function boundsOf(
  shapes: Shape[],
  points: LngLat[] = [],
): [number, number, number, number] | undefined {
  let box: [number, number, number, number] | undefined;
  const add = (line: LngLat[]) => {
    const first = line[0];
    if (!first) return;
    // (another track may lie on the other side of the 180° line)
    const shift = box ? near(first[0], (box[0] + box[2]) / 2) - first[0] : 0;
    box ??= [first[0], first[1], first[0], first[1]];
    for (const [lon, lat] of line) {
      box[0] = Math.min(box[0], lon + shift);
      box[1] = Math.min(box[1], lat);
      box[2] = Math.max(box[2], lon + shift);
      box[3] = Math.max(box[3], lat);
    }
  };
  for (const { lines, areas } of shapes) {
    for (const { points } of lines) add(points);
    for (const [outline] of areas) if (outline) add(outline);
  }
  for (const point of points) add([point]);
  return box;
}
