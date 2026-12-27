import type { gable } from "./maplibre-gables.ts";
import type { Neighbours } from "./maplibre-sites.ts";

/** These functions run in MapLibre's tile worker. Vite inserts their source text
 * (maplibre-buildings.ts), so they can't use anything from outside themselves. */
export interface Point {
  x: number;
  y: number;
}

interface Building {
  kind?: string;
  height?: number;
  min_height?: number;
  owmHeight?: number;
}

export interface Outline {
  ring: Point[];
  factor: number;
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
) {
  const ring = original[0];
  if (
    cut.length === 1 &&
    original.length === 1 &&
    (properties.kind === "building" || properties.kind === "building_part") &&
    ring &&
    ring.length >= 5 &&
    ring.length <= 512 &&
    ring.some((p) => p.x <= 0 || p.y <= 0 || p.x >= extent || p.y >= extent)
  ) {
    // The clipped ring still shares most of its points with the original. Only
    // convert to MapLibre's internal extent if the 3D layer actually needs them.
    outlines.set(properties, { ring, factor: 8192 / extent });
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
  feature: { properties: Building; index?: number },
  polygon: Point[][],
  whole: Outline | undefined,
  area: Neighbours | undefined,
  fit: typeof gable,
  estimates?: Uint8Array,
): boolean | number {
  if (tile.z < 15 || bucket.layerIds[0] !== "owm-buildings-3d") return false;
  const { kind, height, min_height: base = 0 } = feature.properties;
  const part = kind === "building_part";
  if (part ? !area?.hasSteeples : kind !== "building" || base > 0) return false;
  const ring = whole
    ? whole.ring.map((p) => ({
        x: Math.round(p.x * whole.factor),
        y: Math.round(p.y * whole.factor),
      }))
    : polygon[0];
  if (!ring || ring.length < 4) return false;
  const church =
    area?.church(ring, part, polygon.length > 1 ? polygon.slice(1) : undefined) ?? false;
  let flat: false | number = church ? 16 : false;
  if (polygon.length !== 1 || ring.length < 5 || ring.length > 64) return flat;
  if ((part || (height ?? 8) > 24) && !church) return flat;
  if (height !== undefined && height < base + 2.2) return flat;

  // Measure at the centre latitude of the original z15 tile. All pieces of the same
  // house must agree on dimensions, ridge and colour, even when zoomed further in.
  const scale = 2 ** (tile.z - 15);
  const x = (tile.x % scale) * 8192,
    y = (tile.y % scale) * 8192;
  const mercatorY = (Math.floor(tile.y / scale) + 0.5) / 32768;
  const metres = 40075016.7 / (8192 * 32768 * scale * Math.cosh(2 * Math.PI * (mercatorY - 0.5)));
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
  // The original outline must be intact and actually touch this tile. The packed
  // positions must also fit MapLibre's coordinate range at very high zooms.
  if (minX + x <= 0 || minY + y <= 0 || maxX + x >= 8192 * scale || maxY + y >= 8192 * scale)
    return flat;
  if (minX >= 8192 || minY >= 8192 || maxX <= 0 || maxY <= 0) return flat;
  if (!whole && (minX < 0 || minY < 0 || maxX > 8192 || maxY > 8192)) return flat;
  if (minX <= -16384 || maxX >= 16384 || minY <= -16384 || maxY >= 16384) return flat;

  // Use the longest wall as the axis, so a rotated garage still has its true width.
  const norm = 1 / Math.sqrt(longest);
  axisX *= norm;
  axisY *= norm;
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
      Math.min(Math.abs(dx * axisX + dy * axisY), Math.abs(dx * axisY - dy * axisX)) >
      0.24 * length
    )
      square = false;
    if (dx * (cy - a.y) - dy * (cx - a.x) <= 0) centred = false;
    if (length < short) {
      start = i;
      short = length;
    }
  }
  const width = (maxV - minV) * metres,
    length = (maxU - minU) * metres;
  const size = twiceArea * 0.5 * metres * metres;
  if (size < 1.5 || !(width > 0 && length > 0)) return flat;
  const span = (height ?? 8) - base;
  const spire =
    church &&
    centred &&
    Math.max(width, length) < 24 &&
    Math.min(width, length) > 0.55 * Math.max(width, length) &&
    span >= Math.max(9, 1.8 * Math.max(width, length)) &&
    (count > 4 || base > 0 || span >= 20);
  const address = !church && area?.addressed(ring, minX, minY, maxX, maxY);
  // The number of addresses per square kilometre distinguishes a dense street
  // from a hamlet. Never assume that no number means a barn in an unmapped area.
  const side = metres * scale * 8192;
  const density = area ? (Math.max(area.numbers, area.buildings * 0.5) * 1e6) / (side * side) : 0;
  const city = Math.max(0, Math.min(1, (density - 250) / 650));
  const rural = area && area.numbers >= 12 && area.numbers < 0.56 * area.buildings && density < 500;
  const shed =
    !church &&
    !address &&
    (height === undefined || span <= 6) &&
    (size < 29 ||
      (width < 4.2 && size < 48) ||
      (rural && (size < 85 || (length > 16 && width >= 8 && size > 125))));
  const large = shed && size > 100;
  let decimetres = 0;
  if (height === undefined) {
    if (shed) decimetres = Math.round(10 * Math.min(9, 2.6 + 0.42 * width - city));
    else if (church) decimetres = Math.round(10 * Math.min(16, 6 + width * 0.57));
    else if (address) {
      // Prefer nearby observations. Keep both that estimate and the fallback
      // bounded, even in a tile dominated by one high-rise estate.
      const house = Math.min(11, 6 + width * 0.34);
      const town = area?.typical ? Math.min(17, area.typical + 2) : 13;
      decimetres = Math.round(10 * (house + city * (town - 9.5)));
    }
  }
  if (decimetres && estimates && feature.index !== undefined) {
    // Change the bucket copy only. An overzoomed feature can also feed other
    // layers, or be reused later when switching to the satellite map.
    estimates[feature.index] = decimetres;
    feature.properties = { ...feature.properties, owmHeight: decimetres / 10 };
  }
  // The low three bits select a face. The next two carry its material.
  const flags = 8 * (spire ? 3 : church ? 2 : shed ? 1 : 0);
  flat = flags || false;
  if (!spire && !square && !centred) return flat;
  const limit = church ? 85 : large ? 65 : 43;
  if (
    !spire &&
    (ring.length > 33 ||
      width > (church ? 26 : large ? 29 : 18) ||
      length > limit ||
      size / (width * length) < 0.54 ||
      (width < 3.6 && !shed))
  )
    return flat;
  if (!spire && !shed && !church && (length < 6.4 || span < 5.5)) return flat;
  const panels =
    count > 4 && (square || (church && length > 1.15 * width)) && !spire
      ? fit(ring, axisX, axisY, minV, maxV)
      : undefined;
  if (!panels && !centred) return flat;
  if (!panels && count > 4 && !spire && (length > 24 || width > 20)) return flat;

  center.x = sx;
  center.y = sy;
  center.sampleCount = count;
  const seed = (((sx + count * x) * 17 + (sy + count * y) * 31) / scale) & 1023;
  const { layoutVertexArray: vertices, indexArray: triangles } = bucket;
  const segment = bucket.segments.prepareSegment(
    panels ? 10 * count + 24 : 7 * count + 2,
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
    count === 4 && !spire && square && (length > 1.36 * width || church || address || shed);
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
      len * metres < 1.9 ? 0 : Math.round((len * metres) / (church ? 5.4 : shed ? 5 : 3.1));
    // The top five bits count bays on a wall or height steps on a roof.
    // On the short sides of a shed the high bit selects a wide gate.
    const gate =
      shed && len * metres > 2.6 && Math.abs(dx * axisX + dy * axisY) > len * 0.92 ? 16384 : 0;
    const begin = seed + gate;
    const end = begin + (Math.min(15, bays) << 10);
    emit(b, nx, ny, 1, begin);
    emit(b, nx + 1, ny, 1, begin);
    emit(a, nx, ny, 1, end);
    emit(a, nx + 1, ny, 1, end);
    triangle(v, v + 2, v + 1);
    triangle(v + 1, v + 2, v + 3);
    if (panels) continue;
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
  if (panels) {
    // Top five bits of the pattern distance hold the fractional rise.
    for (const [i, side] of panels.sides.entries()) {
      const sign = i === 0 ? 1 : -1;
      const nx = Math.floor(sign * axisX * 8192) * 2 + 1,
        ny = sign * axisY * 16384;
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
  return true;
}

/** On a flat roof or a building with buttresses keep MapLibre's own triangles.
 * The solid-colour shader doesn't read pattern distance, which is positive or
 * zero. Each vertex is six signed shorts in fill_extrusion_attributes.ts. */
export function mark(vertices: { length: number; int16: Int16Array }, from: number, flags: number) {
  for (let i = from * 6 + 5; i < vertices.length * 6; i += 6) vertices.int16[i] = -flags;
}
