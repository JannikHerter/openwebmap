/** The two functions below run in MapLibre's tile worker. Vite inserts their source text
 * (maplibre-buildings.ts), so they can't use anything from outside themselves. */
export interface Point {
  x: number;
  y: number;
}

interface Building {
  kind?: string;
  height?: number;
  min_height?: number;
}

interface Outline {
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
    properties.kind === "building" &&
    ring &&
    ring.length >= 5 &&
    ring.length <= 13 &&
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
 * including courtyards, building parts and the generalised outlines below zoom 15.
 */
export function roof(
  bucket: Bucket,
  center: Point & { sampleCount: number },
  tile: Point & { z: number },
  feature: { properties: Building },
  polygon: Point[][],
  whole?: Outline,
): boolean {
  const ring = whole
    ? whole.ring.map((p) => ({
        x: Math.round(p.x * whole.factor),
        y: Math.round(p.y * whole.factor),
      }))
    : polygon[0];
  if (
    tile.z < 15 ||
    polygon.length !== 1 ||
    !ring ||
    ring.length < 5 ||
    ring.length > 13 ||
    bucket.layerIds[0] !== "owm-buildings-3d"
  )
    return false;
  const { kind, height = 8, min_height } = feature.properties;
  if (kind !== "building" || min_height || height < 6 || height > 24) return false;

  // Measure at the centre latitude of the original z15 tile. All pieces of the same
  // house must agree on dimensions, ridge and colour, even when zoomed further in.
  const scale = 2 ** (tile.z - 15);
  const x = (tile.x % scale) * 8192,
    y = (tile.y % scale) * 8192;
  const mercatorY = (Math.floor(tile.y / scale) + 0.5) / 32768;
  const metres = 40075016.7 / (8192 * 32768 * scale * Math.cosh(2 * Math.PI * (mercatorY - 0.5)));
  const count = ring.length - 1;
  let sx = 0,
    sy = 0;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point;
    sx += a.x;
    sy += a.y;
    minX = Math.min(minX, a.x);
    minY = Math.min(minY, a.y);
    maxX = Math.max(maxX, a.x);
    maxY = Math.max(maxY, a.y);
  }
  // The original outline must be intact and actually touch this tile. The packed
  // positions must also fit MapLibre's coordinate range at very high zooms.
  if (minX + x <= 0 || minY + y <= 0 || maxX + x >= 8192 * scale || maxY + y >= 8192 * scale)
    return false;
  if (minX >= 8192 || minY >= 8192 || maxX <= 0 || maxY <= 0) return false;
  if (!whole && (minX < 0 || minY < 0 || maxX > 8192 || maxY > 8192)) return false;
  if (minX <= -16384 || maxX >= 16384 || minY <= -16384 || maxY >= 16384) return false;

  const cx = Math.round(sx / count),
    cy = Math.round(sy / count);
  let start = 0,
    short = Infinity,
    long = 0;
  const point = (i: number) => ring[(start + i) % count] as Point;
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point,
      c = ring[(i + 2) % count] as Point;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      ex = c.x - b.x,
      ey = c.y - b.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (count === 4) {
      // Near right angles only. Walk from a short side so the ridge runs lengthwise.
      if (Math.abs(dx * ex + dy * ey) >= 0.26 * (dx * ey - dy * ex)) return false;
      if (length < short) {
        start = i;
        short = length;
      }
      long = Math.max(long, length);
    } else {
      // One peak for compact outlines. Every edge must face the centre with room to
      // spare, otherwise a roof triangle could extend beyond a concave building.
      if (!length || (dx * (cy - a.y) - dy * (cx - a.x)) * metres < 1.65 * length) return false;
      if (((cx - a.x) ** 2 + (cy - a.y) ** 2) * metres ** 2 > 18 ** 2) return false;
    }
  }
  if (
    count === 4 &&
    (short * metres < 4 || short * metres > 18 || long * metres > 43 || long * metres < 7)
  )
    return false;
  if (count > 4 && Math.max(maxX - minX, maxY - minY) * metres < 7) return false;

  center.x = sx;
  center.y = sy;
  center.sampleCount = count;
  // Long, narrow houses get gable ends. The same six roof triangles work
  // for both shapes: just bring the ridge to the short walls.
  const gabled = count === 4 && long > 1.36 * short && short * metres < 14;
  const ridge = (i: number) => {
    if (count !== 4) return { x: cx, y: cy };
    const inset = gabled ? 0 : (0.36 * short) / long;
    const a = (point(i).x + point(i + 1).x) / 2,
      b = (point(i).y + point(i + 1).y) / 2;
    return {
      x: Math.round(a + inset * (sx / 2 - 2 * a)),
      y: Math.round(b + inset * (sy / 2 - 2 * b)),
    };
  };
  const left = ridge(0),
    right = ridge(2);
  const { layoutVertexArray: vertices, indexArray: triangles } = bucket;
  const segment = bucket.segments.prepareSegment(7 * count + 2, vertices, triangles);
  const seed = (((sx + count * x) * 17 + (sy + count * y) * 31) / scale) & 1023;
  for (let i = 0; i < count; i++) {
    const a = point(i),
      b = point(i + 1);
    const dx = b.x - a.x,
      dy = b.y - a.y,
      length = Math.sqrt(dx * dx + dy * dy);
    // MapLibre packs the top bit in the low bit of normal.x. Negative normal.z
    // distinguishes our wall, eave and ridge. The unused pattern distance holds the
    // window column on the walls and the colour seed on the roof. No extra buffer.
    const nx = Math.floor((-dy * 8192) / length) * 2,
      ny = (dx * 16384) / length;
    const v = segment.vertexLength;
    const end = seed + Math.round((length * metres) / 3);
    vertices.emplaceBack(b.x, b.y, nx, ny, -1, seed);
    vertices.emplaceBack(b.x, b.y, nx + 1, ny, -1, seed);
    vertices.emplaceBack(a.x, a.y, nx, ny, -1, end);
    vertices.emplaceBack(a.x, a.y, nx + 1, ny, -1, end);
    triangles.emplaceBack(v, v + 2, v + 1);
    triangles.emplaceBack(v + 1, v + 2, v + 3);

    const peak = i < 2 ? left : right;
    const endWall = gabled && i % 2 === 0;
    vertices.emplaceBack(b.x, b.y, nx + 1, ny, endWall ? -4 : -2, seed);
    vertices.emplaceBack(a.x, a.y, nx + 1, ny, endWall ? -5 : -2, seed);
    vertices.emplaceBack(peak.x, peak.y, nx + 1, ny, endWall ? -6 : -3, seed);
    triangles.emplaceBack(v + 4, v + 5, v + 6);
    segment.vertexLength += 7;
    segment.primitiveLength += 3;
    if (count === 4 && i % 2) {
      const other = peak === left ? right : left;
      vertices.emplaceBack(other.x, other.y, nx + 1, ny, -3, seed);
      triangles.emplaceBack(v + 4, v + 6, v + 7);
      segment.vertexLength++;
      segment.primitiveLength++;
    }
  }
  return true;
}
