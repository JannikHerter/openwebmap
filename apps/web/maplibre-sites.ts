import type { Outline, Point } from "./maplibre-roofs.ts";

interface Tags {
  kind?: string;
  kind_detail?: string;
  height?: number;
  min_height?: number;
  is_tunnel?: boolean;
  is_bridge?: boolean;
  owmHeight?: number;
}

interface SourceFeature {
  type: number;
  properties: Tags;
  extent: number;
  id?: number;
  owmRings?: Point[][];
  owmBorderHeight?: number;
  owmChurch?: boolean;
  loadGeometry(): Point[][];
}

type BuildingBounds = Outline & {
  properties: Tags;
  x: number;
  y: number;
  halfX: number;
  halfY: number;
};
type Block = Outline & { height: number | undefined };
type Area = { rings: Point[][]; factor: number };
type Address = Point & { label?: Tags; onRoof?: boolean };

export const MAX_BORDER_HEIGHT = 18;

/** A source tile and all its overzoomed children share one set of POIs. */
export function sourceTileKey(x: number, y: number, z: number) {
  const shift = Math.max(0, z - 15);
  return `${x >> shift}/${y >> shift}`;
}

/** Use even/odd containment to respect holes and separate outer rings. */
export function within(areas: Area[] | undefined, point: Point) {
  return areas?.some(({ rings, factor }) => {
    let hit = false;
    for (const ring of rings) if (inside(point, ring, factor)) hit = !hit;
    return hit;
  });
}

// A cell and its eight neighbours in the 32-column address grid.
const ADJACENT = [-33, -32, -31, -1, 0, 1, 31, 32, 33];

export function sites(landuse?: { _values?: unknown[] }, roads?: { _values?: unknown[] }) {
  return {
    addresses: [] as Address[],
    churches: [] as (Point & { id?: number })[],
    tiers: undefined as BuildingBounds[] | undefined,
    attractions: undefined as Set<number> | undefined,
    sports: undefined as (Point & { sport: string })[] | undefined,
    pitches: undefined as Outline[] | undefined,
    platforms: undefined as Outline[] | undefined,
    works: undefined as Area[] | undefined,
    schools: undefined as Area[] | undefined,
    water: undefined as Area[] | undefined,
    harbour: !!(landuse?._values?.includes("pier") || roads?._values?.includes("pier")),
    station: landuse?._values?.includes("platform") ?? true,
    railBridges: undefined as Outline[] | undefined,
    supports: undefined as BuildingBounds[] | undefined,
    tracks: undefined as (Outline & { tunnel: boolean; bridge: boolean })[] | undefined,
    passages: undefined as (Outline & { height: number; base: number })[] | undefined,
    steps: undefined as Outline[] | undefined,
    bus: undefined as Point[] | undefined,
    stops: undefined as Point[] | undefined,
    shops: undefined as Point[] | undefined,
    houses: undefined as BuildingBounds[] | undefined,
    outside: undefined as Block[] | undefined,
    numbers: 0,
    buildings: 0,
    measured: 0,
    total: 0,
  };
}
export type Sites = ReturnType<typeof sites>;

/** Like site(), inserted by value in the worker. Use the already decoded
 * value table once per layer, before the worker walks the features. */
export function hasSites(
  layer: { name: string; _values?: unknown[]; _keys?: string[] },
  local: Sites,
) {
  const values = layer._values;
  if (layer.name === "roads")
    return (
      (local.station || layer._keys?.includes("is_bridge")) && (!values || values.includes("rail"))
    );
  if (layer.name === "landuse")
    return (
      !values ||
      values.includes("platform") ||
      values.includes("pitch") ||
      values.includes("industrial") ||
      values.includes("school")
    );
  if (layer.name === "water") return local.harbour;
  if (layer.name !== "pois") return layer.name === "buildings";
  return (
    !values ||
    ["christian", "pitch", "station", "halt", "bus_stop", "fast_food", "cafe", "bar", "kiosk"].some(
      (tag) => values.includes(tag),
    )
  );
}

/** The worker caches a thousand sliced tiles. Drop provisional outlines
 * before they enter the cache. An arcaded building must meet at least
 * one actual railway bridge. */
export function finishSites(s: Sites) {
  const bridges = s.railBridges;
  s.railBridges = undefined;
  if (s.supports && bridges) {
    s.supports = s.supports.filter(({ x, y, halfX, halfY }) => {
      for (const { ring, factor } of bridges) {
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1] as Point,
            b = ring[i] as Point;
          const ax = a.x * factor - x,
            bx = b.x * factor - x;
          if (Math.min(ax, bx) > halfX || Math.max(ax, bx) < -halfX) continue;
          const ay = a.y * factor - y,
            by = b.y * factor - y;
          if (Math.min(ay, by) > halfY || Math.max(ay, by) < -halfY) continue;
          if (Math.abs(ax * by - ay * bx) <= halfX * Math.abs(by - ay) + halfY * Math.abs(bx - ax))
            return true;
        }
      }
      return false;
    });
    if (!s.supports.length) s.supports = undefined;
  }
  if (!s.supports && !s.platforms) s.tracks = undefined;
  return s;
}

export interface Neighbours {
  city: number;
  rural: boolean;
  numbered: boolean;
  metres: number;
  typical: number;
  borderHeights: Record<number, number>;
  schools: Sites["schools"];
  hasSteeples: boolean;
  stacked(point: Point, base: number, height: number, floors?: boolean): boolean;
  churches: Point[];
  churchIds?: number[];
  attractions: Set<number> | undefined;
  terrace(
    ring: Point[],
    nx: number,
    ny: number,
    x: number,
    y: number,
    length: number,
    size: number,
  ): boolean;
  adjoining(
    ring: Point[],
    x: number,
    y: number,
    longest: number,
    width: number,
  ): number | undefined;
  addressed(ring: Point[], x: number, y: number, right: number, bottom: number): boolean;
  label(polygon: Point[][], height: number): void;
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
  geometry?: Point[][],
  water = false,
  minSpan = Infinity,
  reach = Infinity,
) {
  const { kind, kind_detail, height } = properties;
  // Keep the uncut centre and outline of possible floors and shafts.
  const tier =
    kind === "building_part" &&
    (height ?? 0) >= 16 &&
    geometry?.length === 1 &&
    geometry[0] &&
    geometry[0].length <= 128;
  // An arcade under elevated railway tracks can be a building or a part.
  // Keep the uncut candidates, including the ends just outside this tile.
  const arcade =
    sites.railBridges &&
    (kind === "building" || kind === "building_part") &&
    !properties.min_height &&
    (height ?? 8) >= 5 &&
    (height ?? 8) <= 11 &&
    geometry?.length === 1 &&
    geometry[0] &&
    geometry[0].length <= 48;
  const shops = kind === "building" ? sites.shops : undefined;
  if ((arcade || shops || tier) && geometry?.[0] && point) {
    let x0 = point.x,
      x1 = x0,
      y0 = point.y,
      y1 = y0;
    for (const p of geometry[0]) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    const factor = 8192 / extent;
    const support = arcade && Math.max(x1 - x0, y1 - y0) > minSpan;
    // A child's edge may cut off the centre of a 110 m square floor.
    const pad = support
      ? sites.station
        ? Infinity
        : 10 * minSpan
      : ((tier ? 5 : 1) * reach) / factor;
    if (
      (support || shops || tier) &&
      x1 >= -pad &&
      y1 >= -pad &&
      x0 <= extent + pad &&
      y0 <= extent + pad
    ) {
      const block = {
        ring: geometry[0],
        factor,
        properties,
        x: ((x0 + x1) * factor) / 2,
        y: ((y0 + y1) * factor) / 2,
        halfX: ((x1 - x0) * factor) / 2,
        halfY: ((y1 - y0) * factor) / 2,
      };
      if (tier) {
        sites.tiers ??= [];
        sites.tiers.push(block);
      }
      if (support) {
        sites.supports ??= [];
        sites.supports.push(block);
      }
      // Check the whole wall. Both corners may be outside the search box.
      if (
        shops?.some(
          (p) =>
            Math.abs(p.x - block.x) <= block.halfX + reach &&
            Math.abs(p.y - block.y) <= block.halfY + reach,
        )
      ) {
        sites.houses ??= [];
        sites.houses.push(block);
      }
    }
  }
  if (kind === "building") {
    sites.buildings++;
    // Tall landmarks and low garages make poor reference heights for houses.
    if (height !== undefined && height >= 7 && height <= 23) {
      sites.measured++;
      sites.total += height;
    }
    return;
  }
  if (
    kind === "pitch" &&
    geometry?.length === 1 &&
    geometry[0] &&
    geometry[0].length >= 5 &&
    geometry[0].length <= 129
  ) {
    sites.pitches ??= [];
    sites.pitches.push({ ring: geometry[0], factor: 8192 / extent });
    return;
  }
  if (
    (water || kind === "industrial" || kind === "school") &&
    geometry &&
    geometry[0] &&
    geometry[0].length >= 4
  ) {
    const key = water ? "water" : kind === "school" ? "schools" : "works";
    sites[key] ??= [];
    sites[key].push({ rings: geometry, factor: 8192 / extent });
    return;
  }
  if (sites.station && kind_detail === "steps" && geometry && !properties.is_tunnel) {
    sites.steps ??= [];
    for (const ring of geometry) sites.steps.push({ ring, factor: 8192 / extent });
    return;
  }
  if (kind === "rail" && geometry && kind_detail !== "disused" && kind_detail !== "abandoned") {
    sites.tracks ??= [];
    for (const ring of geometry) {
      const track = {
        ring,
        factor: 8192 / extent,
        tunnel: !!properties.is_tunnel,
        bridge: !!properties.is_bridge,
      };
      sites.tracks.push(track);
      if (track.bridge && !track.tunnel) {
        sites.railBridges ??= [];
        sites.railBridges.push(track);
      }
    }
    return;
  }
  if (
    kind === "building_part" &&
    sites.station &&
    (properties.min_height ?? 0) >= 3 &&
    height &&
    height <= (properties.min_height ?? 0) + 6 &&
    geometry?.length === 1 &&
    geometry[0] &&
    geometry[0].length <= 64
  ) {
    sites.passages ??= [];
    sites.passages.push({
      ring: geometry[0],
      factor: 8192 / extent,
      height,
      base: properties.min_height ?? 0,
    });
    return;
  }
  if (kind === "attraction" && id != null && kind_detail !== "christian") {
    sites.attractions ??= new Set();
    sites.attractions.add(id);
    return;
  }
  if (!point) return;
  if (kind === "platform" && geometry) {
    for (const ring of geometry) {
      if (ring.length < 4 || ring.length > 512) continue;
      sites.platforms ??= [];
      sites.platforms.push({ ring, factor: 8192 / extent });
    }
    return;
  }
  const scale = 8192 / extent;
  if (kind === "pitch" && kind_detail && geometry?.[0]?.length === 1) {
    sites.sports ??= [];
    sites.sports.push({ x: point.x * scale, y: point.y * scale, sport: kind_detail });
    return;
  }
  if (kind === "bus_stop") {
    sites.bus ??= [];
    sites.bus.push({ x: point.x * scale, y: point.y * scale });
    return;
  }
  if (kind === "station" || kind === "halt") {
    sites.stops ??= [];
    sites.stops.push({ x: point.x * scale, y: point.y * scale });
    return;
  }
  if (kind === "fast_food" || kind === "cafe" || kind === "bar" || kind === "kiosk") {
    // A counter in a 13 m building cannot be streets away from this tile.
    const pad = reach / scale;
    if (point.x < -pad || point.y < -pad || point.x > extent + pad || point.y > extent + pad)
      return;
    sites.shops ??= [];
    sites.shops.push({ x: point.x * scale, y: point.y * scale });
    return;
  }
  const address = kind === "address";
  if (address) sites.numbers++;
  else if (kind_detail !== "christian" || (kind !== "place_of_worship" && kind !== "attraction"))
    return;
  const x = point.x * scale,
    y = point.y * scale;
  // Any intact roof fits in this range. A church can span several children.
  if (address && (x < -24576 || x > 32768 || y < -24576 || y > 32768)) return;
  if (!address) sites.churches.push({ x, y, id });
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

function bounds(ring: Point[], factor = 1) {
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
  return { west: west * factor, north: north * factor, east: east * factor, south: south * factor };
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
  shared?: number[],
): Neighbours | undefined {
  const { z } = tile;
  if (z < 15) return;
  const local = parent ?? sites();
  if (!parent) {
    for (const { feature: f } of buildings) {
      const geometry =
        f.type === 1 || (f.properties.kind === "building_part" && (f.properties.height ?? 0) >= 16)
          ? f.loadGeometry()
          : undefined;
      site(local, f.properties, geometry?.[0]?.[0], f.extent, false, f.id, geometry);
    }
    // At native zoom a tile's MVT value table is already decoded. If it
    // contains no such tag, leave all of its POI features unread.
    if (pois && (!pois._values || pois._values.includes("christian")))
      for (let i = 0; i < pois.length; i++) {
        const f = pois.feature(i);
        if (f.properties.kind_detail === "christian")
          site(local, f.properties, f.loadGeometry()[0]?.[0], f.extent, false, f.id);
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
  if (!local.buildings && !churches.length && !numbers && !shared?.length && !local.tiers) return;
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
    // A cached child can be laid out again after a style change.
    if (p.label?.owmHeight !== undefined) {
      delete p.label.owmHeight;
      p.onRoof = false;
    }
    const key = cell(p.x, p.y);
    let list = cells.get(key);
    if (!list) {
      list = [];
      cells.set(key, list);
    }
    list.push(p);
  }
  // Share one local grid between terraces and projecting bays. Avoid
  // decoding outlines at all on tiles where neither requires a lookup.
  let blocks: Map<number, Block[]> | undefined;
  const nearbyBlocks = () => {
    if (blocks) return blocks;
    const index = new Map<number, Block[]>();
    const add = (b: Block) => {
      const p = b.ring[0] as Point;
      const key = cell(p.x * b.factor, p.y * b.factor);
      const list = index.get(key) ?? [];
      list.push(b);
      index.set(key, list);
    };
    for (const { feature: f } of buildings) {
      const { height, kind } = f.properties;
      if (kind !== "building" || (height != null && (height < 7 || height > 25))) continue;
      const whole = shapes.get(f.properties);
      const rings = whole?.rings ?? f.loadGeometry();
      const ring = rings[0];
      if (rings.length === 1 && ring?.length && ring.length <= 64)
        add({ ring, factor: whole?.factor ?? 8192 / f.extent, height });
    }
    if (local.outside) for (const b of local.outside) add(b);
    blocks = index;
    return index;
  };
  const places: (Outline & {
    holes: Point[][];
    west: number;
    north: number;
    east: number;
    south: number;
  })[] = [];
  let churchIds: number[] | undefined;
  if (churches.length || shared?.length) {
    for (const { feature: f } of buildings) {
      // Only outlines near parts or tile edges have ids in the slim tiles.
      if (f.id == null || f.properties.kind !== "building") continue;
      const known = shared?.includes(f.id);
      if (!known && !churches.length) continue;
      const shape = shapes.get(f.properties);
      const rings = shape?.rings ?? f.loadGeometry();
      const ring = rings[0];
      const factor = shape?.factor ?? 8192 / f.extent;
      if (!ring) continue;
      const holes = rings.slice(1);
      const point = churches.find(
        (p) => inside(p, ring, factor) && !holes.some((h) => inside(p, h, factor)),
      );
      if (!known && !point) continue;
      // Only share an identity if the point and the outline refer to the
      // same source object. Mere containment can include a larger complex.
      if (known || point?.id === f.id) {
        churchIds ??= [];
        churchIds.push(f.id);
      }
      places.push({ ring, factor, holes, ...bounds(ring, factor) });
    }
  }
  // An entrance can sit just outside the wall. Limit the search to a
  // doorstep and the rounding error in the original tile.
  function addressed(
    ring: Point[],
    x: number,
    y: number,
    right: number,
    bottom: number,
    height?: number,
    polygon?: Point[][],
  ) {
    if (!cells.size) return false;
    const door = step / 72;
    for (let j = Math.floor((y - door) / step); j <= Math.floor((bottom + door) / step); j++) {
      for (let i = Math.floor((x - door) / step); i <= Math.floor((right + door) / step); i++) {
        const points = cells.get(j * 32 + i);
        if (!points) continue;
        for (const p of points) {
          if (p.x < x - door || p.y < y - door || p.x > right + door || p.y > bottom + door)
            continue;
          if (height === undefined) {
            if (inside(p, ring, 1, door)) return true;
            continue;
          }
          if (!p.label) continue;
          // Prefer the block containing this point over a taller neighbour
          // within doorstep distance, regardless of the order of the features.
          const hit = inside(p, ring);
          if (!hit && (p.onRoof || !inside(p, ring, 1, door))) continue;
          if (polygon?.some((hole, k) => k && inside(p, hole))) continue;
          const previous = hit && !p.onRoof ? 0 : (p.label.owmHeight ?? 0);
          p.onRoof = hit;
          p.label.owmHeight = Math.max(previous, height);
        }
      }
    }
    return false;
  }
  return {
    metres,
    city: Math.max(0, Math.min(1, (density - 250) / 650)),
    rural: numbers >= 12 && numbers < 0.56 * local.buildings && density < 500,
    numbered: numbers >= 20 && numbers >= 0.25 * local.buildings,
    hasSteeples: places.length > 0,
    // A shaft through the centre, or a storey sitting on the top,
    // makes a round part a deck. A lantern can start at the same base.
    stacked(p, base, height, floors) {
      return (
        local.tiers?.some((b) => {
          if (Math.abs(b.x - p.x) > b.halfX || Math.abs(b.y - p.y) > b.halfY) return false;
          const { min_height: start = 0, height: end = 0 } = b.properties;
          const above = end > height && (start < base || Math.abs(start - height) < 0.25);
          const below = floors && start > 0 && end - start >= 10 && Math.abs(end - base) < 0.25;
          return !!(above || below) && inside(p, b.ring, b.factor);
        }) ?? false
      );
    },
    churches,
    churchIds,
    attractions: local.attractions,
    schools: local.schools,
    typical: measured >= 12 ? total / measured : 0,
    borderHeights: {},
    terrace(ring, nx, ny, x, y, length, size) {
      // Ignore returns and entrances. A long wall can be split by a
      // vertex where the building next door has a shallower plan.
      const sides: number[] = [];
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1] as Point,
          b = ring[i] as Point;
        if (Math.abs((b.x - a.x) * ny - (b.y - a.y) * nx) * metres >= 0.45 * length) sides.push(i);
      }
      if (!sides.length) return false;
      const grid = nearbyBlocks();
      const key = cell(x, y);
      // The first corner can be up to 28 m away. Even when the subject
      // straddles the cut, this fits inside the 48 m border in keepOutline.
      const radius = Math.min(step, 28 / metres);
      let budget = 96;
      let matched = false;
      for (const offset of ADJACENT) {
        const list = grid.get(key + offset);
        if (!list) continue;
        for (const b of list) {
          const corner = b.ring[0] as Point;
          if (
            b.ring.length < 5 ||
            b.ring.length > 13 ||
            Math.abs(corner.x * b.factor - x) > radius ||
            Math.abs(corner.y * b.factor - y) > radius
          )
            continue;
          // A clipped-out neighbour moves to the end of the list. Count
          // candidates even after a hit so both cuts respect the same cap.
          if (--budget < 0) return false;
          if (matched) continue;
          for (const i of sides) {
            if (partyWall(ring[i - 1] as Point, ring[i] as Point, b, metres, size, length)) {
              matched = true;
              break;
            }
          }
        }
      }
      return matched;
    },
    adjoining(ring, x, y, longest, width) {
      const grid = nearbyBlocks();
      const key = cell(x, y);
      for (const offset of ADJACENT) {
        const list = grid.get(key + offset);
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
    addressed,
    label(polygon, height) {
      // Only this child's own numbers are laid out here. Its clipped
      // polygon already includes a margin wider than the doorstep.
      const ring = polygon[0];
      if (!ring || !cells.size) return;
      const { west, north, east, south } = bounds(ring);
      addressed(ring, west, north, east, south, height, polygon);
    },
    church(ring, part, rings, factor = 1) {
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
  borderHeights?: Record<number, number>,
  churchIds?: number[],
) {
  if (!layer) return;
  const read = layer.feature.bind(layer);
  layer.feature = (i) => {
    const feature = read(i);
    const height = heights[i];
    if (height) feature.properties.owmHeight = height / 10;
    if (rings?.[i]) feature.owmRings = rings[i];
    if (borderHeights?.[i]) feature.owmBorderHeight = borderHeights[i];
    if (churchIds && feature.id != null && churchIds.includes(feature.id)) feature.owmChurch = true;
    return feature;
  };
}

export const inside = (p: Point, ring: Point[], factor = 1, door = 0) => {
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

/** Opposite windings along one wall distinguish two neighbours from the
 * same house. Allow a small step in the frontage and one survey grid unit
 * side to side. A garage or a long retaining wall is weak evidence. */
function partyWall(a: Point, b: Point, other: Block, metres: number, size: number, depth: number) {
  const { ring, factor } = other;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const norm = Math.sqrt(length) / metres;
  const tolerance = 0.28 * norm;
  for (let i = 1; i < ring.length; i++) {
    const p = ring[i - 1] as Point,
      q = ring[i] as Point;
    const x = p.x * factor - a.x,
      y = p.y * factor - a.y;
    if (Math.abs(x * dy - y * dx) > tolerance) continue;
    const u = q.x * factor - a.x,
      v = q.y * factor - a.y;
    if (Math.abs(u * dy - v * dx) > tolerance) continue;
    const lo = u * dx + v * dy,
      hi = x * dx + y * dy;
    // Two straight walls should agree at both ends. Only a subdivided
    // boundary needs a partial match along its longer run.
    if (
      other.ring.length === 5 &&
      (Math.abs(lo) > 0.3 * length || Math.abs(hi - length) > 0.3 * length)
    )
      continue;
    const common = Math.min(length, hi) - Math.max(0, lo);
    if (common < 0.45 * depth * norm || common < 0.65 * Math.min(length, hi - lo)) continue;
    let twiceArea = 0;
    for (let j = 1; j < ring.length; j++) {
      const c = ring[j - 1] as Point,
        d = ring[j] as Point;
      twiceArea += c.x * d.y - c.y * d.x;
    }
    const ratio = (twiceArea * (factor * metres) ** 2) / (2 * size);
    return ratio >= 0.5 && ratio <= 2;
  }
  return false;
}
