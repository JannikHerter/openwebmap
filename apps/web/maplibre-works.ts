import { estimate, type Feature, type Outline, type Point } from "./maplibre-roofs.ts";
import { inside, type Sites, unit } from "./maplibre-sites.ts";
import { frame, sourceEdge } from "./maplibre-structures.ts";

// Industrial zoning alone doesn't distinguish a workshop from an office.
// Require the proportions of a low, broad hall or a round storage tank.
// Use the original area, including every hole, at all overzoom levels.
export function works(
  tile: Point & { z: number },
  feature: Feature,
  polygon: Point[][],
  whole: Outline | undefined,
  sites: Sites,
  estimates: Uint8Array,
) {
  const { kind, height, min_height } = feature.properties;
  if (
    kind !== "building" ||
    min_height ||
    (height && height < 2.5) ||
    polygon.length !== 1 ||
    (whole?.rings && whole.rings.length !== 1)
  )
    return;
  const ring = whole?.ring ?? polygon[0],
    factor = whole?.factor ?? 1;
  if (!ring || ring.length < 5 || ring.length > 128) return;
  const boathouse = sites.water && ring.length <= 10 && (height ?? 6) < 9;
  if (!boathouse && !sites.works) return;
  // One corner must be at least half the hall's minimum length away.
  const reach = sites.water ? 6 : ring.length >= 11 ? 11 : 17.5;
  const a = ring[0] as Point;
  const metres = unit(tile);
  if (
    !ring.some((p) => ((p.x - a.x) ** 2 + (p.y - a.y) ** 2) * (factor * metres) ** 2 >= reach ** 2)
  )
    return;
  const f = frame(ring, factor, metres);
  if (!f) return;
  const { length, width, fill } = f;
  const contains = (groups: Sites["works"], p: Point) =>
    groups?.some((area) => {
      let hit = false;
      for (const boundary of area.rings) if (inside(p, boundary, area.factor)) hit = !hit;
      return hit;
    });
  const edge = sourceEdge(f, tile);
  // Clipping can introduce two extra corners right on the water's
  // boundary. Sample just inside the building at those corners.
  const boat =
    boathouse &&
    fill >= 0.86 &&
    length >= 6 &&
    length <= 45 &&
    width >= 3 &&
    contains(sites.water, f) &&
    ring.every((p) =>
      contains(sites.water, {
        x: 0.97 * p.x * factor + 0.03 * f.x,
        y: 0.97 * p.y * factor + 0.03 * f.y,
      }),
    );
  const tank =
    ring.length >= 11 &&
    length >= 10 &&
    width >= 0.94 * length &&
    fill >= 0.73 &&
    fill <= 0.819 &&
    ring.every(
      (p) =>
        Math.abs((Math.hypot(p.x * factor - f.x, p.y * factor - f.y) * metres * 2) / length - 1) <
        0.09,
    );
  const hall =
    length >= 35 && width >= 16 && length * width >= 900 && fill >= 0.89 && (height ?? 10) <= 18;
  if (!boat && (!(tank || hall) || !contains(sites.works, f))) return;
  // At a source boundary one half of a depot may have the dimensions
  // of a house. Leave both at the same default height in that case.
  if (!edge || boat)
    estimate(
      feature,
      estimates,
      boat ? 5 : tank ? Math.min(17, 7 + width * 0.19) : Math.min(13, 5.5 + width * 0.1),
    );
  if (tank) return 4099;
  return (boat ? 10240 : 8192) + (Math.round((Math.atan2(f.dy, f.dx) * 2048) / Math.PI) & 2047);
}
