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
  owmRings?: Point[][];
  loadGeometry(): Point[][];
}

type Address = Point & { label?: Tags };

// A cell and its eight neighbours in the 32-column address grid.
const ADJACENT = [-33, -32, -31, -1, 0, 1, 31, 32, 33];

export function sites() {
  return {
    addresses: [] as Address[],
    churches: [] as Point[],
    attractions: undefined as Set<number> | undefined,
    numbers: 0,
    buildings: 0,
    measured: 0,
    total: 0,
  };
}
type Sites = ReturnType<typeof sites>;

export interface Neighbours {
  city: number;
  rural: boolean;
  numbered: boolean;
  metres: number;
  typical: number;
  hasSteeples: boolean;
  churches: Point[];
  attractions: Set<number> | undefined;
  adjoining(
    ring: Point[],
    x: number,
    y: number,
    longest: number,
    width: number,
  ): number | undefined;
  addressed(
    ring: Point[],
    x: number,
    y: number,
    right: number,
    bottom: number,
    height?: number,
  ): boolean;
  church(ring: Point[], part: boolean, rings: Point[][], factor?: number): boolean;
}

/** Inserted into the tile worker by value. Keep the same statistics across all
 * children of a z15 tile. Keep points only near this child, including a margin
 * for a front door or a steeple just across the edge. Never add them to the map. */
export function site(
  sites: Sites,
  properties: Tags,
  point: Point | undefined,
  extent: number,
  labels = false,
  id?: number,
) {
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
  if (kind === "attraction" && id != null && kind_detail !== "christian") {
    sites.attractions ??= new Set();
    sites.attractions.add(id);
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
  if (address && (x < -24576 || x > 32768 || y < -24576 || y > 32768)) return;
  if (!address) sites.churches.push({ x, y });
  else if (labels && x >= 0 && x <= 8192 && y >= 0 && y <= 8192)
    sites.addresses.push({ x, y, label: properties });
  else sites.addresses.push({ x, y });
}

/** Metres per internal tile unit at the latitude of the original z15 tile.
 * Every child should get exactly the same building height and material. */
export function unit(tile: { z: number; y: number }, row = 0.5) {
  const scale = 2 ** (tile.z - 15);
  const y = (Math.floor(tile.y / scale) + row) / 32768;
  return 40075016.7 / (8192 * 32768 * scale * Math.cosh(2 * Math.PI * (y - 0.5)));
}

/** Match a church to its outline first so the choir, nave and individual
 * sections of a steeple share one material. Only build an address index if
 * the map is drawing the extrusion bucket. */
export function neighbours(
  buildings: { feature: SourceFeature }[],
  pois: { length: number; feature(i: number): SourceFeature; _values?: unknown[] } | undefined,
  parent: Sites | undefined,
  shapes: WeakMap<Tags, Outline>,
  tile: Point & { z: number },
  extra?: Point[],
): Neighbours | undefined {
  const { z } = tile;
  if (z < 15) return;
  const local = parent ?? sites();
  if (!parent) {
    for (const { feature: f } of buildings) {
      site(local, f.properties, f.type === 1 ? f.loadGeometry()[0]?.[0] : undefined, f.extent);
    }
    // At native zoom a tile's MVT value table is already decoded. If it
    // contains no such tag, leave all of its POI features unread.
    if (pois && (!pois._values || pois._values.includes("christian")))
      for (let i = 0; i < pois.length; i++) {
        const f = pois.feature(i);
        if (f.properties.kind_detail === "christian")
          site(local, f.properties, f.loadGeometry()[0]?.[0], f.extent);
        else if (f.properties.kind === "attraction")
          site(local, f.properties, undefined, f.extent, false, f.id);
      }
  }
  const { addresses, numbers, measured, total } = local;
  // A handful of churches get their name from the separate POI overlay.
  // Its coordinates are in world space. Keep the cached parent untouched.
  let churches = local.churches;
  if (extra) {
    const n = 2 ** z;
    for (const p of extra) {
      const x = p.x * n - tile.x,
        y = p.y * n - tile.y;
      if (x < -2 || y < -2 || x > 3 || y > 3) continue;
      if (churches === local.churches) churches = churches.slice();
      churches.push({ x: x * 8192, y: y * 8192 });
    }
  }
  if (!local.buildings && !churches.length && !numbers) return;
  // Establish the neighbourhood once per bucket. Avoid guessing a barn
  // from a missing street number in a place without mapped addresses.
  const metres = unit(tile);
  const side = metres * 2 ** (z - 15) * 8192;
  const density = (Math.max(numbers, local.buildings * 0.5) * 1e6) / (side * side);

  // Roughly 50 m cells at European latitudes, independent of overzoom.
  const step = 512 * 2 ** (z - 15);
  const cell = (x: number, y: number) => Math.floor(y / step) * 32 + Math.floor(x / step);
  const cells = new Map<number, Address[]>();
  for (const p of addresses) {
    const key = cell(p.x, p.y);
    let list = cells.get(key);
    if (!list) {
      list = [];
      cells.set(key, list);
    }
    list.push(p);
  }
  const inside = (p: Point, ring: Point[], factor = 1, door = 0) => {
    const x = p.x / factor,
      y = p.y / factor;
    let hit = false;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1] as Point,
        b = ring[i] as Point;
      if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)) hit = !hit;
      if (
        door &&
        x >= Math.min(a.x, b.x) - door &&
        x <= Math.max(a.x, b.x) + door &&
        y >= Math.min(a.y, b.y) - door &&
        y <= Math.max(a.y, b.y) + door
      ) {
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const t = Math.max(
          0,
          Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)),
        );
        if ((a.x + t * dx - x) ** 2 + (a.y + t * dy - y) ** 2 <= door * door) return true;
      }
    }
    return hit;
  };
  type Block = Outline & { height: number | undefined };
  let blocks: Map<number, Block[]> | undefined;
  const places: (Outline & {
    holes: Point[][];
    west: number;
    north: number;
    east: number;
    south: number;
  })[] = [];
  if (churches.length) {
    for (const { feature: f } of buildings) {
      // Only outlines near parts or tile edges have ids in the slim tiles.
      if (f.id == null || f.properties.kind !== "building") continue;
      const shape = shapes.get(f.properties);
      const rings = shape?.rings ?? f.loadGeometry();
      const ring = rings[0];
      const factor = shape?.factor ?? 8192 / f.extent;
      if (!ring) continue;
      const holes = rings.slice(1);
      if (
        !churches.some((p) => inside(p, ring, factor) && !holes.some((h) => inside(p, h, factor)))
      )
        continue;
      let west = Infinity,
        north = Infinity,
        east = -Infinity,
        south = -Infinity;
      for (const p of ring) {
        west = Math.min(west, p.x);
        north = Math.min(north, p.y);
        east = Math.max(east, p.x);
        south = Math.max(south, p.y);
      }
      places.push({
        ring,
        factor,
        holes,
        west: west * factor,
        north: north * factor,
        east: east * factor,
        south: south * factor,
      });
    }
  }
  return {
    metres,
    city: Math.max(0, Math.min(1, (density - 250) / 650)),
    rural: numbers >= 12 && numbers < 0.56 * local.buildings && density < 500,
    numbered: numbers >= 20 && numbers >= 0.25 * local.buildings,
    hasSteeples: places.length > 0,
    churches,
    attractions: local.attractions,
    typical: measured >= 12 ? total / measured : 0,
    adjoining(ring, x, y, longest, width) {
      // Only a narrow projection in a tall neighbourhood needs this
      // search. Build the neighbourhood index only on first use.
      if (!blocks) {
        blocks = new Map();
        for (const { feature: f } of buildings) {
          const { height, kind } = f.properties;
          if (kind !== "building" || (height != null && (height < 7 || height > 25))) continue;
          const whole = shapes.get(f.properties);
          const rings = whole?.rings ?? f.loadGeometry();
          const outer = rings[0],
            p = outer?.[0];
          if (rings.length !== 1 || !outer || !p || outer.length > 64) continue;
          const factor = whole?.factor ?? 8192 / f.extent;
          const key = cell(p.x * factor, p.y * factor);
          const list = blocks.get(key) ?? [];
          list.push({ ring: outer, factor, height });
          blocks.set(key, list);
        }
      }
      const key = cell(x, y);
      for (const offset of ADJACENT) {
        const list = blocks.get(key + offset);
        if (!list) continue;
        for (const b of list) {
          const corner = b.ring[0] as Point;
          if (
            (!b.height && width >= 1.85) ||
            Math.abs(corner.x * b.factor - x) > 0.58 * step ||
            Math.abs(corner.y * b.factor - y) > 0.58 * step
          )
            continue;
          // Look for a shared long side, allowing for survey rounding.
          // A shed abutting the house at one end should stay low.
          const tolerance = 0.22 / (metres * b.factor);
          for (let k = 1; k < ring.length; k++) {
            const p = ring[k - 1] as Point,
              q = ring[k] as Point;
            if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 < 0.5 * longest) continue;
            if (inside(p, b.ring, b.factor, tolerance) && inside(q, b.ring, b.factor, tolerance)) {
              if (b.height) return b.height;
              // With no measured height require an address inside the
              // other outline. Never raise one shed to match another.
              for (const index of ADJACENT)
                if (cells.get(key + index)?.some((q) => inside(q, b.ring, b.factor)))
                  return this.typical;
              break;
            }
          }
        }
      }
    },
    addressed(ring, x, y, right, bottom, height) {
      let hit = false;
      // Some addresses mark the entrance. Allow for the width of a doorstep
      // and the rounding of points in the source tile.
      if (!cells.size) return false;
      const door = step / 72;
      for (let j = Math.floor((y - door) / step); j <= Math.floor((bottom + door) / step); j++) {
        for (let i = Math.floor((x - door) / step); i <= Math.floor((right + door) / step); i++) {
          const points = cells.get(j * 32 + i);
          if (points)
            for (const p of points) {
              if (p.x < x - door || p.y < y - door || p.x > right + door || p.y > bottom + door)
                continue;
              if (!inside(p, ring, 1, door)) continue;
              if (!height) return true;
              hit = true;
              // Symbol layout follows extrusion layout. Only the worker's
              // sliced address features need the height, including multiple
              // entrances to a single apartment building.
              if (p.label) p.label.owmHeight = height;
            }
        }
      }
      return hit;
    },
    church(ring, part, rings, factor = 1) {
      if (!churches.length) return false;
      if (!part)
        return churches.some(
          (p) => inside(p, ring) && !rings.some((h, i) => i > 0 && inside(p, h, factor)),
        );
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
        ({ ring, factor, holes, west, north, east, south }) =>
          mid.x >= west &&
          mid.x <= east &&
          mid.y >= north &&
          mid.y <= south &&
          inside(mid, ring, factor) &&
          !holes.some((h) => inside(mid, h, factor)),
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
  rings?: Record<number, Point[][]>,
) {
  if (!layer) return;
  const read = layer.feature.bind(layer);
  layer.feature = (i) => {
    const feature = read(i);
    const height = heights[i];
    if (height) feature.properties.owmHeight = height / 10;
    if (rings?.[i]) feature.owmRings = rings[i];
    return feature;
  };
}
