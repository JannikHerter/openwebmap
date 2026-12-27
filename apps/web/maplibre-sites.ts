import type { Outline, Point } from "./maplibre-roofs.ts";

interface Tags {
  kind?: string;
  kind_detail?: string;
  height?: number;
  owmHeight?: number;
}

interface SourceFeature {
  type: number;
  properties: Tags;
  extent: number;
  id?: number;
  loadGeometry(): Point[][];
}

export function sites() {
  return {
    addresses: [] as Point[],
    churches: [] as Point[],
    numbers: 0,
    buildings: 0,
    measured: 0,
    total: 0,
  };
}
type Sites = ReturnType<typeof sites>;

export interface Neighbours {
  numbers: number;
  buildings: number;
  typical: number;
  hasSteeples: boolean;
  addressed(ring: Point[], x: number, y: number, right: number, bottom: number): boolean;
  church(ring: Point[], part: boolean, holes?: Point[][]): boolean;
}

/** Inserted into the tile worker by value. Keep the same statistics across all
 * children of a z15 tile. Keep points only near this child, including a margin
 * for a front door or a steeple just across the edge. Never add them to the map. */
export function site(sites: Sites, properties: Tags, point: Point | undefined, extent: number) {
  const { kind, kind_detail, height } = properties;
  if (kind === "building") {
    sites.buildings++;
    // Tall landmarks and low garages make poor reference heights for houses.
    if (height !== undefined && height >= 7 && height <= 23) {
      sites.measured++;
      sites.total += height;
    }
    return;
  }
  if (!point) return;
  const address = kind === "address";
  if (address) sites.numbers++;
  else if (kind_detail !== "christian" || (kind !== "place_of_worship" && kind !== "attraction"))
    return;
  const scale = 8192 / extent;
  const x = point.x * scale,
    y = point.y * scale;
  // Any intact roof fits in this range. A church can span several children.
  if (address && (x <= -16384 || x >= 16384 || y <= -16384 || y >= 16384)) return;
  (address ? sites.addresses : sites.churches).push({ x, y });
}

/** Match a church to its outline first so the choir, nave and individual
 * sections of a steeple share one material. Only build an address index if
 * the map is drawing the extrusion bucket. */
export function neighbours(
  buildings: { feature: SourceFeature }[],
  pois: { length: number; feature(i: number): SourceFeature } | undefined,
  parent: Sites | undefined,
  shapes: WeakMap<Tags, Outline>,
  add: typeof site,
  z: number,
  create: typeof sites,
  extra?: Point[],
  tile?: Point,
): Neighbours | undefined {
  if (z < 15) return;
  const local = parent ?? create();
  if (!parent) {
    for (const { feature: f } of buildings) {
      add(local, f.properties, f.type === 1 ? f.loadGeometry()[0]?.[0] : undefined, f.extent);
    }
    if (pois)
      for (let i = 0; i < pois.length; i++) {
        const f = pois.feature(i);
        if (f.properties.kind_detail === "christian")
          add(local, f.properties, f.loadGeometry()[0]?.[0], f.extent);
      }
  }
  const { addresses, numbers, measured, total } = local;
  // A handful of churches get their name from the separate POI overlay.
  // Its coordinates are in world space. Keep the cached parent untouched.
  let churches = local.churches;
  if (extra && tile) {
    const n = 2 ** z;
    for (const p of extra) {
      const x = p.x * n - tile.x,
        y = p.y * n - tile.y;
      if (x < -2 || y < -2 || x > 3 || y > 3) continue;
      if (churches === local.churches) churches = churches.slice();
      churches.push({ x: x * 8192, y: y * 8192 });
    }
  }
  if (!numbers && !churches.length && measured < 12) return;

  // Roughly 50 m cells at European latitudes, independent of overzoom.
  const step = 512 * 2 ** (z - 15);
  const cells = new Map<number, Point[]>();
  for (const p of addresses) {
    const key = Math.floor(p.y / step) * 32 + Math.floor(p.x / step);
    let list = cells.get(key);
    if (!list) {
      list = [];
      cells.set(key, list);
    }
    list.push(p);
  }
  const inside = (p: Point, ring: Point[], factor = 1) => {
    const x = p.x / factor,
      y = p.y / factor;
    let hit = false;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1] as Point,
        b = ring[i] as Point;
      if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)) hit = !hit;
    }
    return hit;
  };
  const places: (Outline & { holes?: Point[][] })[] = [];
  if (churches.length) {
    for (const { feature: f } of buildings) {
      // Only outlines near parts or tile edges have ids in the slim tiles.
      if (f.id == null || f.properties.kind !== "building") continue;
      const shape = shapes.get(f.properties);
      const rings = shape ? [shape.ring] : f.loadGeometry();
      const ring = rings[0];
      const factor = shape?.factor ?? 8192 / f.extent;
      if (!ring) continue;
      const holes = rings.slice(1);
      if (churches.some((p) => inside(p, ring, factor) && !holes.some((h) => inside(p, h, factor))))
        places.push({ ring, factor, holes });
    }
  }
  return {
    numbers,
    buildings: local.buildings,
    hasSteeples: places.length > 0,
    typical: measured >= 12 ? total / measured : 0,
    addressed(ring, x, y, right, bottom) {
      for (let j = Math.floor(y / step); j <= Math.floor(bottom / step); j++) {
        for (let i = Math.floor(x / step); i <= Math.floor(right / step); i++) {
          const points = cells.get(j * 32 + i);
          if (points) for (const p of points) if (inside(p, ring)) return true;
        }
      }
      return false;
    },
    church(ring, part, holes) {
      if (!churches.length) return false;
      if (!part) return churches.some((p) => inside(p, ring) && !holes?.some((h) => inside(p, h)));
      if (!places.length) return false;
      let x = 0,
        y = 0;
      const count = ring.length - 1;
      for (let i = 0; i < count; i++) {
        const p = ring[i] as Point;
        x += p.x;
        y += p.y;
      }
      const mid = { x: x / count, y: y / count };
      return places.some(
        ({ ring, factor, holes }) =>
          inside(mid, ring, factor) && !holes?.some((h) => inside(mid, h, factor)),
      );
    },
  };
}

/** The renderer receives both the tile's raw bytes and the worker's feature index.
 * Resolve estimated heights lazily as MapLibre reads features for a tap, label
 * occlusion or a paint update. The original source and its heights stay intact. */
export function queryHeights(
  layer: { feature(i: number): SourceFeature } | undefined,
  heights: Uint8Array,
) {
  if (!layer) return;
  const read = layer.feature.bind(layer);
  layer.feature = (i) => {
    const feature = read(i);
    const height = heights[i];
    if (height) feature.properties.owmHeight = height / 10;
    return feature;
  };
}
