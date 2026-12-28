import { CLOSED_BOXES } from "./closed-boxes.ts";
import { CLOSED_OUTLINES } from "./closed-outlines.ts";
import type { Position } from "./index.ts";
import { decodePolyline } from "./polyline.ts";

/**
 * Areas that no route may enter, leave or cross (CLOSED_AREAS and the enclaves of CLOSED_BORDERS
 * in scripts/data/regions.sh). The routing graph has no road over their outlines, but for a large
 * one that may lead through an enclave: only stops are refused. The apps ask here first, to say why,
 * and because the router has an answer all the same: between two places inside, or for a small
 * enclave to the closest road outside. The Android port is in core/geo/ClosedAreas.kt.
 */
let outlines: Position[][] | undefined;

/** Whether a point is in a closed area of one of these countries (ISO codes in lower case). */
export function inClosedArea([x, y]: Position, countries: readonly string[]): boolean {
  outlines ??= CLOSED_OUTLINES.map((line) => decodePolyline(line, 4));
  return outlines.some((line, area) => {
    if (!countries.includes(CLOSED_BOXES[area]?.[0] ?? "")) return false;
    let inside = false;
    for (let i = 1; i < line.length; i++) {
      const [x1, y1] = line[i - 1] as Position;
      const [x2, y2] = line[i] as Position;
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside;
    }
    return inside;
  });
}
