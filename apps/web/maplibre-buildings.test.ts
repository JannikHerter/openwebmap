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
const [addFeature, sliceTile] = runInNewContext(
  `${script}\n[${bucket}.prototype.addFeature, ${slice}]`,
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

function draw(feature = building(), at = tile) {
  const vertices: { x: number; y: number; nz: number; seed: number }[] = [];
  const faces: number[][] = [];
  const segment = { vertexLength: 0, primitiveLength: 0 };
  let fallback = false;
  const layer = {
    layerIds: ["owm-buildings-3d"],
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
  addFeature.call(layer, feature, feature.loadGeometry(), 0, at);
  expect(segment).toEqual({ vertexLength: vertices.length, primitiveLength: faces.length });
  return { fallback, vertices, faces };
}

test("all faces meet at the ridge and cover the footprint once, facing up", () => {
  const { vertices, faces } = draw();
  const areas = [];
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    if (!a || !b || !c) throw new Error("Missing roof vertex");
    if (a.nz === -1) continue; // wall
    const area = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
    expect(area).toBeGreaterThan(0);
    areas.push(area / 2);
  }
  expect(areas).toHaveLength(6);
  expect(areas.reduce((a, b) => a + b, 0)).toBe(160 * 80);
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
