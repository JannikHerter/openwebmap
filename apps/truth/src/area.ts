import type { Position } from "@openwebmap/shared";

/** An area as GeoJSON has it. */
export interface Area {
  type: "MultiPolygon";
  coordinates: Position[][][];
}

const side = (a: Position, b: Position, p: Position) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const cross = (a: Position, b: Position, c: Position, d: Position) =>
  side(a, b, c) > 0 !== side(a, b, d) > 0 && side(c, d, a) > 0 !== side(c, d, b) > 0;

/** Is all of the line in the area? Not if it leaves it on the way. */
export function isInside(line: Position[], area: Area): boolean {
  const [start] = line;
  if (!start) return false;
  const [lon, lat] = start;
  const lons = line.map((p) => p[0]);
  const lats = line.map((p) => p[1]);
  const [west, east] = [Math.min(...lons), Math.max(...lons)];
  const [south, north] = [Math.min(...lats), Math.max(...lats)];
  let inside = false;
  for (const ring of area.coordinates.flat())
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1] as Position, ring[i] as Position];
      // a ray to the east from the start: every border it meets changes the side
      if (
        a[1] > lat !== b[1] > lat &&
        side(a, b, start) > 0 === b[1] > a[1] &&
        lon <= Math.max(a[0], b[0])
      )
        inside = !inside;
      if (Math.max(a[0], b[0]) < west || Math.min(a[0], b[0]) > east) continue;
      if (Math.max(a[1], b[1]) < south || Math.min(a[1], b[1]) > north) continue;
      for (let k = 1; k < line.length; k++)
        if (cross(a, b, line[k - 1] as Position, line[k] as Position)) return false;
    }
  return inside;
}
