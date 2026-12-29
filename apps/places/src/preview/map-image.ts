import { encodeIndexedPng } from "../png.ts";
import { drawText, type Font, textWidth } from "./glyphs.ts";
import { decodeTile, type Feature, type Layer } from "./mvt.ts";
import { quantize } from "./quantize.ts";
import { Canvas, hex, type Point } from "./raster.ts";

/**
 * The map image of a place's link preview (what messengers show above a shared link): our
 * basemap around the place, drawn from the Protomaps tiles in the colours of the web app's
 * light style (apps/web/src/map/basemap, WARM_LIGHT), with the app's red pin and the place's
 * name, and the OpenStreetMap credit. A simplified copy of the style: ground, water,
 * buildings, roads and paths; no POIs, no other labels.
 */

/** The tiles' archive, as `PmTiles` reads it. */
export interface TileSource {
  tile(z: number, x: number, y: number): Promise<Uint8Array | undefined>;
  readonly header: { maxZoom: number };
}

/** 1.91 : 1, the shape Facebook, WhatsApp and others crop large previews to. */
export const IMAGE_WIDTH = 1200;
export const IMAGE_HEIGHT = 630;
/** Device pixels per CSS pixel: the style's widths are in CSS pixels. */
const RATIO = 2;
export const MIN_ZOOM = 12;
export const MAX_ZOOM = 18;

/** The colours of WARM_LIGHT (apps/web/src/map/basemap/palette.ts) the image uses. */
export const COLORS = {
  earth: "#f3eee4",
  farmland: "#eef0d6",
  green: {
    park: "#d3e8b5",
    forest: "#c2dba3",
    grass: "#dcebc2",
    scrub: "#d5e3b6",
    cemetery: "#d2e0c3",
    garden: "#dbe9c6",
  },
  area: {
    residential: "#ece6da",
    commercial: "#f1e2dd",
    industrial: "#e6e0e3",
    hospital: "#f6e0de",
    school: "#f2ead2",
    pitch: "#cbe5bd",
    pitchOutline: "#a9cf98",
    sand: "#f5e6bf",
    rock: "#e3dccd",
    wetland: "#d3e6dc",
    military: "#f0ded6",
    pedestrian: "#f8f5ef",
    platform: "#e4dfd6",
    aerodrome: "#e8e5ec",
    runway: "#d3d0da",
    parking: "#ebe7e0",
  },
  water: "#a7d3e7",
  waterLine: "#8fc6df",
  building: "#e2dace",
  buildingOutline: "#c9bdab",
  road: {
    motorway: "#f8c08c",
    trunk: "#fbcf9b",
    primary: "#fde0a3",
    secondary: "#fff0b6",
    tertiary: "#ffffff",
    minor: "#ffffff",
    service: "#fdfcf9",
    pedestrian: "#f6f2ea",
    casing: "#d6ccbb",
    casingMajor: {
      motorway: "#d58a4f",
      trunk: "#d69a5c",
      primary: "#d5ab68",
      secondary: "#d2bc7a",
    },
    tunnel: "#f6f1e8",
    bridgeCasing: "#9f9585",
  },
  path: {
    foot: "#b0806a",
    cycle: "#4a78c9",
    track: "#a2835a",
    steps: "#9a6b55",
    bridle: "#6a9a4c",
  },
  rail: "#9d978d",
  label: { halo: "#fffbf3", place: "#2c2721" },
};

/** The pin's red and the app's pin shape (apps/web/src/styles.css `.marker.pin`). */
const PIN = "#dc2626";

const CLASSES = [
  "service",
  "minor",
  "tertiary",
  "secondary",
  "primary",
  "trunk",
  "motorway",
] as const;
type RoadClass = (typeof CLASSES)[number];

/** layers.ts WIDTHS: fill width per class at zooms 6, 10, 13, 15, 18. */
const WIDTHS: Record<RoadClass, [number, number, number, number, number]> = {
  motorway: [1.2, 1.9, 3.2, 6.5, 19],
  trunk: [0.9, 1.6, 2.8, 6, 17],
  primary: [0.5, 1.3, 2.6, 5.5, 16],
  secondary: [0, 0.9, 2.2, 5, 15],
  tertiary: [0, 0.5, 1.7, 4.5, 14],
  minor: [0, 0, 0.9, 3.2, 12],
  service: [0, 0, 0.4, 1.4, 6.5],
};
const WIDTH_ZOOMS = [6, 10, 13, 15, 18];

const SERVICE_PATHS = ["driveway", "parking_aisle", "emergency", "emergency_access"];

function roadClass(detail: string): RoadClass {
  const base = detail.replace(/_link$/, "");
  if ((CLASSES as readonly string[]).includes(base) && base !== "minor" && base !== "service")
    return base as RoadClass;
  if (base === "service" || SERVICE_PATHS.includes(base)) return "service";
  return "minor";
}

/** MapLibre's exponential interpolation (base 1.6, as the style's `width`). */
export function interpolate(z: number, stops: number[], values: number[], base = 1.6): number {
  if (z <= (stops[0] as number)) return values[0] as number;
  for (let i = 1; i < stops.length; i++) {
    const z1 = stops[i] as number;
    if (z <= z1) {
      const z0 = stops[i - 1] as number;
      const t =
        base === 1 ? (z - z0) / (z1 - z0) : (base ** (z - z0) - 1) / (base ** (z1 - z0) - 1);
      return (values[i - 1] as number) + ((values[i] as number) - (values[i - 1] as number)) * t;
    }
  }
  return values[values.length - 1] as number;
}

/** A road's fill width in CSS px at `z` (`extra`: the casing's added width, as roadWidth()). */
function roadWidth(cls: RoadClass, link: boolean, z: number, extra = 0): number {
  const values = WIDTHS[cls].map((w, i) => {
    const zz = WIDTH_ZOOMS[i] as number;
    return w * (link ? 0.6 : 1) + (extra && zz >= 12 ? extra * (zz >= 15 ? 1.4 : 1) : 0);
  });
  return interpolate(z, WIDTH_ZOOMS, values);
}

/** Web Mercator: lon/lat → world pixels at zoom 0 (a 512 px world, like MapLibre's). */
export function project(lon: number, lat: number): Point {
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * 512, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 512];
}

interface Placed {
  props: Feature["props"];
  /** In image pixels. */
  parts: Point[][];
}

/** MVT geometry types used by the drawing passes: lines (2) and polygons (3). */
type ByGeometry = { 2: Placed[]; 3: Placed[] };

/** The tiles that cover the image, decoded and moved into image pixels. */
async function loadFeatures(
  source: TileSource,
  lon: number,
  lat: number,
  zoom: number,
): Promise<Map<string, ByGeometry>> {
  const tz = Math.max(0, Math.min(source.header.maxZoom, Math.floor(zoom)));
  const scale = 2 ** zoom * RATIO;
  const [cx, cy] = project(lon, lat);
  const left = cx * scale - IMAGE_WIDTH / 2;
  const top = cy * scale - IMAGE_HEIGHT / 2;
  const tilePx = (512 / 2 ** tz) * scale;
  const n = 2 ** tz;
  const out = new Map<string, ByGeometry>();
  const want = new Set(["landuse", "water", "buildings", "roads"]);
  const jobs: Array<Promise<{ tx: number; ty: number; bytes: Uint8Array | undefined }>> = [];
  for (let ty = Math.floor(top / tilePx); ty <= Math.floor((top + IMAGE_HEIGHT) / tilePx); ty++)
    for (
      let tx = Math.floor(left / tilePx);
      tx <= Math.floor((left + IMAGE_WIDTH) / tilePx);
      tx++
    ) {
      if (ty < 0 || ty >= n) continue;
      const wx = ((tx % n) + n) % n;
      jobs.push(source.tile(tz, wx, ty).then((bytes) => ({ tx, ty, bytes })));
    }
  function place(layer: Layer, tx: number, ty: number) {
    const k = tilePx / layer.extent;
    const ox = tx * tilePx - left;
    const oy = ty * tilePx - top;
    let group = out.get(layer.name);
    if (!group) {
      group = { 2: [], 3: [] };
      out.set(layer.name, group);
    }
    for (const f of layer.features) {
      if (f.type !== 2 && f.type !== 3) continue;
      group[f.type].push({
        props: f.props,
        parts: f.geometry.map((line) => line.map(([x, y]) => [ox + x * k, oy + y * k] as Point)),
      });
    }
  }
  // Read in parallel, but always paint in tile order. Overlapping edges at tile
  // boundaries would otherwise depend on which disk read happened to finish first.
  for (const { tx, ty, bytes } of await Promise.all(jobs)) {
    if (bytes) for (const layer of decodeTile(bytes, want)) place(layer, tx, ty);
  }
  // the tiles' own order within a layer (sort_rank: e.g. bridges over roads)
  return out;
}

/** Landuse kinds by colour (layers.ts groundLayers, z ≥ 15). */
const LANDUSE: Array<[string[], string]> = [
  [["residential"], COLORS.area.residential],
  [["commercial", "retail"], COLORS.area.commercial],
  [["industrial", "railway", "quarry", "landfill"], COLORS.area.industrial],
  [["hospital"], COLORS.area.hospital],
  [["school", "university", "college", "kindergarten"], COLORS.area.school],
  [["military", "naval_base"], COLORS.area.military],
  [["farmland", "farmyard", "orchard", "vineyard"], COLORS.farmland],
  [
    [
      "park",
      "village_green",
      "recreation_ground",
      "golf_course",
      "dog_park",
      "zoo",
      "national_park",
    ],
    COLORS.green.park,
  ],
  [["forest", "wood"], COLORS.green.forest],
  [["grass", "grassland", "meadow"], COLORS.green.grass],
  [["scrub"], COLORS.green.scrub],
  [["cemetery"], COLORS.green.cemetery],
  [["garden", "allotments"], COLORS.green.garden],
  [["pitch", "playground", "track"], COLORS.area.pitch],
  [["sand", "beach"], COLORS.area.sand],
  [["bare_rock", "scree", "glacier"], COLORS.area.rock],
  [["wetland", "marsh", "swamp", "bog"], COLORS.area.wetland],
  [["aerodrome", "airfield"], COLORS.area.aerodrome],
  [["runway", "taxiway"], COLORS.area.runway],
  [["parking"], COLORS.area.parking],
];

const PATHS: Array<{ details: string[]; color: string; dash: number[]; width: number }> = [
  {
    details: ["footway", "path", "sidewalk", "crossing", "footpath", "corridor", "alley"],
    color: COLORS.path.foot,
    dash: [1.6, 1.1],
    width: 1,
  },
  { details: ["cycleway"], color: COLORS.path.cycle, dash: [2.2, 1], width: 1.1 },
  { details: ["track"], color: COLORS.path.track, dash: [3, 1.2], width: 1.3 },
  { details: ["steps"], color: COLORS.path.steps, dash: [0.5, 0.5], width: 2.4 },
  { details: ["bridleway"], color: COLORS.path.bridle, dash: [2, 1.2], width: 1.1 },
];

const PEDESTRIAN_AREAS = ["pedestrian", "platform", "dam"];
const STREETLIKE = ["pedestrian", "living_street", "busway"];

/**
 * What `drawMap` reads of the basemap's tiles, as MapLibre filters: the tiles we serve leave
 * out what no reader needs (apps/web/scripts/basemap-keep.ts). Something drawn that isn't in
 * here is missing in the pictures once the tiles are built again (preview.test.ts compares).
 */
export const PREVIEW_READS: Array<{
  layer: string;
  zooms: [number, number];
  filter: unknown;
  reads: string[];
}> = (() => {
  const kind = ["get", "kind"];
  const detail = ["coalesce", ["get", "kind_detail"], ""];
  const among = (value: unknown, list: string[]) => ["in", value, ["literal", list]];
  const type = (name: string) => ["==", ["geometry-type"], name];
  const roads = ["kind", "kind_detail", "is_tunnel", "is_bridge", "is_link"];
  const zooms: [number, number] = [MIN_ZOOM, MAX_ZOOM + 1];
  const paths = ["all", type("LineString"), among(kind, ["path", "other"])];
  return [
    {
      layer: "landuse",
      zooms,
      filter: [
        "all",
        type("Polygon"),
        among(kind, [...LANDUSE.flatMap(([kinds]) => kinds), ...PEDESTRIAN_AREAS, "pier"]),
      ],
      reads: ["kind"],
    },
    { layer: "water", zooms, filter: type("Polygon"), reads: [] },
    {
      layer: "water",
      zooms,
      filter: [
        "all",
        type("LineString"),
        among(kind, ["stream", "ditch", "drain", "river", "canal"]),
      ],
      reads: ["kind"],
    },
    {
      layer: "buildings",
      zooms,
      filter: ["all", type("Polygon"), among(kind, ["building", "building_part"])],
      reads: ["kind"],
    },
    {
      layer: "roads",
      zooms,
      filter: [
        "all",
        type("LineString"),
        [
          "any",
          among(kind, ["highway", "major_road", "minor_road", "rail"]),
          among(detail, ["runway", "taxiway"]),
        ],
      ],
      reads: roads,
    },
    {
      layer: "roads",
      zooms,
      filter: [...paths, among(detail, [...SERVICE_PATHS, ...STREETLIKE])],
      reads: roads,
    },
    {
      layer: "roads",
      zooms: [14, MAX_ZOOM + 1],
      filter: [...paths, among(detail, ["platform", ...PATHS.flatMap((p) => p.details)])],
      reads: roads,
    },
  ];
})();

const str = (v: unknown) => (typeof v === "string" ? v : "");

export interface MapImageOptions {
  lon: number;
  lat: number;
  zoom: number;
  /** The place's name, drawn beside the pin. */
  name?: string;
  /** The label font (the map's Noto Sans Medium); without it, no text. */
  font?: Font;
}

/** The image as RGBA pixels (IMAGE_WIDTH × IMAGE_HEIGHT). */
export async function drawMap(source: TileSource, o: MapImageOptions): Promise<Canvas> {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, o.zoom));
  const features = await loadFeatures(source, o.lon, o.lat, zoom);
  const canvas = new Canvas(IMAGE_WIDTH, IMAGE_HEIGHT, hex(COLORS.earth));
  const px = (cssPx: number) => cssPx * RATIO;
  const of = (layer: string, type: keyof ByGeometry, test: (f: Placed) => boolean) =>
    features.get(layer)?.[type].filter(test) ?? [];
  const kind = (f: Placed) => str(f.props.kind);
  const detail = (f: Placed) => str(f.props.kind_detail);
  const parts = (fs: Placed[]) => fs.flatMap((f) => f.parts);
  const tunnel = (f: Placed) => f.props.is_tunnel !== undefined;
  const bridge = (f: Placed) => f.props.is_bridge !== undefined;

  // ground
  for (const [kinds, color] of LANDUSE) {
    const fs = of("landuse", 3, (f) => kinds.includes(kind(f)));
    if (fs.length) canvas.fill(parts(fs), hex(color));
  }
  const pitches = of("landuse", 3, (f) => ["pitch", "playground", "track"].includes(kind(f)));
  if (pitches.length) canvas.stroke(parts(pitches), px(0.5), hex(COLORS.area.pitchOutline));
  // water
  canvas.fill(parts(features.get("water")?.[3] ?? []), hex(COLORS.water));
  const streams = of("water", 2, (f) => ["stream", "ditch", "drain"].includes(kind(f)));
  canvas.stroke(parts(streams), px(interpolate(zoom, [13, 18], [0.5, 3])), hex(COLORS.waterLine));
  const rivers = of("water", 2, (f) => ["river", "canal"].includes(kind(f)));
  canvas.stroke(
    parts(rivers),
    px(interpolate(zoom, [8, 12, 18], [0.6, 1.5, 8])),
    hex(COLORS.waterLine),
  );
  const pedestrianAreas = of("landuse", 3, (f) => PEDESTRIAN_AREAS.includes(kind(f)));
  canvas.fill(parts(pedestrianAreas), hex(COLORS.area.pedestrian));
  canvas.fill(parts(of("landuse", 3, (f) => kind(f) === "pier")), hex(COLORS.earth));

  // what counts as a street (layers.ts ROAD, STREETLIKE)
  const minor = (f: Placed) =>
    kind(f) === "minor_road" ||
    (["path", "other"].includes(kind(f)) && SERVICE_PATHS.includes(detail(f)));
  const road = (f: Placed) => ["highway", "major_road"].includes(kind(f)) || minor(f);
  const streetlike = (f: Placed) =>
    ["other", "path"].includes(kind(f)) && STREETLIKE.includes(detail(f));
  const cls = (f: Placed) => roadClass(detail(f));
  const link = (f: Placed) => f.props.is_link !== undefined;
  /** Roads by class and link, thin to wide: each its own width. */
  const byWidth = (fs: Placed[]) => {
    const groups = new Map<string, { cls: RoadClass; link: boolean; fs: Placed[] }>();
    for (const f of fs) {
      const key = `${CLASSES.indexOf(cls(f))}${link(f) ? "a" : "b"}`;
      const g = groups.get(key) ?? { cls: cls(f), link: link(f), fs: [] };
      g.fs.push(f);
      groups.set(key, g);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => g);
  };
  const fillColor = (c: RoadClass) => COLORS.road[c];
  const casingColor = (c: RoadClass) =>
    c === "motorway" || c === "trunk" || c === "primary" || c === "secondary"
      ? COLORS.road.casingMajor[c]
      : COLORS.road.casing;

  // tunnels: light, under the buildings
  for (const g of byWidth(of("roads", 2, (f) => tunnel(f) && road(f))))
    canvas.stroke(parts(g.fs), px(roadWidth(g.cls, g.link, zoom)), hex(COLORS.road.tunnel));
  // buildings
  const buildings = parts(
    of("buildings", 3, (f) => ["building", "building_part"].includes(kind(f))),
  );
  canvas.fill(buildings, hex(COLORS.building));
  canvas.stroke(buildings, 1, hex(COLORS.buildingOutline));
  // runways, platforms
  canvas.stroke(
    parts(of("roads", 2, (f) => detail(f) === "runway")),
    px(interpolate(zoom, [10, 13, 18], [1, 6, 60])),
    hex(COLORS.area.runway),
  );
  canvas.stroke(
    parts(of("roads", 2, (f) => detail(f) === "taxiway")),
    px(interpolate(zoom, [13, 18], [1, 15])),
    hex(COLORS.area.runway),
  );
  if (zoom >= 15)
    canvas.stroke(
      parts(of("roads", 2, (f) => !tunnel(f) && kind(f) === "other" && detail(f) === "platform")),
      px(interpolate(zoom, [15, 18], [2, 9])),
      hex(COLORS.area.platform),
    );
  // paths: dashed by type
  if (zoom >= 14)
    for (const path of PATHS) {
      const fs = of(
        "roads",
        2,
        (f) =>
          !tunnel(f) && ["path", "other"].includes(kind(f)) && path.details.includes(detail(f)),
      );
      const w = px(interpolate(zoom, [14, 16, 18], [path.width * 0.6, path.width, path.width * 2]));
      canvas.stroke(
        parts(fs),
        w,
        hex(path.color),
        interpolate(zoom, [14, 15], [0.6, 1], 1),
        path.dash.map((d) => d * w),
      );
    }
  // streets: casings, then fills, from minor to motorway
  const plain = (f: Placed) => !tunnel(f) && !bridge(f);
  const pedestrian = of("roads", 2, (f) => plain(f) && streetlike(f));
  canvas.stroke(
    parts(pedestrian),
    px(interpolate(zoom, [14, 15, 18], [1.5, 4, 13])),
    hex(COLORS.road.casing),
  );
  canvas.stroke(
    parts(pedestrian),
    px(interpolate(zoom, [13, 15, 18], [0.8, 2.8, 11])),
    hex(COLORS.road.pedestrian),
  );
  for (const group of [
    (f: Placed) => minor(f),
    (f: Placed) => kind(f) === "major_road",
    (f: Placed) => kind(f) === "highway",
  ]) {
    const gs = byWidth(of("roads", 2, (f) => plain(f) && group(f)));
    for (const g of gs)
      canvas.stroke(parts(g.fs), px(roadWidth(g.cls, g.link, zoom, 1.2)), hex(casingColor(g.cls)));
    for (const g of gs)
      canvas.stroke(parts(g.fs), px(roadWidth(g.cls, g.link, zoom)), hex(fillColor(g.cls)));
  }
  // rail
  const rail = of(
    "roads",
    2,
    (f) =>
      kind(f) === "rail" &&
      [
        "rail",
        "tram",
        "light_rail",
        "subway",
        "narrow_gauge",
        "funicular",
        "monorail",
        "",
      ].includes(detail(f)),
  );
  for (const f of rail) {
    const type = detail(f);
    const main = type === "rail" || type === "";
    canvas.stroke(
      f.parts,
      px(interpolate(zoom, [13, 18], main ? [1.6, 4] : [0.7, 2.5])),
      hex(COLORS.rail),
      tunnel(f) ? 0.35 : 1,
    );
  }
  // bridges: a dark outline, above everything on the ground
  for (const g of byWidth(of("roads", 2, (f) => bridge(f) && (road(f) || streetlike(f))))) {
    canvas.stroke(
      parts(g.fs),
      px(roadWidth(g.cls, g.link, zoom, 2)),
      hex(COLORS.road.bridgeCasing),
    );
    canvas.stroke(parts(g.fs), px(roadWidth(g.cls, g.link, zoom)), hex(fillColor(g.cls)));
  }

  await drawPin(canvas, o);
  return canvas;
}

/** The app's pin (30 × 40 CSS px, its tip on the place), and the name to its right. */
async function drawPin(canvas: Canvas, o: MapImageOptions): Promise<void> {
  const s = RATIO * 1.25;
  const tipX = IMAGE_WIDTH / 2;
  const tipY = IMAGE_HEIGHT / 2;
  // the SVG's path: M15 39 C15 39 2 23 2 14 a13 13 0 0 1 26 0 c0 9 -13 25 -13 25 z
  const shape: Point[] = [];
  const cubic = (p0: Point, p1: Point, p2: Point, p3: Point) => {
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const u = 1 - t;
      shape.push([
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
      ]);
    }
  };
  cubic([15, 39], [15, 39], [2, 23], [2, 14]);
  for (let i = 1; i <= 32; i++) {
    const a = Math.PI + (i / 32) * Math.PI;
    shape.push([15 + 13 * Math.cos(a), 14 + 13 * Math.sin(a)]);
  }
  cubic([28, 14], [28, 23], [15, 39], [15, 39]);
  const at = (dx: number, dy: number): Point[] =>
    shape.map(([x, y]) => [tipX + (x - 15) * s + dx, tipY + (y - 39) * s + dy]);
  // a soft shadow below, then the pin with its white outline and dot
  canvas.fill([at(1.5 * s, 1.5 * s)], [0, 0, 0], 0.18);
  canvas.fill([at(0, 0)], hex(PIN));
  canvas.stroke([at(0, 0)], 2 * s, [255, 255, 255]);
  canvas.circle(tipX, tipY + (14 - 39) * s, 5 * s);
  canvas.paint([255, 255, 255]);

  if (!o.font) return;
  // the place's name to the pin's right, at its head's height (the map's label look: Noto Sans
  // Medium with a light halo, as large as the image allows)
  if (o.name) {
    let size = 15 * RATIO;
    let glyphs = await o.font.glyphs(o.name);
    const room = IMAGE_WIDTH / 2 - 20 * s - 24;
    // too long: smaller, then cut with an ellipsis
    if (textWidth(glyphs, size) > room)
      size = Math.max(11 * RATIO, (size * room) / textWidth(glyphs, size));
    if (textWidth(glyphs, size) > room) {
      const ellipsis = await o.font.glyphs("…");
      while (glyphs.length > 1 && textWidth([...glyphs, ...ellipsis], size) > room)
        glyphs = glyphs.slice(0, -1);
      glyphs = [...glyphs, ...ellipsis];
    }
    drawText(
      canvas,
      glyphs,
      tipX + 16 * s,
      tipY + (14 - 39) * s + size * 0.36,
      size,
      hex(COLORS.label.place),
      {
        color: hex(COLORS.label.halo),
        width: 1.6 * RATIO,
      },
    );
  }
  // the data's credit, bottom right (ODbL), like the map's attribution
  const credit = await o.font.glyphs("© OpenStreetMap");
  const size = 10 * RATIO;
  const w = textWidth(credit, size);
  canvas.ring([
    [IMAGE_WIDTH - w - 16, IMAGE_HEIGHT - size - 12],
    [IMAGE_WIDTH, IMAGE_HEIGHT - size - 12],
    [IMAGE_WIDTH, IMAGE_HEIGHT],
    [IMAGE_WIDTH - w - 16, IMAGE_HEIGHT],
  ]);
  canvas.paint([255, 255, 255], 0.7);
  drawText(canvas, credit, IMAGE_WIDTH - w - 8, IMAGE_HEIGHT - 9, size, [51, 51, 51]);
}

/** The image as a palette PNG (100–200 kB). */
export async function mapPng(source: TileSource, o: MapImageOptions): Promise<Buffer> {
  const { palette, indices } = quantize((await drawMap(source, o)).image());
  return encodeIndexedPng(IMAGE_WIDTH, IMAGE_HEIGHT, palette, indices);
}
