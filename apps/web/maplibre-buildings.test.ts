import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { roofColour, roofWorker, WORKER_FILE } from "./maplibre-buildings.ts";
import { setback } from "./maplibre-gables.ts";
import { stands } from "./maplibre-grounds.ts";
import { covering, mark } from "./maplibre-roofs.ts";
import {
  finishSites,
  type Neighbours,
  neighbours,
  queryHeights,
  type Sites,
  site,
  sites,
  unit,
} from "./maplibre-sites.ts";
import type { Paths } from "./maplibre-woods.ts";
import * as models from "./models3d.ts";

// Exercise the hooks together, including the actual clipping and feature objects in the
// installed worker. As in maplibre-label-direction.test.ts, keep its globals isolated.
const code = roofWorker(readFileSync(WORKER_FILE, "utf8"));
const [, bucket] = /\x60FillExtrusionBucket\x60,([\w$]+)/.exec(code) ?? [];
const [, slice] =
  /function ([\w$]+)\([\w$,]+\)\{let\{extent:[\w$]+\}=[\w$]+,[\w$]+=2\*\*/.exec(code) ?? [];
const script = code.replace(/\bexport ?\{[^{}]*\};/, "");
const [addFeature, sliceTile, contexts, shapes] = runInNewContext(
  `${script}\nowmModels=models;[${bucket}.prototype.addFeature, ${slice},owmContexts,owmShapes]`,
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

function rectangle(x: number, y: number, right: number, bottom: number) {
  return building([
    [x, y],
    [right, y],
    [right, bottom],
    [x, bottom],
    [x, y],
  ]);
}

function draw(
  feature: ReturnType<typeof building> & { properties: { height?: number } } = building(),
  at = tile,
  {
    id = "owm-buildings-3d",
    nearby,
    paths,
    parent,
  }: { id?: string; nearby?: Neighbours | undefined; paths?: Paths; parent?: Sites } = {},
) {
  const vertices: { x: number; y: number; nx: number; nz: number; seed: number }[] = [];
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
      emplaceBack: (x: number, y: number, nx: number, _ny: number, nz: number, seed: number) =>
        vertices.push({ x, y, nx, nz, seed }),
    },
    indexArray: { emplaceBack: (...indices: number[]) => faces.push(indices) },
    segments: { prepareSegment: () => segment },
    centroidVertexArray: { emplaceBack() {} },
    programConfigurations: { populatePaintArrays() {} },
  };
  const info: { owmHeights?: Uint8Array; owmBorderHeights?: Record<number, number> } = {};
  const heights = new Uint8Array(1);
  contexts.set(
    layer,
    parent
      ? models.prepare(layer, [{ feature }], {}, info, at, parent, shapes)
      : {
          nearby,
          heights,
          transport: paths && { ...paths, terrain: true },
          ...(id === "owm-canopy" && { paths: paths ?? {} }),
        },
  );
  addFeature.call(layer, { ...feature, index: 0 }, feature.loadGeometry(), 0, at);
  expect(segment).toEqual({ vertexLength: vertices.length, primitiveLength: faces.length });
  return {
    fallback,
    vertices,
    faces,
    height: (info.owmHeights ?? heights)[0],
    borders: info.owmBorderHeights,
  };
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

test("a terrace keeps one ridge across the cut, even on the side without its neighbour", () => {
  const across = (x: number, start: number, end: number, column: number) => {
    const child = { z: 20, x: tile.x * 32 + column, y: tile.y * 32 };
    const parent = sites();
    const layer = sliceTile(
      {
        extent: 8192,
        name: "buildings",
        length: 2,
        feature: (i: number) =>
          i ? rectangle(x, start, x + 68, end) : rectangle(220, 60, 288, 190),
      },
      tile,
      child,
      parent,
    );
    expect(layer.length).toBe(column ? 2 : 1);
    const features = Array.from({ length: layer.length }, (_, i) => ({
      feature: layer.feature(i),
    }));
    const nearby = neighbours(features, undefined, parent, shapes, child);
    const roof = draw(layer.feature(0), child, { nearby });
    return roof.vertices
      .filter((v) => (-v.nz & 16383) === 6)
      .map((v) => [(v.x + column * 8192) / 32, v.y / 32]);
  };
  for (const column of [0, 1]) {
    // Both an exact wall and a stepped frontage join the row.
    for (const start of [60, 75])
      expect(across(288, start, start + 130, column)).toEqual([
        [288, 125],
        [220, 125],
      ]);
    // A gap and a short abutting outbuilding do not turn the ridge.
    expect(across(297, 60, 190, column)).toEqual([
      [254, 60],
      [254, 190],
    ]);
    expect(across(288, 60, 102, column)).toEqual([
      [254, 60],
      [254, 190],
    ]);
  }
});

test("a corner on a tile edge has just one roof and no default-height buffer wall", () => {
  // A row of kiosks in Reutlingen. At z20 the western corner of the first
  // one lands exactly on a cut. Rotate it to cover all four neighbours.
  let shape: [number, number][] = [
    [1024, 3086],
    [1060, 3082],
    [1072, 3136],
    [1034, 3142],
    [1024, 3086],
  ];
  let x = 4,
    y = 12,
    dx = -1,
    dy = 0;
  for (let i = 0; i < 4; i++) {
    const source = { extent: 8192, name: "buildings", length: 1, feature: () => building(shape) };
    const part = (u: number, v: number) => {
      const child = { z: 20, x: tile.x * 32 + u, y: tile.y * 32 + v };
      return draw(sliceTile(source, tile, child).feature(0), child);
    };
    const owner = part(x, y);
    expect(owner.vertices.length).toBeGreaterThan(0);
    expect(owner.height).toBeGreaterThan(0);
    expect(part(x + dx, y + dy)).toMatchObject({ fallback: false, vertices: [] });
    shape = shape.map(([u, v]) => [8192 - v, u]);
    [x, y, dx, dy] = [31 - y, x, -dy, dx];
  }
});

test("a rail junction shares each bend but never connects independent ways", () => {
  const junction = {
    ...building(),
    type: 2,
    properties: { kind: "rail", kind_detail: "rail" },
    loadGeometry: () => [
      [new Point(30, 500), new Point(1400, 600), new Point(2100, 700)],
      [new Point(30, 1500), new Point(2100, 1500)],
    ],
  };
  const tracks = (z: number) =>
    draw(
      junction,
      { z, x: tile.x * 2 ** (z - 15), y: tile.y * 2 ** (z - 15) },
      { id: "owm-transport-3d" },
    );
  const near = tracks(19);
  expect(near.vertices).toHaveLength(5 * 12);
  expect(near.faces).toHaveLength(3 * 11 * 2);
  expect(near.faces.every((face) => Math.max(...face) < 36 || Math.min(...face) >= 36)).toBe(true);
  expect(Math.max(...near.vertices.map((v) => v.nx))).toBe(31);
  expect(tracks(16).vertices).toHaveLength(5 * 4);

  // Two branches can also arrive as a single folded LineString.
  junction.loadGeometry = () => [[new Point(30, 500), new Point(2100, 500), new Point(30, 550)]];
  const fork = tracks(19);
  for (const i of [12, 24]) {
    const a = fork.vertices[i],
      b = fork.vertices[i + 11];
    if (!a || !b) throw new Error("Missing track end");
    expect(Math.hypot(a.x - b.x, a.y - b.y) * unit({ ...tile, z: 19, y: tile.y * 16 })).toBeCloseTo(
      3.64,
      1,
    );
  }
  expect(fork.faces.every((face) => Math.max(...face) < 24 || Math.min(...face) >= 24)).toBe(true);
});

const stationTile = { z: 17, x: tile.x * 4, y: tile.y * 4 };

test("overlapping decks share outer guards, distinct and crossing spans keep their own", () => {
  const point = (x: number, y: number) =>
    new Point(4000 + x / unit(stationTile), 4000 + y / unit(stationTile));
  const span = (kind: string, a: Point, b: Point) => ({
    ...building(),
    type: 2,
    properties: { kind, is_bridge: true },
    loadGeometry: () => [[a, b]],
  });
  const road = span("minor_road", point(0, 0), point(8, 0));
  const guards = (a: Point, b: Point) => {
    const path = span("path", a, b);
    const paths = { roads: { length: 2, extent: 8192, feature: (i: number) => (i ? road : path) } };
    return [road, path].map(
      (feature) => draw(feature, stationTile, { id: "owm-transport-3d", paths }).faces.length / 4,
    );
  };
  expect(guards(point(8, 3), point(0, 3))).toEqual([1, 1]);
  expect(guards(point(0, 5), point(8, 5))).toEqual([2, 2]);
  expect(guards(point(4, -4), point(4, 4))).toEqual([2, 2]);
  expect(guards(point(3, 3), point(5, 3))[0]).toBe(2);
});

function stationLayers(local: Sites) {
  return (
    name: string,
    features: (ReturnType<typeof building> & { properties: { height?: number } })[],
  ) =>
    sliceTile(
      { name, extent: 8192, length: features.length, feature: (i: number) => features[i] },
      tile,
      stationTile,
      local,
    );
}

test("only parallel tracks on a bridge rise onto the building they follow", () => {
  function crossing(parallel: boolean, bridge: boolean) {
    const local = sites();
    const slice = stationLayers(local);
    const tracks = slice(
      "roads",
      [440, 494].map((y) => ({
        ...building(
          parallel
            ? [
                [120, y],
                [1720, y],
              ]
            : [
                [y, 120],
                [y, 1720],
              ],
        ),
        type: 2,
        properties: { kind: "rail", kind_detail: "rail", is_bridge: bridge },
      })),
    );
    slice("buildings", [rectangle(250, 400, 1590, 535)]);
    if (parallel && bridge) {
      const strip = rectangle(330, 448, 1350, 486);
      slice("landuse", [{ ...strip, properties: { kind: "platform" } }]);
      const canopy = slice("buildings", [strip]);
      const roof = draw(canopy.feature(0), stationTile, { parent: local });
      expect(Math.min(...roof.vertices.map((v) => v.nx))).toBe(800);
      expect(roof.height).toBe(119);
    }
    finishSites(local);
    const { vertices } = draw(tracks.feature(0), stationTile, {
      id: "owm-transport-3d",
      parent: local,
    });
    return Math.max(...vertices.map((v) => v.nx));
  }
  expect(crossing(true, true)).toBeGreaterThan(800);
  expect(crossing(false, true)).toBeLessThan(200);
  expect(crossing(true, false)).toBe(15);
});

test("canopy posts follow the bend of a platform, but not a building cutting across it", () => {
  const shelter = (bend: number) => {
    const local = sites();
    const slice = stationLayers(local);
    const strip = (rise: number, half: number) =>
      building([
        [150, 1000 - half],
        [650, 1000 - rise - half],
        [1330, 1000 - rise - half],
        [1830, 1000 - half],
        [1830, 1000 + half],
        [1330, 1000 - rise + half],
        [650, 1000 - rise + half],
        [150, 1000 + half],
        [150, 1000 - half],
      ]);
    slice("landuse", [{ ...strip(bend, 42), properties: { kind: "platform" } }]);
    const roof = slice("buildings", [strip(150, 22)]);
    const { vertices } = draw(roof.feature(0), stationTile, { parent: local });
    return vertices.filter((v) => v.nx === 0 && v.nz === 512 + 64 * 8 + 27);
  };
  const feet = shelter(150);
  expect(feet.length).toBeGreaterThan(60);
  for (const p of feet) {
    const along = Math.max(0, 650 - p.x / 4, p.x / 4 - 1330);
    expect(Math.abs(p.y / 4 - (850 + 0.3 * along))).toBeLessThan(3);
  }
  expect(shelter(-150)).toHaveLength(0);
});

test("a train hall spans surface platforms, tunnel platforms stay underground", () => {
  function render(tunnel: boolean) {
    const local = sites();
    const slice = stationLayers(local);
    const platforms = slice(
      "landuse",
      [800, 960].map((y) => ({
        ...rectangle(120, y, 1750, y + 60),
        properties: { kind: "platform" },
      })),
    );
    slice(
      "roads",
      [780, 1040].map((y) => ({
        ...building([
          [100, y],
          [1790, y],
        ]),
        type: 2,
        properties: { kind: "rail", kind_detail: "rail", is_tunnel: tunnel },
      })),
    );
    const outline = slice("buildings", [
      {
        ...rectangle(130, 740, 1640, 1080),
        properties: { kind: "building", height: 22 },
      },
    ]);
    return {
      hall: draw(outline.feature(0), stationTile, { parent: local }),
      deck: draw(platforms.feature(0), stationTile, { id: "owm-canopy", parent: local }),
    };
  }
  const visible = render(false);
  expect(visible.hall.fallback).toBe(false);
  expect(Math.max(...visible.hall.vertices.map((v) => v.nx))).toBe(2200);
  expect(visible.deck.fallback).toBe(true); // Use the ordinary polygon for the slab.
  expect(visible.deck.vertices).toHaveLength(4); // One strip along the side facing the rail.
  const metro = render(true);
  expect(metro.deck).toMatchObject({ fallback: false, vertices: [] });
  expect(metro.hall.fallback).toBe(true);
});

test("a service building on the water keeps its height when a source tile cuts off a corner", () => {
  // The same mapped outline in the two tiles on the harbour in Friedrichshafen.
  const afloat = sites();
  afloat.water = [
    {
      factor: 1,
      rings: rectangle(-128, -128, 8320, 8320).loadGeometry(),
    },
  ];
  for (const [row, shape] of [
    [
      11437,
      [
        [1849, 4014],
        [1889, 4065],
        [1800, 4135],
        [1760, 4083],
        [1849, 4014],
      ],
    ],
    [
      11438,
      [
        [1863, -64],
        [1889, -31],
        [1800, 39],
        [1760, -13],
        [1825, -64],
        [1863, -64],
      ],
    ],
  ] as const) {
    const buildingOnWater = building(shape.map(([x, y]) => [x * 2, y * 2]));
    const at = { ...tile, y: row };
    const result = draw(buildingOnWater, at, { parent: afloat });
    expect(result.height).toBe(50);
    expect(draw(buildingOnWater, at).height).not.toBe(50);
  }
});

test("a tapered hull requires water along both sides and at the bow", () => {
  const parent = sites();
  const hull = building([
    [1000, 1000],
    [1140, 1000],
    [1210, 1030],
    [1140, 1060],
    [1000, 1060],
    [1000, 1000],
  ]);
  parent.water = [{ factor: 1, rings: rectangle(0, 0, 1800, 1800).loadGeometry() }];
  expect(draw(hull, tile, { parent }).height).toBe(32);
  expect(draw(rectangle(1000, 1000, 1210, 1060), tile, { parent }).height).toBe(50);
  parent.water = [{ factor: 1, rings: rectangle(0, 0, 1190, 1800).loadGeometry() }];
  expect(draw(hull, tile, { parent }).height).not.toBe(32);
});

test("a school campus distinguishes a classroom wing from a rural shed", () => {
  const parent = { ...sites(), buildings: 70, numbers: 21 };
  const wing = rectangle(1000, 1000, 1390, 1180);
  const rural = draw(wing, tile, { parent });
  expect(rural.vertices.some((v) => (-v.nz & 8) !== 0)).toBe(true);
  parent.schools = [{ rings: rectangle(500, 500, 2000, 2000).loadGeometry(), factor: 1 }];
  const school = draw(wing, tile, { parent });
  expect(school.height).toBe(85);
  expect(school.vertices.some((v) => v.nz === -4225)).toBe(true);
  parent.schools[0]?.rings.push(...rectangle(800, 800, 1600, 1300).loadGeometry());
  expect(draw(wing, tile, { parent }).height).toBe(rural.height);
});

test("only the building following a large pitch slopes down to the field, including on a cut", () => {
  const arena = rectangle(1000, 1000, 2500, 2040);
  const [outside = []] = arena.loadGeometry();
  const [field = []] = rectangle(1200, 1200, 2300, 1840).loadGeometry();
  const rings = [outside, field.slice().reverse()];
  const match = stands(tile, arena, rings, undefined, [{ ring: field, factor: 1 }]);
  expect(match?.(1200, 1500)).toBe(6144);
  expect(match?.(1000, 1500)).toBe(6399);
  const tall = { properties: { kind: "building", height: 24 } };
  const measured = stands(tile, tall, rings, undefined, [{ ring: field, factor: 1 }]);
  // Even the corners of this narrow stand are less than 48 m from the pitch.
  expect(measured?.(1000, 1000)).toBe(6399);
  const cut = rectangle(1050, 1240, 1150, 1590).loadGeometry();
  const partial = stands(tile, arena, cut, { ring: outside, rings, factor: 1 }, [
    { ring: field, factor: 1 },
  ]);
  expect(partial?.(1120, 1300)).toBe(match?.(1120, 1300));
  const [small = []] = rectangle(1310, 1290, 1920, 1660).loadGeometry();
  expect(stands(tile, arena, rings, undefined, [{ ring: small, factor: 1 }])).toBeUndefined();
  expect(stands(tile, arena, rings, undefined, [])).toBeUndefined();
});

test("a tennis net fits the full court and a conflicting sport rules it out", () => {
  const child = { z: 18, x: tile.x * 8, y: tile.y * 8 };
  const u = unit(child);
  const x = 1000 + Math.round(23.77 / u),
    y = 1000 + Math.round(10.97 / u);
  const court = {
    ...rectangle(1000, 1000, x, y),
    properties: { kind: "pitch" },
  };
  const local = sites();
  const surface = () => draw(court, child, { id: "owm-canopy", parent: local });
  const net = surface();
  expect(net.fallback).toBe(false);
  expect(net.faces).toHaveLength(10);
  expect(net.vertices.map((v) => v.nx)).toContain(115);
  local.sports = [{ x: 1100, y: 1100, sport: "basketball" }];
  expect(surface().vertices).toHaveLength(0);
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
  expect(draw(rectangle(-128, 600, 60, 685)).fallback).toBe(true);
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
  const { vertices, faces } = draw(forest, parent, { id: "owm-canopy" });
  // One quad per cell in the 32×32 tile, except the 16×16 clearing.
  expect(faces).toHaveLength((32 * 32 - 16 * 16) * 2);
  expect(vertices.some((v) => v.x >= 2048 && v.x < 6144 && v.y >= 2048 && v.y < 6144)).toBe(false);
  const child = { z: 17, x: 2 * parent.x + 1, y: 2 * parent.y };
  const part = sliceTile(
    { extent: 8192, name: "landuse", length: 1, feature: () => forest },
    parent,
    child,
  ).feature(0);
  expect(draw(part, child, { id: "owm-canopy" }).vertices).toEqual(
    vertices
      .filter((v) => v.x >= 4096 && v.y < 4096)
      .map((v) => ({ ...v, x: v.x * 2 - 8192, y: v.y * 2, nx: v.nx * 2 })),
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
  const { vertices } = draw(scrub, { ...tile, z: 16 }, { id: "owm-canopy", paths: { roads } });
  expect(vertices.some((v) => Math.abs(v.y - 2048) < 60)).toBe(false);
  expect(vertices.some((v) => Math.abs(v.y - 4096) < 60 && v.nz < 0)).toBe(true);
});

test("a small outbuilding gets a gate and a lower roof without overriding measured height", () => {
  const shed = rectangle(70, 70, 128, 110);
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

test("a café stays part of the terrace when a shared wall lies beyond the tile edge", () => {
  const child = { z: 20, x: tile.x * 32, y: tile.y * 32 };
  const counter = (gap: number) => {
    const next = 288 + gap;
    const parent = sites();
    parent.shops = [new Point(240 * 32, 90 * 32)];
    const source = {
      name: "buildings",
      extent: 8192,
      length: 2,
      feature: (i: number) =>
        i ? rectangle(next, 70, next + 58, 110) : rectangle(230, 70, 288, 110),
    };
    const part = sliceTile(source, tile, child, parent);
    expect(part.length).toBe(1);
    return draw(part.feature(0), child, { parent: finishSites(parent) }).height;
  };
  expect(counter(20)).toBe(31);
  expect(counter(0)).not.toBe(31);
});

test("a narrow bay follows the house only when the long wall meets it", () => {
  const block = { ...building(), properties: { kind: "building", height: 14 } };
  const parent = { ...sites(), buildings: 40, measured: 20, total: 240 };
  const area = neighbours([{ feature: block }], undefined, parent, new WeakMap(), tile);
  const top = (dx: number, dy: number) =>
    draw(rectangle(4060, 1080, 4060 + dx, 1080 + dy), tile, { nearby: area }).height;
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
  const { vertices, height } = draw(part, child, { nearby: area });
  expect(vertices.length).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(80);

  // In the other child the address itself is visible. Its label belongs on
  // this roof even though the tile clips off most of the building.
  const other = { ...child, x: child.x + 1 };
  const side = sites();
  const next = sliceTile(source, tile, other, side);
  draw(next.feature(0), other, { nearby: neighbours([], undefined, side, new WeakMap(), other) });
  expect(next.feature(1).properties.owmHeight).toBeCloseTo((height ?? 0) / 10, 0);
});

test("numbers follow tall and courtyard blocks even when no roof is fitted", () => {
  const block = rectangle(1390, 1000, 5210, 6000);
  const court = rectangle(2000, 2000, 4000, 4000)
    .loadGeometry()
    .map((r) => r.reverse());
  const child = { z: 18, x: 8 * tile.x, y: 8 * tile.y };
  const parent = sites();
  for (const x of [1400, 3000, 5200])
    parent.addresses.push({ x, y: 3000, label: { kind: "address" } });
  parent.numbers = parent.addresses.length;
  const top = () => parent.addresses.map((p) => p.label?.owmHeight);
  const nearby = neighbours([], undefined, parent, new WeakMap(), child);
  const tower = (x: number, kind = "building") =>
    draw({ ...rectangle(x, 1000, x + 1200, 6000), properties: { kind, height: 25 } }, child, {
      nearby,
    });
  // An entrance within the doorstep tolerance of two roofs belongs
  // to the one containing the point, in either draw order.
  tower(190);
  draw({ ...block, loadGeometry: () => [...block.loadGeometry(), ...court] }, child, { nearby });
  tower(5210);
  expect(top()).toEqual([8, undefined, 8]);
  tower(2400, "building_part");
  expect(top()).toEqual([8, 25, 8]);
  // Only the broad stack of floors continues the tower. A skywalk
  // and a narrow shaft above the same footprint stay unoccupied.
  const upper = (height: number, width: number) => {
    const properties = { kind: "building_part", height, min_height: 25 };
    const part = rectangle(3000 - width / 2, 1000, 3000 + width / 2, 6000);
    draw({ ...part, properties }, child, { nearby });
  };
  upper(29, 1800);
  upper(56, 400);
  upper(35, 3600);
  expect(top()[1]).toBe(25);
  // A second wide section directly above identifies the first as floors.
  const next = rectangle(1300, 1000, 4700, 6000).loadGeometry();
  site(
    parent,
    { kind: "building_part", min_height: 35, height: 55 },
    next[0]?.[0],
    8192,
    false,
    undefined,
    next,
  );
  upper(35, 3600);
  expect(top()[1]).toBe(35);
  upper(56, 1800);
  expect(top()[1]).toBe(56);
});

test("a cut block proposes a height for the shared id without raising just one half", () => {
  const parent = { ...sites(), measured: 20, total: 240, buildings: 25, numbers: 12 };
  parent.addresses.push({ x: 8110, y: 1100 });
  const source = { ...rectangle(8000, 1000, 8320, 1180), id: 14 };
  const { height, borders } = draw(source, tile, { parent });
  expect(height).toBe(0);
  expect(borders).toEqual({ 0: 14 });
  const layer = { feature: (_i: number) => ({ ...source }) };
  queryHeights(layer, new Uint8Array(1), undefined, borders);
  expect(layer.feature(0)).toHaveProperty("owmBorderHeight", 14);
  expect(layer.feature(0).properties).not.toHaveProperty("owmHeight");
  const measured = { ...source, properties: { kind: "building", height: 6 } };
  expect(draw(measured, tile, { parent }).borders).toEqual({});
  parent.addresses.length = 0;
  expect(draw(source, tile, { parent }).borders).toEqual({});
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
    draw(f, tile, { nearby: area }).vertices.filter((v) => (-v.nz & 512) !== 0);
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

test("opposed transepts share a peak and cover the cross exactly once", () => {
  const parent = sites();
  parent.churches.push(new Point(1450, 1500));
  const church = (offset: number) =>
    draw(
      {
        ...building([
          [1040, 1426],
          [1365, 1426],
          [1365, 1345],
          [1535, 1345],
          [1535, 1426],
          [1680, 1426],
          [1680, 1574],
          [1535 - offset, 1574],
          [1535 - offset, 1655],
          [1365 - offset, 1655],
          [1365 - offset, 1574],
          [1040, 1574],
          [1040, 1426],
        ]),
        properties: { kind: "building", height: 23 },
      },
      tile,
      { parent },
    );
  const result = church(0);
  const peaks = (model: typeof result) =>
    model.vertices.filter(
      (v) => v.nz === -18 && v.seed >> 10 === 31 && v.x === 1450 && v.y === 1500,
    );
  expect(peaks(result)).toHaveLength(8);
  let twiceArea = 0;
  for (const [i, j, k] of result.faces) {
    const [a, b, c] = [i, j, k].map((n) => (n == null ? undefined : result.vertices[n]));
    if (!a || !b || !c) throw new Error("Missing roof vertex");
    if (a.nz !== -18) continue;
    const area = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
    expect(area).toBeGreaterThan(0);
    twiceArea += area;
  }
  expect(twiceArea / 2).toBe(640 * 148 + 170 * (310 - 148));
  expect(peaks(church(170))).toHaveLength(0);
});

test("a buttressed nave ends at the square tower, never at an ordinary porch", () => {
  const parent = sites();
  parent.churches.push(new Point(1200, 1100));
  // The longest unbroken wall is the gable end. Split both side walls.
  const wall = Array.from({ length: 4 }, (_, i) => 1000 + i * 80).flatMap(
    (x) =>
      [
        [x, 1000],
        [x, 980],
        [x + 18, 980],
        [x + 18, 1000],
      ] as const,
  );
  const church = (end: number) =>
    building([
      ...wall,
      [1320, 1000],
      [1320, 1200],
      ...wall
        .slice()
        .reverse()
        .map(([x, y]) => [x, 2200 - y] as const),
      [1000, 1150],
      [end, 1150],
      [end, 1050],
      [1000, 1050],
      [1000, 1000],
    ]);
  const nave = church(900);
  const { vertices, height } = draw(nave, tile, { parent });
  const tower = vertices.filter((v) => (-v.nz & 512) !== 0);
  expect(height).toBeGreaterThan(200);
  expect(tower.some((v) => v.x === 950 && v.y === 1100 && v.seed >> 10 === 31)).toBe(true);
  expect(
    vertices.filter((v) => (-v.nz & 7) === 2 && !(-v.nz & 512)).every((v) => v.x >= 1000),
  ).toBe(true);
  for (const other of [
    church(970),
    { ...nave, id: 3 },
    { ...nave, properties: { kind: "building", height: 5 } },
  ]) {
    const roof = draw(other, tile, { parent });
    expect(roof.vertices.some((v) => (-v.nz & 512) !== 0)).toBe(false);
  }
});

test("round off a raised circular roof only when it carries no further storey", () => {
  const radius = 15 / unit(tile);
  const circle = building(
    Array.from({ length: 25 }, (_, i) => {
      const t = (i * Math.PI) / 12;
      return [
        2000 + Math.round(radius * Math.cos(t)),
        2000 + Math.round(radius * Math.sin(t)),
      ] as const;
    }),
  );
  const drum = { ...circle, properties: { kind: "building_part", min_height: 25, height: 42 } };
  const parent = sites();
  const cap = draw(drum, tile, { parent });
  expect(cap.vertices.some((v) => (-v.nz & 1024) !== 0 && v.seed >> 10 === 31)).toBe(true);
  const shaft = rectangle(1970, 1970, 2030, 2030).loadGeometry();
  for (const base of [42, 0]) {
    const stack = sites();
    const part = { kind: "building_part", min_height: base, height: 66 };
    site(stack, part, shaft[0]?.[0], 8192, false, undefined, shaft);
    expect(draw(drum, tile, { parent: stack }).fallback).toBe(true);
  }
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
      id: church.id,
      type: 1,
      extent: 4096,
      properties: { kind: "place_of_worship", kind_detail },
      loadGeometry: () => [[new Point(2070, 520)]],
    }),
  });
  const place = (faith: string, feature = church) =>
    neighbours([{ feature }], poi(faith), undefined, new WeakMap(), tile);
  const { vertices } = draw(tower, tile, { nearby: place("christian") });
  const peak = vertices.filter((v) => (-v.nz & 7) === 3);
  expect(peak).toHaveLength(4);
  expect(peak.every((v) => v.nz === -27 && v.x === 4055 && v.y === 1035)).toBe(true);
  const separate = { ...tower, properties: { kind: "building", height: 56 } };
  expect(
    draw(separate, tile, { nearby: place("christian") }).vertices.some((v) => v.nz === -27),
  ).toBe(true);
  expect(draw(tower, tile, { nearby: place("muslim") }).fallback).toBe(true);
  // The tower can be on the other side of a source-tile boundary from the POI.
  const across = (id: number) =>
    neighbours([{ feature: church }], undefined, undefined, new WeakMap(), tile, undefined, [id]);
  expect(place("christian")?.churchIds).toEqual([church.id]);
  expect(draw(tower, tile, { nearby: across(church.id) }).vertices).toEqual(vertices);
  expect(draw(tower, tile, { nearby: across(8) }).fallback).toBe(true);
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
  expect(draw(tower, tile, { nearby: place("christian", court) }).fallback).toBe(true);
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

test("roofs and garden trees keep the same survey across zooms, even with a coarse tile loaded", () => {
  let ready = false;
  const texture = { bind() {} };
  const imagery = { getTile: (z: unknown) => (z === 17 && !ready ? undefined : { texture }) };
  const map = { getLayer: () => true, style: { tileManagers: { "owm-imagery": imagery } } };
  const context = { gl: {} as WebGL2RenderingContext, activeTexture: { set() {} } };
  const photo = (id: string, z: number) =>
    roofColour({ map }, { id }, context, { canonical: { z }, scaledTo: (level) => level });
  for (const id of ["owm-buildings-3d", "owm-canopy"]) {
    ready = false;
    expect(photo(id, 18)).toBeUndefined();
    ready = true;
    expect(photo(id, 16)).toBeUndefined();
    expect(photo(id, 17)).toEqual(["#define OWM_PHOTO 131072."]);
    expect(photo(id, 18)).toEqual(photo(id, 17));
  }
});

test("a roof crossing the imagery boundary keeps its geometry in both photo tiles", () => {
  const across = (x: number) => {
    const child = { z: 17, x: tile.x * 4 + x, y: tile.y * 4 };
    const layer = sliceTile(
      {
        extent: 8192,
        name: "buildings",
        length: 1,
        feature: () => rectangle(1960, 120, 2120, 220),
      },
      tile,
      child,
      sites(),
    );
    return draw(layer.feature(0), child).vertices.map((v) => v.nz);
  };
  for (const x of [0, 1]) {
    const codes = across(x);
    expect(codes).toContain(-6);
    expect(codes.every((code) => code > -16384)).toBe(true);
  }
});

test("the two halves of a flat block sample the same roof covering, outside the courtyard", () => {
  const child = { z: 18, x: tile.x * 8, y: tile.y * 8 };
  const block = (dx: number) => rectangle(6400 - dx, 800, 9904 - dx, 3200).loadGeometry();
  const sample = covering(child, block(0), 1);
  if (!sample) throw new Error("Missing roof covering");
  expect(covering({ ...child, x: child.x + 1 }, block(8192), 1)).toEqual(sample);
  expect(sample).toMatchObject({ x: 1019, y: 124 });
  const courtyard = rectangle(7904, 880, 8400, 2400).loadGeometry();
  expect(covering(child, [...block(0), ...courtyard], 1)).toBe(false);
  const data = new Int16Array([0, 0, 1, 80, 0, 7, 0, 0, 1, 0, 16384, 0]);
  mark({ int16: data, length: 2 }, 0, sample);
  expect([...data]).toEqual([0, 0, 1, 80, 0, 7, 0, 0, 2039, 124, 16384, -sample.code]);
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
  expect(vertices.every((v) => v.nz <= -16384)).toBe(true);
  expect(vertices.some((v) => (-v.nz & 16383) === 67)).toBe(true);
  let area = 0;
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    if (!a || !b || !c) throw new Error("Missing roof vertex");
    if ((-a.nz & 16383) === 65) continue;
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
    draw({ ...lawn, properties: { kind } }, { ...tile, z: 17 }, { id: "owm-canopy", paths: mask })
      .vertices;
  const park = drawLand("park");
  expect(park.length).toBeGreaterThan(0);
  expect(park.every((v) => v.x > 4096 && v.nz >= 399)).toBe(true);
  expect(drawLand("residential")).toHaveLength(0);
});
