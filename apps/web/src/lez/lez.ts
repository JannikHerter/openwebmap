import { type LezFeature, type LezProperties, lezActive } from "@openwebmap/shared";
import type { Vehicle } from "../directions/valhalla.ts";
import { bboxOf, inPolygon, type LngLat } from "../lib/geo.ts";

/** Low-emission zones (built by scripts/data/download.sh lez), loaded once when needed. */
let zones: Promise<LezFeature[]> | undefined;

export function loadZones(): Promise<LezFeature[]> {
  zones ??= fetch("/tiles/lez.geojson")
    .then(async (response) => {
      if (!response.ok) throw new Error(response.statusText);
      const { features } = (await response.json()) as { features: LezFeature[] };
      if (!Array.isArray(features)) throw new Error("Missing zone features");
      return features;
    })
    .catch(() => {
      zones = undefined; // try again next time
      return [];
    });
  return zones;
}

/** Whether a zone matters for this vehicle (rules per country, see packages/shared/src/lez.ts). */
export function relevantFor(p: LezProperties, vehicle: Vehicle): boolean {
  if (vehicle === "truck") return true;
  if (p.vehicles === "goods") return false;
  // motorcycles and mopeds are exempt from German Umweltzonen
  if ((vehicle === "motorcycle" || vehicle === "scooter") && p.sticker === "green") return false;
  return true;
}

function polygonsOf(g: LezFeature["geometry"]) {
  return g.type === "Polygon" ? [g.coordinates] : g.coordinates;
}

/**
 * Zones the route passes through (in route order, one entry per zone name). German
 * Umweltzonen don't apply on motorways (Bundesautobahnen are exempt): with the route's
 * maneuvers, motorway stretches don't count for sticker zones.
 */
export function zonesOnRoute(
  shape: LngLat[],
  all: LezFeature[],
  vehicle: Vehicle,
  day = new Date().toISOString().slice(0, 10),
  maneuvers: Array<{ beginShapeIndex: number; endShapeIndex: number; highway?: boolean }> = [],
): LezProperties[] {
  if (!shape.length || !all.length) return [];
  const [west, south, east, north] = bboxOf(shape);
  const motorway = new Uint8Array(shape.length);
  for (const m of maneuvers)
    if (m.highway)
      // the ends are where the route joins and leaves the motorway: those count
      for (let i = m.beginShapeIndex + 1; i < m.endShapeIndex && i < shape.length; i++)
        motorway[i] = 1;
  const candidates = all
    .filter((z) => lezActive(z.properties, day) && relevantFor(z.properties, vehicle))
    .map((z) => {
      const polys = polygonsOf(z.geometry);
      let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const rings of polys)
        for (const [x, y] of rings[0] ?? []) {
          w = Math.min(w, x);
          e = Math.max(e, x);
          s = Math.min(s, y);
          n = Math.max(n, y);
        }
      return { z, polys, bbox: [w, s, e, n] as const };
    });
  const hits: Array<{ index: number; p: LezProperties }> = [];
  for (const c of candidates) {
    // Most cities are far from this route. Skip those without scanning its points.
    const [w, s, e, n] = c.bbox;
    if (w > east || e < west || s > north || n < south) continue;
    const sticker = c.z.properties.sticker !== undefined;
    const index = shape.findIndex(
      (p, i) =>
        !(sticker && motorway[i]) &&
        p[0] >= w &&
        p[0] <= e &&
        p[1] >= s &&
        p[1] <= n &&
        c.polys.some((rings) => inPolygon(p, rings)),
    );
    if (index >= 0) hits.push({ index, p: c.z.properties });
  }
  const seen = new Set<string>();
  return hits
    .sort((a, b) => a.index - b.index)
    .map((h) => h.p)
    .filter((p) => !seen.has(p.name) && seen.add(p.name));
}
