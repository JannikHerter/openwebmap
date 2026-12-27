import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { roofWorker, WORKER_FILE } from "./maplibre-buildings.ts";
import { setback } from "./maplibre-gables.ts";
import { type Neighbours, neighbours, sites } from "./maplibre-sites.ts";
import * as models from "./models3d.ts";

// Exercise the hooks together, including the actual clipping and feature objects in the
// installed worker. As in maplibre-label-direction.test.ts, keep its globals isolated.
const code = roofWorker(readFileSync(WORKER_FILE, "utf8"));
const [, bucket] = /\x60FillExtrusionBucket\x60,([\w$]+)/.exec(code) ?? [];
const [, slice] =
  /function ([\w$]+)\([\w$,]+\)\{let\{extent:[\w$]+\}=[\w$]+,[\w$]+=2\*\*/.exec(code) ?? [];
const script = code.replace(/\bexport ?\{[^{}]*\};/, "");
const [addFeature, sliceTile, contexts] = runInNewContext(
  `${script}\nowmModels=models;[${bucket}.prototype.addFeature, ${slice},owmContexts]`,
  {
    performance,
    TextDecoder,
    self: {},
    models,
  },
);

const tile = { z: 15, x: 17000, y: 11000 };
const house = [
  [4020, 1000],
  [4180, 1000],
  [4180, 1080],
  [4020, 1080],
  [4020, 1000],
] as const;
class Point {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
  equals(p: Point) {
    return this.x === p.x && this.y === p.y;
  }
}
function building(outline: readonly (readonly [number, number])[] = house) {
  return {
    type: 3,
    extent: 8192,
    properties: { kind: "building" },
    loadGeometry: () => [outline.map(([x, y]) => new Point(x, y))],
  };
}

function draw(
  feature = building(),
  at = tile,
  id = "owm-buildings-3d",
  nearby?: Neighbours,
  mask?: unknown,
) {
  const vertices: { x: number; y: number; nz: number; seed: number }[] = [];
  const faces: number[][] = [];
  const segment = { vertexLength: 0, primitiveLength: 0 };
  let fallback = false;
  const layer = {
    layerIds: [id],
    processPolygon: () => {
      fallback = true;
    },
    layoutVertexArray: {
      get length() {
        return vertices.length;
      },
      emplaceBack: (x: number, y: number, _nx: number, _ny: number, nz: number, seed: number) =>
        vertices.push({ x, y, nz, seed }),
    },
    indexArray: { emplaceBack: (...indices: number[]) => faces.push(indices) },
    segments: { prepareSegment: () => segment },
    centroidVertexArray: { emplaceBack() {} },
    programConfigurations: { populatePaintArrays() {} },
  };
  const heights = new Uint8Array(1);
  contexts.set(layer, { nearby, heights, ...(id === "owm-canopy" && { paths: mask ?? {} }) });
  addFeature.call(layer, { ...feature, index: 0 }, feature.loadGeometry(), 0, at);
  expect(segment).toEqual({ vertexLength: vertices.length, primitiveLength: faces.length });
  return { fallback, vertices, faces, height: heights[0] };
}

test.each([
  { depth: 80, gables: 2 },
  { depth: 128, gables: 0 },
])("the roof covers a 160 × $depth footprint once, with $gables gables", ({ depth, gables }) => {
  const { vertices, faces } = draw({
    ...building(),
    loadGeometry: () => [house.map(([x, y]) => new Point(x, y === 1000 ? y : 1000 + depth))],
  });
  const areas = [];
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    if (!a || !b || !c) throw new Error("Missing roof vertex");
    if (a.nz === -1) continue; // wall
    const area = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
    if (a.nz === -4)
      expect(area).toBe(0); // vertical gable end
    else expect(area).toBeGreaterThan(0);
    areas.push(area / 2);
  }
  expect(areas).toHaveLength(6);
  expect(areas.filter((area) => area === 0)).toHaveLength(gables);
  expect(areas.reduce((a, b) => a + b, 0)).toBe(160 * depth);
});

test("zooming in cuts the footprint but both halves keep the same ridge and colour", () => {
  const layer = { extent: 8192, name: "buildings", length: 1, feature: () => building() };
  const peaks = (feature = building(), column = 0, scale = 1) =>
    draw(feature, { z: scale === 1 ? 15 : 17, x: tile.x * scale + column, y: tile.y * scale })
      .vertices.filter((v) => v.nz === -3)
      .map((v) => [Math.round((v.x + column * 8192) / scale), v.y / scale, v.seed]);
  const whole = peaks();
  expect(whole.length).toBeGreaterThan(0);
  for (const x of [1, 2]) {
    const part = sliceTile(layer, tile, { z: 17, x: tile.x * 4 + x, y: tile.y * 4 }).feature(0);
    expect(part.loadGeometry()[0].some((p: { x: number }) => p.x === (x === 1 ? 8448 : -256))).toBe(
      true,
    );
    expect(peaks(part, x, 4)).toEqual(whole);
  }
});

test("a corner on the ridge stays there on both sides of a source tile seam", () => {
  const outline = [
    [32, 124],
    [-24, 124],
    [-24, 120],
    [-80, 116],
    [-76, 54],
    [-2, 56],
    [2, 0],
    [34, 0],
    [32, 124],
  ] as const;
  const side = (offset: number) => {
    const f = building(outline.map(([x, y]) => [x + offset, y + 5314]));
    const { vertices } = draw(f, { ...tile, x: tile.x - offset / 8192 });
    return vertices.map((v) => ({ ...v, x: v.x - offset }));
  };
  const east = side(0);
  expect(east.length).toBeGreaterThan(0);
  expect(side(8192)).toEqual(east);
  // A cut at the end of the buffer gives no reliable roof dimensions.
  expect(
    draw(
      building([
        [-128, 600],
        [60, 600],
        [60, 685],
        [-128, 685],
        [-128, 600],
      ]),
    ).fallback,
  ).toBe(true);
});

test("courtyards, building parts and generalised shapes use the normal extrusion", () => {
  const buildingPart = building();
  buildingPart.properties.kind = "building_part";
  expect(draw(buildingPart).fallback).toBe(true);
  expect(draw(building(), { ...tile, z: 14 }).fallback).toBe(true);
  const [outside = []] = building().loadGeometry();
  expect(
    draw({ ...building(), loadGeometry: () => [outside, [...outside].reverse()] }).fallback,
  ).toBe(true);
});

test("the forest keeps its clearing, ignores tile buffers and stays put across zooms", () => {
  const square = (a: number, b: number) => [
    new Point(a, a),
    new Point(b, a),
    new Point(b, b),
    new Point(a, b),
    new Point(a, a),
  ];
  const forest = {
    ...building(),
    properties: { kind: "wood" },
    loadGeometry: () => [square(-256, 8448), square(2048, 6144).reverse()],
  };
  const parent = { ...tile, z: 16 };
  const { vertices, faces } = draw(forest, parent, "owm-canopy");
  // One quad per cell in the 32×32 tile, except the 16×16 clearing.
  expect(faces).toHaveLength((32 * 32 - 16 * 16) * 2);
  expect(vertices.some((v) => v.x >= 2048 && v.x < 6144 && v.y >= 2048 && v.y < 6144)).toBe(false);
  const child = { z: 17, x: 2 * parent.x + 1, y: 2 * parent.y };
  const part = sliceTile(
    { extent: 8192, name: "landuse", length: 1, feature: () => forest },
    parent,
    child,
  ).feature(0);
  expect(draw(part, child, "owm-canopy").vertices).toEqual(
    vertices
      .filter((v) => v.x >= 4096 && v.y < 4096)
      .map((v) => ({ ...v, x: v.x * 2 - 8192, y: v.y * 2 })),
  );
});

test("clear paths through the scrub, including across tiles, but leave cover above tunnels", () => {
  const scrub = {
    ...building(),
    properties: { kind: "scrub" },
    loadGeometry: () => [
      [
        new Point(-1, -1),
        new Point(8193, -1),
        new Point(8193, 8193),
        new Point(-1, 8193),
        new Point(-1, -1),
      ],
    ],
  };
  const roads = {
    extent: 4096,
    length: 2,
    feature: (i: number) => ({
      properties: { kind: "path", is_tunnel: i === 1 },
      loadGeometry: () => [[new Point(-128, (i + 1) * 1024), new Point(4224, (i + 1) * 1024)]],
    }),
  };
  const { vertices } = draw(scrub, { ...tile, z: 16 }, "owm-canopy", undefined, { roads });
  expect(vertices.some((v) => Math.abs(v.y - 2048) < 60)).toBe(false);
  expect(vertices.some((v) => Math.abs(v.y - 4096) < 60 && v.nz < 0)).toBe(true);
});

test("a small outbuilding gets a gate and a lower roof without overriding measured height", () => {
  const shed = building([
    [70, 70],
    [128, 70],
    [128, 110],
    [70, 110],
    [70, 70],
  ]);
  const { height, vertices } = draw(shed);
  const a = vertices.filter((v) => (-v.nz & 7) === 1);
  expect(height).toBeLessThan(50);
  expect(height).toBeGreaterThan(25);
  expect(a).toHaveLength(16);
  expect(a.every((v) => ((-v.nz >> 3) & 3) === 1)).toBe(true);
  expect(a.filter((v) => v.seed & 16384)).toHaveLength(8);
  const measured = { ...shed, properties: { kind: "building", height: 5.2 } };
  expect(draw(measured).height).toBe(0);
});

test("a narrow bay follows the house only when the long wall meets it", () => {
  const block = { ...building(), properties: { kind: "building", height: 14 } };
  const parent = { ...sites(), buildings: 40, measured: 20, total: 240 };
  const area = neighbours([{ feature: block }], undefined, parent, new WeakMap(), tile);
  const top = (dx: number, dy: number) =>
    draw(
      building([
        [4060, 1080],
        [4060 + dx, 1080],
        [4060 + dx, 1080 + dy],
        [4060, 1080 + dy],
        [4060, 1080],
      ]),
      tile,
      undefined,
      area,
    ).height;
  expect(top(50, 15)).toBeGreaterThan(100);
  expect(top(15, 50)).toBeLessThan(50);
});

test("an address across a child tile edge is still inside the original building", () => {
  const address = {
    type: 1,
    properties: { kind: "address" },
    loadGeometry: () => [[new Point(4178, 1032)]],
  };
  const source = {
    extent: 8192,
    name: "buildings",
    length: 2,
    feature: (i: number) => (i === 0 ? building() : address),
  };
  const child = { z: 18, x: 8 * tile.x + 3, y: 8 * tile.y + 1 };
  const near = sites();
  const layer = sliceTile(source, tile, child, near);
  expect(layer.length).toBe(1);
  expect(near.numbers).toBe(1);
  const area = neighbours([], undefined, near, new WeakMap(), child);
  const part = layer.feature(0);
  const { vertices, height } = draw(part, child, undefined, area);
  expect(vertices.length).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(80);

  // In the other child the address itself is visible. Its label belongs on
  // this roof even though the tile clips off most of the building.
  const other = { ...child, x: child.x + 1 };
  const side = sites();
  const next = sliceTile(source, tile, other, side);
  draw(next.feature(0), other, undefined, neighbours([], undefined, side, new WeakMap(), other));
  expect(next.feature(1).properties.owmHeight).toBeCloseTo((height ?? 0) / 10, 0);
});

test("only estimate a chapel turret above an identifiable entrance, within its estimated height", () => {
  const nave = building([
    [300, 100],
    [400, 100],
    [424, 120],
    [424, 160],
    [400, 180],
    [300, 180],
    [300, 100],
  ]);
  const near = sites();
  near.churches.push(new Point(355, 140));
  const area = neighbours([], undefined, near, new WeakMap(), tile);
  const peak = (f = building()) =>
    draw(f, tile, undefined, area).vertices.filter((v) => (-v.nz & 512) !== 0);
  const turret = peak(nave);
  const tip = turret.filter((v) => v.seed >> 10 === 31);
  expect(tip.length).toBeGreaterThan(0);
  expect(tip.every((v) => v.x > 300 && v.x < 320 && v.y === 140)).toBe(true);
  expect(turret.every((v) => v.seed >= 0 && v.seed < 32768)).toBe(true);
  const measured = { ...nave, properties: { ...nave.properties, height: 9 } };
  expect(peak(measured)).toHaveLength(0);
  expect(
    peak(
      building([
        [300, 100],
        [424, 100],
        [424, 180],
        [300, 180],
        [300, 100],
      ]),
    ),
  ).toHaveLength(0);
  expect(draw(nave).vertices.some((v) => (-v.nz & 512) !== 0)).toBe(false);
});

test("a high, narrow part takes its steeple from the surrounding church, never a courtyard", () => {
  const tower = {
    ...building([
      [4030, 1010],
      [4080, 1010],
      [4080, 1060],
      [4030, 1060],
      [4030, 1010],
    ]),
    properties: { kind: "building_part", min_height: 10, height: 40 },
  };
  const church = { ...building(), id: 9 };
  const poi = (kind_detail: string) => ({
    length: 1,
    feature: () => ({
      type: 1,
      extent: 4096,
      properties: { kind: "place_of_worship", kind_detail },
      loadGeometry: () => [[new Point(2070, 520)]],
    }),
  });
  const place = (faith: string, feature = church) =>
    neighbours([{ feature }], poi(faith), undefined, new WeakMap(), tile);
  const { vertices } = draw(tower, tile, undefined, place("christian"));
  const peak = vertices.filter((v) => (-v.nz & 7) === 3);
  expect(peak).toHaveLength(4);
  expect(peak.every((v) => v.nz === -27 && v.x === 4055 && v.y === 1035)).toBe(true);
  expect(draw(tower, tile, undefined, place("muslim")).fallback).toBe(true);
  const courtyard = building([
    [4120, 1010],
    [4120, 1070],
    [4160, 1070],
    [4160, 1010],
    [4120, 1010],
  ]);
  const court = {
    ...church,
    loadGeometry: () => [...church.loadGeometry(), ...courtyard.loadGeometry()],
  };
  expect(draw(tower, tile, undefined, place("christian", court)).fallback).toBe(true);
});

test("the two roof panels of an L house leave the outside corner open", () => {
  const shape = building([
    [100, 100],
    [260, 100],
    [260, 170],
    [180, 170],
    [180, 200],
    [100, 200],
    [100, 100],
  ]);
  const { vertices, faces } = draw(shape);
  expect(vertices.some((v) => v.nz === -7)).toBe(true);
  let area = 0;
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    if (!a || !b || !c) throw new Error("Missing roof vertex");
    if (a.nz !== -2) continue;
    const twice = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
    expect(twice).toBeGreaterThan(0);
    area += twice / 2;
    expect((a.x + b.x + c.x) / 3 <= 180 || (a.y + b.y + c.y) / 3 <= 170).toBe(true);
  }
  expect(area).toBe(160 * 100 - 80 * 30);
});

test("a recessed roof follows both street wings and leaves the courtyard open", () => {
  const shape = building([
    [1100, 1100],
    [2700, 1100],
    [2700, 2400],
    [2200, 2400],
    [2200, 1600],
    [1600, 1600],
    [1600, 2400],
    [1100, 2400],
    [1100, 1100],
  ]);
  const { vertices, faces } = draw(shape, { z: 17, x: 4 * tile.x + 1, y: 4 * tile.y + 1 });
  expect(vertices.some((v) => v.nz === -67)).toBe(true);
  let area = 0;
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    if (!a || !b || !c) throw new Error("Missing roof vertex");
    if (a.nz === -65) continue;
    const twice = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
    expect(twice).toBeGreaterThan(0);
    area += twice / 2;
    const x = (a.x + b.x + c.x) / 3,
      y = (a.y + b.y + c.y) / 3;
    expect(x <= 1600 || x >= 2200 || y <= 1600).toBe(true);
  }
  expect(area).toBe(1600 * 1300 - 600 * 800);
});

test("a sloping corner that would fold over itself keeps the ordinary roof", () => {
  const [ring = []] = building([
    [2664, 3480],
    [2696, 3488],
    [2608, 3688],
    [1448, 3136],
    [1608, 2968],
    [2664, 3480],
  ]).loadGeometry();
  expect(setback(ring, 20)).toBeDefined();
  expect(setback(ring, 60)).toBeUndefined();
});

test("a tile without a Christian place of worship doesn't decode POIs for buildings", () => {
  const pois = {
    length: 1_000,
    _values: ["shop", "park", "attraction"],
    feature: () => {
      throw new Error("Read an unrelated POI");
    },
  };
  const area = neighbours([{ feature: building() }], pois, undefined, new WeakMap(), tile);
  expect(area?.churches).toHaveLength(0);
  expect(neighbours([], pois, undefined, new WeakMap(), { ...tile, z: 14 })).toBeUndefined();
});

test("photo candidates avoid houses and overlapping land uses share one tree", () => {
  const lawn = {
    ...building([
      [0, 0],
      [8192, 0],
      [8192, 8192],
      [0, 8192],
      [0, 0],
    ]),
    properties: { kind: "park" },
  };
  const house = building([
    [0, 0],
    [4096, 0],
    [4096, 8192],
    [0, 8192],
    [0, 0],
  ]);
  const mask = {
    buildings: {
      extent: 8192,
      length: 1,
      feature: () => ({ ...house, pointsArray: house.loadGeometry() }),
    },
  };
  const drawLand = (kind: string) =>
    draw({ ...lawn, properties: { kind } }, { ...tile, z: 17 }, "owm-canopy", undefined, mask)
      .vertices;
  const park = drawLand("park");
  expect(park.length).toBeGreaterThan(0);
  expect(park.every((v) => v.x > 4096 && v.nz >= 399)).toBe(true);
  expect(drawLand("residential")).toHaveLength(0);
});
