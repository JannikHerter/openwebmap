import type { Bucket, Point } from "./maplibre-roofs.ts";

/** Reuse the extrusion vertex array, index buffer, depth and terrain. Two shorts
 * carry local texture coordinates (32 steps per metre), one the height in cm.
 * Stock normals have z = 0 or 16384, trees use ±99…462, roofs negative codes.
 * For these meshes z stores a material and 6 bits of light. See maplibre-materials.ts.
 * 0–3 track bed, tram, platform and edge. 4–9 shelter, vault, end, trim, post and glass.
 * 10–12 counter, sheet roof and door. 13–18 playing surfaces, nets and timber decking.
 * 19–22 bridge decks and rails. 23–28 station wing, tanks and service buildings.
 * 29 tiled station roof, 29 + number of storeys for the station walls.
 * 35 and 36 viaduct arches and deck. 37 cabin, 38 and 39 stands.
 * Adding 64 to a material selects the
 * viaduct's grade, for the whole mesh or one cross-section of a track. */
export function mesh(bucket: Bucket, capacity: number, viaduct = false) {
  const offset = 512 + (viaduct ? 4096 : 0);
  const { layoutVertexArray: vertices, indexArray: indices } = bucket;
  const s = bucket.segments.prepareSegment(capacity, vertices, indices);
  return {
    add(x: number, y: number, h: number, material: number, light: number, u = 0, v = 0) {
      vertices.emplaceBack(
        Math.round(x),
        Math.round(y),
        Math.round(h * 100),
        Math.round(u * 32),
        offset + 64 * material + light,
        Math.round(v * 32),
      );
      return s.vertexLength++;
    },
    tri(a: number, b: number, c: number) {
      indices.emplaceBack(a, b, c);
      s.primitiveLength++;
    },
    strip(i: number) {
      indices.emplaceBack(i, i + 2, i + 1);
      indices.emplaceBack(i + 2, i + 3, i + 1);
      s.primitiveLength += 2;
    },
  };
}

/** Centred coordinates in metres, along and across the longest wall.
 * Measure before cutting the building into tiles, even for a 300 m train hall. */
export function frame(ring: Point[], factor: number, metres: number) {
  let dx = 0,
    dy = 0,
    longest = 0,
    twiceArea = 0;
  let west = Infinity,
    north = Infinity,
    east = -Infinity,
    south = -Infinity;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1] as Point,
      b = ring[i] as Point;
    const x = b.x - a.x,
      y = b.y - a.y;
    twiceArea += a.x * b.y - b.x * a.y;
    const d = x * x + y * y;
    if (d > longest) {
      longest = d;
      dx = x;
      dy = y;
    }
    west = Math.min(west, a.x);
    east = Math.max(east, a.x);
    north = Math.min(north, a.y);
    south = Math.max(south, a.y);
  }
  if (!longest || twiceArea <= 0) return;
  const inv = 1 / Math.sqrt(longest);
  dx *= inv;
  dy *= inv;
  // Curved platforms and long segmented walls can have a longer end face
  // than any one side segment. Try a bounded set of other edge directions.
  let a = 0,
    b = 0,
    c = 0,
    d = 0,
    area = Infinity;
  function fit(ax: number, ay: number) {
    let u0 = Infinity,
      u1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity;
    for (const p of ring) {
      const u = p.x * ax + p.y * ay,
        v = p.y * ax - p.x * ay;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
      if ((u1 - u0) * (v1 - v0) >= area) return;
    }
    area = (u1 - u0) * (v1 - v0);
    a = u0;
    b = u1;
    c = v0;
    d = v1;
    dx = ax;
    dy = ay;
  }
  fit(dx, dy);
  if (twiceArea < 1.78 * area && longest * (factor * metres) ** 2 > 36) {
    for (let i = 1; i < ring.length; i += Math.ceil((ring.length - 1) / 16)) {
      const p = ring[i - 1] as Point,
        q = ring[i] as Point;
      const ex = q.x - p.x,
        ey = q.y - p.y;
      const squared = ex * ex + ey * ey;
      if (squared < 0.015 * longest) continue;
      const scale = 1 / Math.sqrt(squared);
      fit(ex * scale, ey * scale);
    }
  }
  const x = ((a + b) * dx - (c + d) * dy) * 0.5 * factor;
  const y = ((a + b) * dy + (c + d) * dx) * 0.5 * factor;
  let length = b - a,
    width = d - c;
  if (width > length) {
    [dx, dy] = [-dy, dx];
    [length, width] = [width, length];
  }
  const fill = twiceArea / (2 * length * width);
  length *= factor * metres;
  width *= factor * metres;
  return {
    x,
    y,
    dx,
    dy,
    length,
    width,
    fill,
    metres,
    west: west * factor,
    north: north * factor,
    east: east * factor,
    south: south * factor,
  };
}
export type Frame = NonNullable<ReturnType<typeof frame>>;

/** A z15 source tile carries a buffer of 64/4096. An overzoomed child
 * can see the full ring in that buffer, or an already truncated outline.
 * Only intact, unshared buildings can safely use size-based estimates. */
export function sourceEdge(f: Frame, tile: Point & { z: number }) {
  const scale = 2 ** (tile.z - 15);
  const x = (tile.x % scale) * 8192,
    y = (tile.y % scale) * 8192;
  const margin = Math.min(
    f.west + x,
    f.north + y,
    8192 * scale - f.east - x,
    8192 * scale - f.south - y,
  );
  if (margin <= -128 * scale) return "cut";
  if (margin < 0) return "shared";
}

export function pointAt({ x, y, dx, dy, metres }: Frame, u: number, v: number) {
  return { x: x + (u * dx - v * dy) / metres, y: y + (u * dy + v * dx) / metres };
}

/** A cross-section in metres, perpendicular to a building's long axis.
 * The outermost pair is the span. Only a single interval gives us a
 * reliable centre for a post on a curved platform. */
export function section(f: Frame, ring: Point[], factor: number, along: number) {
  let min = Infinity,
    max = -Infinity,
    crossings = 0;
  let lastU = 0,
    lastV = 0;
  for (let i = 0; i < ring.length; i++) {
    const point = ring[i] as Point;
    const x = point.x * factor - f.x,
      y = point.y * factor - f.y;
    const u = (x * f.dx + y * f.dy) * f.metres,
      v = (y * f.dx - x * f.dy) * f.metres;
    if (i && u > along !== lastU > along) {
      const cut = lastV + ((v - lastV) * (along - lastU)) / (u - lastU);
      min = Math.min(min, cut);
      max = Math.max(max, cut);
      crossings++;
    }
    lastU = u;
    lastV = v;
  }
  return { min, max, crossings };
}

/** One square support per site, owned by the tile containing its centre. */
export function post(
  bucket: Bucket,
  f: Frame,
  u: number,
  v: number,
  base: number,
  top: number,
  r: number,
  cap = false,
  viaduct = false,
) {
  const column = mesh(bucket, 10, viaduct);
  for (let k = 0; k <= 4; k++) {
    const p = pointAt(f, u + (k === 1 || k === 2 ? r : -r), v + (k === 2 || k === 3 ? r : -r));
    const first = column.add(p.x, p.y, base, 8, 27);
    column.add(p.x, p.y, top, 8, k % 2 ? 54 : 36);
    if (k) {
      column.tri(first, first - 2, first + 1);
      column.tri(first - 2, first - 1, first + 1);
    }
    if (cap && k === 4) {
      column.tri(first + 1, first - 3, first - 5);
      column.tri(first + 1, first - 1, first - 3);
    }
  }
}

export function owns(p: Point) {
  return p.x >= 0 && p.y >= 0 && p.x < 8192 && p.y < 8192;
}

export function cutEdge(a: Point, b: Point) {
  return (a.x === b.x && (a.x < 0 || a.x > 8192)) || (a.y === b.y && (a.y < 0 || a.y > 8192));
}
