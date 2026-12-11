import type { WeatherWarning } from "@openwebmap/shared";

/** A warning with the area it holds for (lon/lat rings, outer ring first). */
export type Ring = Array<[number, number]>;
export interface Area {
  warning: WeatherWarning;
  polygons: Ring[][];
  bbox: [number, number, number, number];
}

/** The area of a warning with its bounding box; undefined without a polygon. */
export function areaOf(warning: WeatherWarning, polygons: Ring[][]): Area | undefined {
  if (!polygons.length) return undefined;
  const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const rings of polygons)
    for (const [x, y] of rings[0] ?? []) {
      bbox[0] = Math.min(bbox[0], x);
      bbox[1] = Math.min(bbox[1], y);
      bbox[2] = Math.max(bbox[2], x);
      bbox[3] = Math.max(bbox[3], y);
    }
  return { warning, polygons, bbox };
}

/** Even-odd test: inside the outer ring and not in a hole. */
export function inRings([x, y]: [number, number], rings: Ring[]): boolean {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (!a || !b) continue;
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
  return inside;
}

/** Whether a point is in the area (its box first). */
export function inArea(pt: [number, number], area: Area): boolean {
  const [w, s, e, n] = area.bbox;
  return (
    pt[0] >= w &&
    pt[0] <= e &&
    pt[1] >= s &&
    pt[1] <= n &&
    area.polygons.some((rings) => inRings(pt, rings))
  );
}
