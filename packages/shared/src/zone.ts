import type { Position } from "./index.ts";
import { decodePolyline } from "./polyline.ts";
import { GRID_ROWS, GRID_SOUTH, GRID_WEST, GRID_ZONES } from "./zone-grid.ts";

/**
 * The time zone of a point: the one place that knows it, for the web app and the services
 * (the Android app has a port, core/geo/Zones.kt, on the same generated borders).
 *
 * The data are only the lines where one zone meets another (scripts/data/time-zones.ts), so
 * countries on one clock share one name: Lisbon answers "Europe/London", Rome "Europe/Berlin".
 * It's for reckoning, never for showing. The offsets and the summer time come from the time zone
 * database of the runtime (Intl).
 */

/** How many steps a degree has in the borders: about 55 m. */
export const BORDER_STEPS = 2000;
const PRECISION = Math.log10(BORDER_STEPS);
/** Segments of a border looked at together. */
const PIECE = 32;

/** Which zones lie left and right of a line ("" at sea, beyond the territorial waters). */
type Border = {
  left: string;
  right: string;
  line: Position[];
  west: number;
  east: number;
  north: number;
};

function decode(borders: string): Border[] {
  const [names = "", ...rows] = borders.split("\n");
  const zones = names.split(" ");
  return rows.flatMap((row) => {
    const zone = (at: number) => zones[row.charCodeAt(at) - 65] ?? "";
    const line = decodePolyline(row.slice(2), PRECISION);
    const pieces: Border[] = [];
    // short pieces: a lookup then only walks the few that pass north of its point
    for (let from = 0; from < line.length - 1; from += PIECE) {
      const piece = line.slice(from, from + PIECE + 1);
      const lons = piece.map((p) => p[0]);
      pieces.push({
        left: zone(0),
        right: zone(1),
        line: piece,
        west: Math.min(...lons),
        east: Math.max(...lons),
        north: Math.max(...piece.map((p) => p[1])),
      });
    }
    return pieces;
  });
}

/**
 * The zone of a point, from the generated borders (`ZONE_BORDERS`).
 *
 * Straight north of the point is a first border, and the point is on that border's south side.
 * At sea the nearest zone counts: a ferry keeps the clock of the coast.
 */
export function zoneLookup(borders: string): (p: Position) => string {
  let decoded: Border[] | undefined;
  return ([lon, lat]) => {
    decoded ??= decode(borders);
    let first = Number.POSITIVE_INFINITY;
    let zone = "";
    for (const { left, right, line, west, east, north } of decoded) {
      if (lon < west || lon > east || lat > north) continue;
      for (let i = 1; i < line.length; i++) {
        const [x1, y1] = line[i - 1] as Position;
        const [x2, y2] = line[i] as Position;
        if (x1 > lon === x2 > lon) continue;
        const y = y1 + ((lon - x1) * (y2 - y1)) / (x2 - x1);
        if (y < lat || y >= first) continue;
        first = y;
        // eastwards the south side is on the right
        zone = x2 > x1 ? right : left;
      }
    }
    return zone || nearestCoast(decoded, [lon, lat]);
  };
}

/** The zone whose waters (12 nautical miles off its coast) are nearest. */
function nearestCoast(borders: Border[], [lon, lat]: Position): string {
  const k = Math.cos((lat * Math.PI) / 180);
  let nearest = Number.POSITIVE_INFINITY;
  let zone = "";
  for (const { left, right, line } of borders) {
    if (left && right) continue;
    for (let i = 1; i < line.length; i++) {
      const [x1, y1] = line[i - 1] as Position;
      const [x2, y2] = line[i] as Position;
      const [dx, dy] = [(x2 - x1) * k, y2 - y1];
      const [px, py] = [(lon - x1) * k, lat - y1];
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (!(d < nearest)) continue;
      nearest = d;
      zone = left || right;
    }
  }
  return zone;
}

/** A square degree of the grid: its zone, and whether that holds for all of it. */
export function zoneOfSquare([lon, lat]: Position): { zone: string; sure: boolean } | undefined {
  const letter = GRID_ROWS[Math.floor(lat) - GRID_SOUTH]?.[Math.floor(lon) - GRID_WEST];
  if (!letter) return undefined;
  const capital = letter.toUpperCase();
  return { zone: GRID_ZONES[capital.charCodeAt(0) - 65] ?? "", sure: letter === capital };
}
