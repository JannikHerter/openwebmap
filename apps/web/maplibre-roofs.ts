import { belfry, chapelFront, towerFront } from "./maplibre-belfry.ts";
import { crossing, gable, setback } from "./maplibre-gables.ts";
import {
  inside,
  MAX_BORDER_HEIGHT,
  type Neighbours,
  type Sites,
  unit,
  within,
} from "./maplibre-sites.ts";

/** MapLibre's worker uses integer tile coordinates, 8192 units to a tile. */
export interface Point {
  x: number;
  y: number;
}

interface Building {
  kind?: string;
  kind_detail?: string;
  height?: number;
  min_height?: number;
  owmHeight?: number;
}

export interface Feature {
  properties: Building;
  index?: number;
  id?: number;
}

/** One byte per feature for queries. Change the bucket copy only, since
 * MapLibre can reuse the same source feature for the satellite view. */
export function estimate(feature: Feature, estimates: Uint8Array | undefined, metres: number) {
  if (!estimates || feature.index === undefined || feature.properties.height !== undefined) return;
  const dm = Math.min(255, Math.round(metres * 10));
  estimates[feature.index] = dm;
  feature.properties = { ...feature.properties, owmHeight: dm / 10 };
}

export interface Outline {
  ring: Point[];
  factor: number;
  rings?: Point[][];
}

/** Give a complex block one direction for its roof covering. Measure
 * the original, including sides outside this child tile. */
export function covering(tile: Point & { z: number }, rings: Point[][], factor: number) {
  const ring = rings[0];
  if (!ring || ring.length < 5 || ring.length > 128 || rings.length > 32) return false;
  const scale = 2 ** (tile.z - 15);
  const u = (tile.x % scale) * 8192,
    v = (tile.y % scale) * 8192;
  let length = 0,
    x = 0,
    y = 0,
    px = 0,
    py = 0;
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1] as Point,
      b = ring[i] as Point;
    minX = Math.min(minX, a.x);
    maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y);
    maxY = Math.max(maxY, a.y);
    const dx = b.x - a.x,
      dy = b.y - a.y,
      d = dx * dx + dy * dy;
    if (d > length) {
      length = d;
      x = dx;
      y = dy;
      px = (a.x + b.x) * 0.5;
      py = (a.y + b.y) * 0.5;
    }
  }
  const left = (minX * factor + u) / scale,
    right = (maxX * factor + u) / scale;
  const top = (minY * factor + v) / scale,
    bottom = (maxY * factor + v) / scale;
  if (!length || left < 0 || top < 0 || right >= 8192 || bottom >= 8192) return false;
  // The top two bits of z15 coordinates select one of sixteen z17 photos.
  // Only sample at a zoom where all corners still use the same texture.
  const span = (left ^ right) | (top ^ bottom);
  const maxZoom = span & 4096 ? 0 : span & 2048 ? 1 : 2;
  // Move a couple of metres in from the longest wall. A centroid can
  // land in a courtyard. Leave the default colour if the inset does too.
  const inset = Math.min((0.18 * factor) / scale, 24 / Math.sqrt(length));
  const anchor = {
    x: Math.round((px * factor + u) / scale - y * inset),
    y: Math.round((py * factor + v) / scale + x * inset),
  };
  const p = { x: (anchor.x * scale - u) / factor, y: (anchor.y * scale - v) / factor };
  if (!inside(p, ring) || rings.some((hole, i) => i && inside(p, hole))) return false;
  return {
    ...anchor,
    code: 16384 + 2048 * maxZoom + (Math.round((Math.atan2(y, x) * 2048) / Math.PI) & 2047),
  };
}

/** A clipped buffer can contain a roof that just touches the tile. The
 * standard extrusion includes that copy even if only one corner touches.
 * It mustn't add a second, default-height wall above the actual roof. */
export function bufferOnly(ring: Point[], margin = 0) {
  const first = ring[0],
    end = 8192 + margin;
  return (
    !first ||
    (first.x <= -margin && ring.every((p) => p.x <= -margin)) ||
    (first.y <= -margin && ring.every((p) => p.y <= -margin)) ||
    (first.x >= end && ring.every((p) => p.x >= end)) ||
    (first.y >= end && ring.every((p) => p.y >= end))
  );
}

/** The part of MapLibre's FillExtrusionBucket we write to, just like processPolygon. */
export interface Bucket {
  layerIds: string[];
  layoutVertexArray: {
    emplaceBack(x: number, y: number, nx: number, ny: number, nz: number, edge: number): void;
  };
  indexArray: { emplaceBack(a: number, b: number, c: number): void };
  segments: {
    prepareSegment(
      n: number,
      layout: unknown,
      index: unknown,
    ): {
      vertexLength: number;
      primitiveLength: number;
    };
  };
}

/**
 * When zooming past the last tile level MapLibre clips the shapes again. A clipped
 * rectangle can have its ridge turned 90° or lose it altogether. Keep the whole ring
 * for the roof only, as long as the feature lives. Return the usual cut to every layer.
 */
export function keepOutline(
  original: Point[][],
  cut: Point[][],
  properties: Building,
  extent: number,
  outlines: WeakMap<Building, Outline>,
  sites: Sites | undefined,
  reach: number,
) {
  const ring = original[0];
  // A terrace can cross the cut while the neighbour touching its long
  // wall lies entirely outside it. Retain the same nearby candidates on
  // both sides, without adding them to the tile's drawn or queried features.
  if (
    !cut.length &&
    sites &&
    properties.kind === "building" &&
    original.length === 1 &&
    ring?.[0] &&
    ring.length >= 5 &&
    ring.length <= 13 &&
    (properties.height ?? 8) >= 7 &&
    (properties.height ?? 8) <= 25
  ) {
    const factor = 8192 / extent;
    const pad = (3 * reach) / factor;
    const { x, y } = ring[0];
    if (x >= -pad && y >= -pad && x <= extent + pad && y <= extent + pad) {
      sites.outside ??= [];
      sites.outside.push({ ring, factor, height: properties.height });
    }
  }
  if (
    cut.length &&
    (properties.kind === "building" ||
      properties.kind === "building_part" ||
      properties.kind === "pitch" ||
      properties.kind === "pier" ||
      properties.kind === "platform") &&
    ring &&
    ring.length >= 4 &&
    ring.length <= 512 &&
    (properties.kind === "platform" ||
      original.length > 1 ||
      ring.some((p) => p.x <= 0 || p.y <= 0 || p.x >= extent || p.y >= extent))
  ) {
    // The clipped ring still shares most of its points with the original. Only
    // convert to MapLibre's internal extent if the 3D layer actually needs them.
    outlines.set(properties, { ring, rings: original, factor: 8192 / extent });
  }
  return cut;
}

/**
 * A pitched roof inside the building's height. Return false for the ordinary extrusion,
 * or a positive number to keep its geometry and apply a material or height.
 */
export function roof(
  bucket: Bucket,
  center: Point & { sampleCount: number },
  tile: Point & { z: number },
  feature: Feature,
  polygon: Point[][],
  whole: Outline | undefined,
  nearby: Neighbours | undefined,
  estimates?: Uint8Array,
): boolean | number {
  if (tile.z < 15 || bucket.layerIds[0] !== "owm-buildings-3d") return false;
  const { kind, height, min_height: base = 0 } = feature.properties;
  const part = kind === "building_part";
  const possibleCap =
    part &&
    base >= 9 &&
    height !== undefined &&
    height >= base + 8 &&
    (whole?.ring.length ?? polygon[0]?.length ?? 0) >= 15;
  if (part ? !possibleCap && !nearby?.hasSteeples : kind !== "building" || base > 0) return false;
  const tagged = height !== undefined;
  if (
    tagged &&
    (height > 24 || height < 2.2) &&
    !possibleCap &&
    !nearby?.churches.length &&
    !nearby?.churchIds
  )
    return false;
  const ring = whole
    ? whole.ring.map((p) => ({
        x: Math.round(p.x * whole.factor),
        y: Math.round(p.y * whole.factor),
      }))
    : polygon[0];
  if (!ring || ring.length < 4) return false;
  // Test the courtyard and its surrounding walls against the same source
  // outline, even when the chapel sits in another child tile.
  const rings = whole?.rings ?? polygon;
  // A tower may also be mapped as a separate building inside the church.
  // Using only the point of worship would put a second, glass office tower
  // over the spire. Test the surrounding walls just as for a building part.
  const nested = !part && (height ?? 0) >= 32 && ring.length <= 33 && nearby?.hasSteeples;
  const church =
    (!part && feature.id != null && nearby?.churchIds?.includes(feature.id)) ||
    nearby?.church(ring, part, rings, whole?.factor) ||
    (nested && nearby?.church(ring, true, rings, whole?.factor));
  let flat: false | number = church ? 16 : false;
  if (polygon.length !== 1 || rings.length !== 1 || ring.length < 5 || ring.length > 64)
    return flat;
  // A detached belfry can be a landmark in its own right. Require the
  // same source id, a tower-shaped footprint and a nearby church.
  const landmark =
    !part &&
    height !== undefined &&
    height >= 32 &&
    feature.id != null &&
    nearby?.attractions?.has(feature.id);
  if ((part || (height ?? 8) > 24) && !church && !landmark && !possibleCap) return flat;
  if (height !== undefined && height < base + 2.2) return flat;

  // Measure at the centre latitude of the original z15 tile. All pieces of the same
  // house must agree on dimensions, ridge and colour, even when zoomed further in.
  const scale = 2 ** (tile.z - 15);
  const x = (tile.x % scale) * 8192,
    y = (tile.y % scale) * 8192;
  const count = ring.length - 1;
  let sx = 0,
    sy = 0,
    twiceArea = 0,
    longest = 0,
    axisX = 0,
    axisY = 0;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point;
    sx += a.x;
    sy += a.y;
    minX = Math.min(minX, a.x);
    minY = Math.min(minY, a.y);
    maxX = Math.max(maxX, a.x);
    maxY = Math.max(maxY, a.y);
    twiceArea += a.x * b.y - b.x * a.y;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    if (!length) return flat;
    if (length > longest) {
      longest = length;
      axisX = -dy;
      axisY = dx;
    }
  }
  // The original outline must be intact. The packed positions must
  // also fit MapLibre's coordinate range at very high zooms.
  if (scale > 1 && !whole && (minX < 0 || minY < 0 || maxX > 8192 || maxY > 8192)) return flat;
  // The basemap keeps 64 extra units per 4096 on each side (slim.rs).
  // A building straddling a source edge is intact in BOTH tiles only
  // if the whole footprint fits in their overlap. The neighbourhood
  // statistics differ across that edge, so use the shape alone there.
  const west = minX + x,
    north = minY + y,
    east = maxX + x,
    south = maxY + y;
  const extent = 8192 * scale,
    pad = 128 * scale;
  const shared = west < 0 || north < 0 || east > extent || south > extent;
  // Only one half may have the entrance or enough of the footprint.
  // Suggest a height for a large addressed block on a tall street. Leave
  // both halves at the default until the map can set it once for the id.
  if (
    shared &&
    !part &&
    !church &&
    !tagged &&
    feature.id != null &&
    feature.index !== undefined &&
    nearby &&
    nearby.typical >= 9 &&
    twiceArea * nearby.metres ** 2 >= 220
  ) {
    const top = Math.min(MAX_BORDER_HEIGHT, Math.round(nearby.typical + 2));
    if (nearby.addressed(ring, minX, minY, maxX, maxY)) nearby.borderHeights[feature.index] = top;
  }
  if (
    shared &&
    (part ||
      church ||
      (west < 0 && (west <= -pad || east >= pad)) ||
      (north < 0 && (north <= -pad || south >= pad)) ||
      (east > extent && (east >= extent + pad || west <= extent - pad)) ||
      (south > extent && (south >= extent + pad || north <= extent - pad)))
  )
    return flat;
  const area = shared ? undefined : nearby;
  const metres = area?.metres ?? unit(tile, north < 0 ? 0 : south > extent ? 1 : 0.5);
  // Every copy touching this tile must fit the signed 16-bit layout buffer.
  // A test on its span gives the same answer on both sides of a seam.
  if (maxX - minX >= 24576 || maxY - minY >= 24576) return flat;

  // Use the longest wall as the axis, so a rotated garage still has its true width.
  const norm = 1 / Math.sqrt(longest);
  // Keep the projections integral through the split. Rounding a normalised
  // axis first can put a corner on opposite sides of the ridge in two tiles.
  const cx = Math.round(sx / count),
    cy = Math.round(sy / count);
  let minV = Infinity,
    maxV = -Infinity,
    minU = Infinity,
    maxU = -Infinity;
  let start = 0,
    short = Infinity,
    square = true,
    centred = true;
  const point = (i: number) => ring[(start + i) % count] as Point;
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const u = a.x * axisY - a.y * axisX,
      v = a.x * axisX + a.y * axisY;
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    const length = Math.sqrt(dx * dx + dy * dy);
    if (
      Math.min(Math.abs(dx * axisX + dy * axisY), Math.abs(dx * axisY - dy * axisX)) * norm >
      0.24 * length
    )
      square = false;
    if (dx * (cy - a.y) - dy * (cx - a.x) <= 0) centred = false;
    if (length < short) {
      start = i;
      short = length;
    }
  }
  let width = (maxV - minV) * norm * metres,
    length = (maxU - minU) * norm * metres;
  // Buttresses can break both long walls into short sections. In that
  // case the longest intact wall is the gable end.
  if (church && count > 4 && width > length * 1.15) {
    [axisX, axisY] = [axisY, -axisX];
    [minU, maxU, minV, maxV] = [-maxV, -minV, minU, maxU];
    [width, length] = [length, width];
  }
  const size = twiceArea * 0.5 * metres * metres;
  if (size < 1.5 || !(width > 0 && length > 0)) return flat;
  const span = (height ?? 8) - base;
  // Some openwork spires are mapped as crossing ribs, each a narrow
  // rectangle raised high above the ground. Taper those ribs too.
  const rib = part && base > 20 && width < 1.5 && length > 6 && span > 3 * length;
  const diameter = Math.max(width, length);
  const ratio = Math.min(width, length) / diameter;
  if (landmark && !church)
    return ratio > 0.65 &&
      diameter < 25 &&
      span > 2 * diameter &&
      area?.churches.some((p) => ((p.x - cx) ** 2 + (p.y - cy) ** 2) * metres * metres < 125 ** 2)
      ? 2048 + 16
      : flat;
  const fullness = size / (width * length);
  // A low circular upper part can be a dome in its own right. Require
  // a complete, near-circular perimeter and keep the mapped apex.
  const cap =
    possibleCap &&
    centred &&
    ratio >= 0.94 &&
    fullness >= 0.75 &&
    fullness <= 0.82 &&
    diameter >= 15 &&
    diameter <= 80 &&
    span >= diameter * 0.25 &&
    span < diameter * 0.9 &&
    !area?.stacked({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, base, height);
  if (part && !church && !cap) return false;
  // A squat square tower is a poor candidate for a spire. Give more
  // weight to tall sections that start well above a mapped lower tower.
  const spire =
    church &&
    centred &&
    diameter < 24 &&
    (rib || ratio > 0.55) &&
    span >= 9 &&
    (base > 0
      ? span >= 1.8 * diameter
      : span >= Math.max(20, (count >= 6 && fullness < 0.9 ? 3.2 : 6.5) * diameter));
  // A large round or octagonal drum has a very different silhouette.
  // Keep the entire crown, including its lantern, inside the mapped height.
  const dome =
    cap ||
    (church &&
      !spire &&
      centred &&
      count >= 8 &&
      diameter >= 22 &&
      ratio > 0.84 &&
      fullness >= 0.73 &&
      fullness <= 0.87 &&
      span >= diameter * 1.15 &&
      tagged);
  if (church && !dome && !spire && ratio > 0.75 && diameter > 8 && span > 22) return flat;
  const city = area?.city ?? 0;
  // Prefer nearby observations. Bound both estimates, even in a tile
  // dominated by a high-rise estate.
  const town = area?.typical ? Math.min(17, area.typical + 2) : 13;
  // Even garages can have their own number. A very small footprint
  // is weak evidence for several floors, including on a tall street.
  const house =
    height ??
    Math.min(
      Math.min(11, 6 + width * 0.34) + city * (town - 9.5),
      4 + Math.max(0, size - 25) * 0.34,
    );
  const address =
    !church &&
    (!tagged || span <= 6 || (count === 4 && length <= 1.36 * width)) &&
    area?.addressed(ring, minX, minY, maxX, maxY);
  const bay =
    !tagged &&
    !church &&
    !address &&
    area &&
    area.typical > 10 &&
    width < 2.45 &&
    length < 10 &&
    size < 19 &&
    area.adjoining(ring, cx, cy, longest, width);
  const school =
    !church &&
    area?.schools &&
    size >= 300 &&
    width >= 8 &&
    length >= 16 &&
    within(area.schools, { x: cx, y: cy });
  const shed =
    !church &&
    !school &&
    !bay &&
    !address &&
    (height === undefined || span <= 6) &&
    (size < 29 ||
      (width < 4.2 && size < 48) ||
      (area?.numbered && length < 7.9 && width < 7.9 && size < 53) ||
      (area?.rural &&
        (size < 85 ||
          (length > 16 &&
            width >= 8 &&
            size > 125 &&
            size < 2400 &&
            count <= 12 &&
            fullness >= 0.73))));
  const large = shed && size > 100;
  const low = shed && size < 60;
  let decimetres = 0;
  if (height === undefined) {
    // Let a projecting bay rise most of the way up the adjoining wall.
    if (bay) decimetres = Math.round(10 * 0.84 * bay);
    else if (shed)
      decimetres = Math.round(
        10 *
          (low
            ? Math.min(4.4, 2.45 + 0.29 * width - city * 0.45)
            : Math.min(9, 2.6 + 0.42 * width - city)),
      );
    else if (church) decimetres = Math.round(10 * Math.min(16, 6 + width * 0.57));
    else if (school) decimetres = size > 1500 ? 115 : 85;
    else if (address) decimetres = Math.round(10 * house);
    // Large unnumbered wings in a high-rise block are often lower than
    // the street front. Do not apply a city average to isolated sheds.
    else if (area && city >= 0.6 && area.typical >= 13 && size >= 120 && size < 1200 && width >= 8)
      decimetres = Math.min(150, Math.round(8.5 * area.typical));
    // An unnumbered wing may still be habitable. Keep its windows,
    // but give a small back building a single floor and loft.
    else if (area?.numbered && size < 112) decimetres = Math.round(10 * (3 + 0.045 * size));
  }
  // The low three bits select a face. The next two carry its material.
  // Bit five selects a shallow roof over a small storage building.
  let flags = 8 * (spire ? 3 : church ? 2 : shed ? 1 : 0) + (low ? 32 : 0);
  // In a dense block these may be garages, workshops, or the back of
  // another house. Use neutral masonry, reserving timber for rural sheds.
  if (shed && city > 0.5) flags |= 128;
  if (school) flags |= 4224;
  flat = flags || false;
  const limit = church ? 85 : large ? 65 : 43;
  const compact =
    (church || ring.length <= 33) &&
    width <= (church ? 32 : large ? 29 : 18) &&
    length <= limit &&
    fullness >= (church && length > 1.7 * width ? 0.46 : 0.54) &&
    (width >= 3.6 || shed);
  // The ridge of a terrace typically runs *between* its party walls.
  // Rotate the cut for a stepped plan as well as a plain rectangle.
  const row =
    compact &&
    square &&
    !church &&
    !shed &&
    count <= 12 &&
    fullness >= 0.76 &&
    width < 14 &&
    length <= 24 &&
    length > 1.08 * width &&
    area?.terrace(
      ring,
      axisX * norm,
      axisY * norm,
      (minX + maxX) / 2,
      (minY + maxY) / 2,
      length,
      size,
    );
  if (row) {
    if (count === 4) start = (start + 1) % 4;
    else {
      [axisX, axisY] = [axisY, -axisX];
      minV = minU;
      maxV = maxU;
    }
  }
  // Infer a tower only on a distinctive plan without a measured height.
  // A building id can indicate separately mapped parts.
  const front =
    compact && church && !tagged && !part && !dome && count > 4
      ? width >= 4 && width <= 12 && length <= 26
        ? chapelFront(ring, width / metres, length / metres)
        : feature.id == null
          ? towerFront(ring, width / metres, length / metres, metres)
          : undefined
      : undefined;
  // A transept can be much wider than the nave. A long, continuous
  // wall on a tall, single-volume church still gives a clear ridge axis.
  const nave =
    church &&
    !part &&
    feature.id == null &&
    tagged &&
    count >= 8 &&
    width > 32 &&
    width <= 56 &&
    length <= 105 &&
    length > width * 1.3 &&
    span >= width * 0.45 &&
    fullness >= 0.54 &&
    metres / norm > length * 0.4;
  const cross =
    church &&
    !front &&
    !part &&
    !spire &&
    !dome &&
    feature.id == null &&
    count >= 8 &&
    width >= 13 &&
    length >= 24 &&
    (compact || nave)
      ? crossing(ring, axisX, axisY, minV, maxV)
      : undefined;
  const panels =
    cross ??
    ((compact || nave) &&
    count > 4 &&
    (tile.z > 15 || count <= 12 || church) &&
    (square || (church && length > 1.15 * width)) &&
    !spire &&
    !dome
      ? gable(front?.nave ?? ring, axisX, axisY, minV, maxV)
      : undefined);
  const entrance = panels && front;
  if (entrance) {
    flags |= 256 | (entrance.corners ? 128 : 0);
    decimetres = Math.min(255, Math.round(decimetres / (entrance.corners ? 0.63 : 0.69)));
  }
  if (decimetres) estimate(feature, estimates, decimetres / 10);
  if (bay || (!spire && !shed && !church && (length < 6.4 || span < 5.5))) return flat;
  const simple = compact && centred && (count === 4 || (length <= 24 && width <= 20));
  const hip =
    !panels &&
    !simple &&
    !dome &&
    !church &&
    !shed &&
    tile.z >= 17 &&
    count > 4 &&
    count <= (school ? 32 : 24) &&
    size > 100 &&
    size < (school ? 6000 : 1100) &&
    span >= 8 &&
    (school || (width < 44 && length < 60))
      ? setback(ring, Math.min(2.4, (size / (2 * (width + length))) * 0.63) / metres)
      : undefined;
  if (!panels && !simple && !hip && !spire && !dome) return flat;
  // Only infer a flat roof from imagery when every copy can sample
  // the same z17 photo. A roof shared by two photos must keep its shape
  // even when one of the tiles has no imagery or is still loading.
  if (!flags && !dome && tile.z >= 17 && !shared && width >= 6) {
    const side = 2048 * scale;
    if (
      minX + (x % side) >= 0 &&
      maxX + (x % side) < side &&
      minY + (y % side) >= 0 &&
      maxY + (y % side) < side
    )
      flags |= 16384;
  }
  axisX *= norm;
  axisY *= norm;
  // The short profile has no stone lantern, even on a church.
  if (cap) flags = 1024;
  else if (dome) flags |= 1024;
  if (hip) flags |= 64;

  center.x = sx;
  center.y = sy;
  center.sampleCount = count;
  const seed = (((sx + count * x) * 17 + (sy + count * y) * 31) / scale) & 1023;
  const { layoutVertexArray: vertices, indexArray: triangles } = bucket;
  const crown = cap
    ? ([
        [1, 0],
        [0.94, 11],
        [0.76, 21],
        [0.48, 28],
        [0.24, 31],
        [0, 31],
      ] as const)
    : dome
      ? ([
          [1, 0],
          [0.96, 6],
          [0.82, 12],
          [0.59, 18],
          [0.29, 23],
          [0.12, 25],
          [0.12, 29],
          [0, 31],
        ] as const)
      : undefined;
  const segment = bucket.segments.prepareSegment(
    crown
      ? (4 + 2 * crown.length) * count
      : panels
        ? 10 * count + (cross ? 56 : 24)
        : hip
          ? 9 * count
          : 7 * count + 2,
    vertices,
    triangles,
  );
  const triangle = (a: number, b: number, c: number) => {
    triangles.emplaceBack(a, b, c);
    segment.primitiveLength++;
  };
  const emit = (p: Point, nx: number, ny: number, face: number, code = seed) => {
    vertices.emplaceBack(p.x, p.y, nx, ny, -flags - face, code);
    segment.vertexLength++;
  };

  const gabled =
    count === 4 && !spire && square && (row || length > 1.36 * width || church || address || shed);
  const ridge = (i: number) => {
    if (count !== 4 || spire || !square) return { x: cx, y: cy };
    const inset = gabled ? 0 : 0.36 * short * norm;
    const a = (point(i).x + point(i + 1).x) / 2,
      b = (point(i).y + point(i + 1).y) / 2;
    return {
      x: Math.round(a + inset * (sx / 2 - 2 * a)),
      y: Math.round(b + inset * (sy / 2 - 2 * b)),
    };
  };
  const left = ridge(0),
    right = ridge(2);
  for (let i = 0; i < count; i++) {
    const a = point(i),
      b = point(i + 1);
    const dx = b.x - a.x,
      dy = b.y - a.y,
      len = Math.sqrt(dx * dx + dy * dy);
    const nx = Math.floor((-dy * 8192) / len) * 2,
      ny = (dx * 16384) / len;
    const v = segment.vertexLength;
    // Keep an integral number of bays on the wall. Narrow returns get none.
    const bays =
      entrance?.index === (start + i) % count
        ? 1
        : len * metres < 1.9
          ? 0
          : Math.round((len * metres) / (church ? 5.4 : shed ? 5 : 3.1));
    // The top five bits count bays on a wall or height steps on a roof.
    // On the short sides of a shed the high bit selects a wide gate.
    const gate =
      shed && len * metres > 2.6 && Math.abs(dx * axisX + dy * axisY) > len * 0.92 ? 16384 : 0;
    const begin = seed + (entrance?.index === (start + i) % count ? 16384 : gate);
    const end = begin + (Math.min(15, bays) << 10);
    emit(b, nx, ny, 1, begin);
    emit(b, nx + 1, ny, 1, begin);
    emit(a, nx, ny, 1, end);
    emit(a, nx + 1, ny, 1, end);
    triangle(v, v + 2, v + 1);
    triangle(v + 1, v + 2, v + 3);
    if (panels) continue;
    if (crown) {
      // Extra OSM points in one quadrant should not shift the apex.
      const x = (minX + maxX) / 2,
        y = (minY + maxY) / 2;
      for (const [radius, rise] of crown) {
        const top = segment.vertexLength;
        for (const p of [b, a])
          emit(
            { x: Math.round(x + radius * (p.x - x)), y: Math.round(y + radius * (p.y - y)) },
            nx + 1,
            ny,
            2,
            (rise << 10) + (p === a ? 1023 : 0),
          );
        if (rise) {
          triangle(top - 2, top - 1, top);
          if (radius) triangle(top, top - 1, top + 1);
        }
      }
      continue;
    }
    if (hip) {
      emit(b, nx + 1, ny, 2);
      emit(a, nx + 1, ny, 2);
      emit(hip.cap[(start + i) % count] as Point, nx + 1, ny, 3);
      emit(hip.cap[(start + i + 1) % count] as Point, nx + 1, ny, 3);
      triangle(v + 4, v + 5, v + 6);
      triangle(v + 4, v + 6, v + 7);
      continue;
    }
    const apex = i < 2 ? left : right;
    const endWall = gabled && i % 2 === 0;
    emit(b, nx + 1, ny, endWall ? 4 : 2);
    emit(a, nx + 1, ny, endWall ? 5 : 2);
    emit(apex, nx + 1, ny, endWall ? 6 : 3);
    triangle(v + 4, v + 5, v + 6);
    if (count === 4 && square && !spire && i % 2) {
      emit(apex === left ? right : left, nx + 1, ny, 3);
      triangle(v + 4, v + 6, v + 7);
    }
  }
  if (hip) {
    const v = segment.vertexLength;
    for (const p of hip.cap) emit(p, 1, 16384, 3);
    const f = hip.faces;
    for (let i = 0; i < f.length; i += 3)
      triangle(v + (f[i] as number), v + (f[i + 1] as number), v + (f[i + 2] as number));
  }
  if (panels) {
    // Top five bits of the pattern distance hold the fractional rise.
    for (const [i, side] of panels.sides.entries()) {
      const slope = panels.slopes[i] as number,
        sign = Math.sign(slope);
      const across = Math.abs(slope) === 2;
      const nx = Math.floor(sign * (across ? axisY : axisX) * 8192) * 2 + 1,
        ny = sign * (across ? -axisX : axisY) * 16384;
      const v = segment.vertexLength;
      for (const p of side) emit(p, nx, ny, 2, seed + (p.rise << 10));
      const faces = panels.faces[i] as number[];
      for (let j = 0; j < faces.length; j += 3)
        triangle(
          v + (faces[j] as number),
          v + (faces[j + 1] as number),
          v + (faces[j + 2] as number),
        );
    }
    for (const [i, a] of panels.edge.entries()) {
      const b = panels.edge[(i + 1) % panels.edge.length] as typeof a;
      if (!a.rise && !b.rise) continue;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        len = Math.sqrt(dx * dx + dy * dy);
      if (!len) continue;
      const nx = Math.floor((-dy * 8192) / len) * 2 + 1,
        ny = (dx * 16384) / len;
      const v = segment.vertexLength;
      emit(b, nx, ny, 7);
      emit(a, nx, ny, 7);
      if (a.rise) {
        emit(a, nx, ny, 7, seed + (a.rise << 10));
        triangle(v, v + 1, v + 2);
      }
      if (b.rise) {
        emit(b, nx, ny, 7, seed + (b.rise << 10));
        triangle(v, a.rise ? v + 2 : v + 1, segment.vertexLength - 1);
      }
    }
  }
  if (entrance) belfry(bucket, entrance);
  return true;
}

/** On a flat roof or a building with buttresses keep MapLibre's own triangles.
 * The solid-colour shader doesn't read pattern distance, which is positive or
 * zero. Each vertex is six signed shorts in fill_extrusion_attributes.ts. */
export function mark(
  vertices: { length: number; int16: Int16Array },
  from: number,
  flags: number | ((x: number, y: number) => number) | (Point & { code: number }),
) {
  const data = vertices.int16;
  if (typeof flags === "object") {
    // On a horizontal face only z and the top bit in x are needed.
    // Keep a shared z15 photo sample point through every overzoom cut.
    for (let i = from * 6; i < vertices.length * 6; i += 6)
      if (data[i + 4] === 16384) {
        data[i + 2] = flags.x * 2 + 1;
        data[i + 3] = flags.y;
        data[i + 5] = -flags.code;
      }
    return;
  }
  for (let i = from * 6 + 5; i < vertices.length * 6; i += 6) {
    data[i] =
      typeof flags === "number" ? -flags : -flags(data[i - 5] as number, data[i - 4] as number);
  }
}
