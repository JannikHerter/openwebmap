import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { roofWorker, WORKER_FILE } from "./maplibre-buildings.ts";

// Exercise the hooks together, including the actual clipping and feature objects in the
// installed worker. As in maplibre-label-direction.test.ts, keep its globals isolated.
const code = roofWorker(readFileSync(WORKER_FILE, "utf8"));
const [, bucket] = /\x60FillExtrusionBucket\x60,([\w$]+)/.exec(code) ?? [];
const [, slice] =
  /function ([\w$]+)\([\w$,]+\)\{let\{extent:[\w$]+\}=[\w$]+,[\w$]+=2\*\*/.exec(code) ?? [];
const script = code.replace(/\bexport ?\{[^{}]*\};/, "");
const [addFeature, sliceTile, paths] = runInNewContext(
  `${script}\n[${bucket}.prototype.addFeature, ${slice}, owmPaths]`,
  {
    performance,
    TextDecoder,
    self: {},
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
function building() {
  return {
    type: 3,
    properties: { kind: "building" },
    loadGeometry: () => [house.map(([x, y]) => new Point(x, y))],
  };
}

function draw(feature = building(), at = tile, id = "owm-buildings-3d", roads?: unknown) {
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
  if (roads) paths.set(layer, { roads });
  addFeature.call(layer, feature, feature.loadGeometry(), 0, at);
  expect(segment).toEqual({ vertexLength: vertices.length, primitiveLength: faces.length });
  return { fallback, vertices, faces };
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
  const layer = { extent: 8192, name: "buildings", length: 1, feature: building };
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
    type: 3,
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
    type: 3,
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
  const { vertices } = draw(scrub, { ...tile, z: 16 }, "owm-canopy", roads);
  expect(vertices.some((v) => Math.abs(v.y - 2048) < 60)).toBe(false);
  expect(vertices.some((v) => Math.abs(v.y - 4096) < 60 && v.nz < 0)).toBe(true);
});
