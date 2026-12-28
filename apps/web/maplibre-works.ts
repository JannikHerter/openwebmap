import { estimate, type Feature, type Outline, type Point } from "./maplibre-roofs.ts";
import { type Sites, unit, within } from "./maplibre-sites.ts";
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
  const reach = sites.water ? 6 : ring.length >= 11 ? 11 : 14;
  const a = ring[0] as Point;
  const metres = unit(tile);
  if (
    !ring.some((p) => ((p.x - a.x) ** 2 + (p.y - a.y) ** 2) * (factor * metres) ** 2 >= reach ** 2)
  )
    return;
  const f = frame(ring, factor, metres);
  if (!f) return;
  const { length, width, fill } = f;
  const edge = sourceEdge(f, tile);
  // Clipping can introduce two extra corners right on the water's
  // boundary. Sample just inside the building at those corners.
  // A moored vessel can end in a tapered bow. Require the complete
  // slender outline on the water, including the middle of each side.
  const vessel =
    boathouse && !edge && fill >= 0.65 && fill < 0.9 && length >= 12 && length >= 3 * width;
  const boat =
    boathouse &&
    (vessel || fill >= 0.86) &&
    length >= 6 &&
    length <= 45 &&
    width >= 3 &&
    within(sites.water, f) &&
    ring.every(
      (p, i) =>
        within(sites.water, {
          x: 0.97 * p.x * factor + 0.03 * f.x,
          y: 0.97 * p.y * factor + 0.03 * f.y,
        }) &&
        (!vessel ||
          !i ||
          within(sites.water, {
            x: (p.x + (ring[i - 1] as Point).x) * 0.5 * factor,
            y: (p.y + (ring[i - 1] as Point).y) * 0.5 * factor,
          })),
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
  const size = length * width * fill;
  const hall =
    length >= 28 &&
    width >= 12 &&
    (height ?? 10) <= 18 &&
    ((size >= 340 && fill >= 0.94 && length >= 2.2 * width && (height ?? 7) <= 9) ||
      (width >= 15 && size >= 500 && fill >= 0.86) ||
      (width >= 15 && size >= 2200 && fill >= 0.68 && ring.length <= 19));
  if (!boat && (!(tank || hall) || !within(sites.works, f))) return;
  // At a source boundary one half of a depot may have the dimensions
  // of a house. Leave both at the same default height in that case.
  if (!edge || boat)
    estimate(
      feature,
      estimates,
      boat
        ? vessel
          ? 3.2
          : 5
        : tank
          ? Math.min(17, 7 + width * 0.19)
          : Math.min(13, 5.5 + width * 0.1),
    );
  if (tank) return 4099;
  return (
    (boat ? (vessel ? 12288 : 10240) : 8192) +
    (Math.round((Math.atan2(f.dy, f.dx) * 2048) / Math.PI) & 2047)
  );
}
