/**
 * Our map style's basemap layers, read from the Protomaps tiles (ADR 0015, docs/map-style.md).
 * Every colour comes from a Palette. Layer ids the app relies on: `water`, `landuse_*` (ground
 * fills), `landuse_pier` (the last of them: imagery and hillshade go above it), `buildings`,
 * `roads_major`, `water_waterway_label` (overlays go below it), `pois`,
 * `places_*` and the backdrop list in style.ts.
 */
import type { ExpressionSpecification, FilterSpecification, LayerSpecification } from "maplibre-gl";
import { BRIDGE } from "../../../maplibre-bridges.ts";
import type { Palette } from "./palette.ts";
import { poiLayer } from "./pois.ts";

type E = ExpressionSpecification;
type F = FilterSpecification;

export interface BasemapOptions {
  source: string;
  palette: Palette;
  dark: boolean;
  driving3d?: boolean;
  /** Full-detail, tilted vector map, including navigation. */
  detailed3d?: boolean;
  drapedTransport?: boolean;
  /** Road number shields: from tiles on the web, from expressions on Android. */
  shields: LayerSpecification[];
  /** Label language (en, de, nl, fr). */
  lang: string;
  /** The source of the extra POI layer (pois.ts EXTRA_POI_LAYER); none without it. */
  extraPoiSource?: string;
}

/** The label of a feature: its name in the app's language, else its own name. */
export function labelText(lang: string): E {
  // names in another script (Cyrillic, Chinese, …): English before the local spelling
  return [
    "case",
    ["has", "script"],
    ["coalesce", ["get", `name:${lang}`], ["get", "name:en"], ["get", "name"]],
    ["coalesce", ["get", `name:${lang}`], ["get", "name"]],
  ];
}

/** Line width over zoom, exponential like the map scale. */
const width = (...stops: (number | E)[]): E => [
  "interpolate",
  ["exponential", 1.6],
  ["zoom"],
  ...stops,
];
const linear = (...stops: (number | string | E)[]): E =>
  ["interpolate", ["linear"], ["zoom"], ...stops] as E;

/** A size by the place's `population_rank` (rank, size, …), in between linear. */
const byRank = (...stops: number[]): E =>
  ["interpolate", ["linear"], ["coalesce", ["get", "population_rank"], 0], ...stops] as E;

/** A size by the zoom the tiles show a label from (min zoom, size, …), in between linear. */
const byMinZoom = (...stops: number[]): E =>
  ["interpolate", ["linear"], ["coalesce", ["get", "min_zoom"], 12], ...stops] as E;

const KIND: E = ["get", "kind"];
const DETAIL: E = ["get", "kind_detail"];
const notTunnel: E = ["!", ["has", "is_tunnel"]];
const notBridge: E = ["!", ["has", "is_bridge"]];
const rails = ["rail", "light_rail", "subway", "narrow_gauge", "funicular", "tram"];
export const TRACKS: E = ["all", ["==", KIND, "rail"], ["in", DETAIL, ["literal", rails]]];

/**
 * Service roads the tiles file under `path` or `other` (by their `service` tag): drawn as
 * service roads, not left out.
 */
const SERVICE_PATHS = ["driveway", "parking_aisle", "emergency", "emergency_access"];

/** Road classes from thin to wide; `rank` sorts wider roads over thinner ones. */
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

/** CSS pixels at z18. Protomaps has road classes but no lane counts. */
const STREET_WIDTH = {
  motorway: 54,
  trunk: 54,
  primary: 46,
  secondary: 46,
  tertiary: 46,
  minor: 28,
  service: 16,
};

export function streetWidth(roadClass: string) {
  return Object.hasOwn(STREET_WIDTH, roadClass)
    ? STREET_WIDTH[roadClass as RoadClass]
    : STREET_WIDTH.minor;
}

export const streetColor = (dark: boolean) => (dark ? "#526176" : "#abb8c5");

/** A road's class from its `kind_detail` (links count as their road). */
const roadClass = <T>(values: Record<RoadClass, T>, fallback: T): E =>
  [
    "match",
    DETAIL,
    ["motorway", "motorway_link"],
    values.motorway,
    ["trunk", "trunk_link"],
    values.trunk,
    ["primary", "primary_link"],
    values.primary,
    ["secondary", "secondary_link"],
    values.secondary,
    ["tertiary", "tertiary_link"],
    values.tertiary,
    ["residential", "unclassified", "living_street", "road"],
    values.minor,
    ["service", ...SERVICE_PATHS],
    values.service,
    fallback,
  ] as unknown as E;

/** Fill width (px) per class at zooms 6, 10, 13, 15, 18. */
const WIDTHS: Record<RoadClass, [number, number, number, number, number]> = {
  motorway: [1.2, 1.9, 3.2, 6.5, 19],
  trunk: [0.9, 1.6, 2.8, 6, 17],
  primary: [0.5, 1.3, 2.6, 5.5, 16],
  secondary: [0, 0.9, 2.2, 5, 15],
  tertiary: [0, 0.5, 1.7, 4.5, 14],
  minor: [0, 0, 0.9, 3.2, 12],
  service: [0, 0, 0.4, 1.4, 6.5],
};

function roadWidth(extra = 0): E {
  const at = (i: number): E =>
    [
      "*",
      ["case", ["has", "is_link"], 0.6, 1],
      roadClass(
        Object.fromEntries(CLASSES.map((c) => [c, WIDTHS[c][i] as number])) as Record<
          RoadClass,
          number
        >,
        WIDTHS.minor[i] as number,
      ),
    ] as E;
  const plus = (e: E, z: number): E =>
    extra && z >= 12 ? (["+", e, extra * (z >= 15 ? 1.4 : 1)] as E) : e;
  return width(6, at(0), 10, at(1), 13, plus(at(2), 13), 15, plus(at(3), 15), 18, plus(at(4), 18));
}

const sortKey: E = [
  "+",
  roadClass(
    { service: 0, minor: 1, tertiary: 2, secondary: 3, primary: 4, trunk: 5, motorway: 6 },
    1,
  ),
  ["case", ["has", "is_link"], -0.5, 0],
];

function roadFill(p: Palette): E {
  const r = p.road;
  return roadClass(
    {
      motorway: r.motorway,
      trunk: r.trunk,
      primary: r.primary,
      secondary: r.secondary,
      tertiary: r.tertiary,
      minor: r.minor,
      service: r.service,
    },
    r.minor,
  );
}

/** The fill of major roads: stronger at low zoom, where they have no casing. */
function majorFill(p: Palette): E {
  const r = p.road;
  const low = roadClass(
    { ...r.low, tertiary: r.tertiary, minor: r.minor, service: r.service },
    r.minor,
  );
  return ["interpolate", ["linear"], ["zoom"], 8, low, 10, roadFill(p)] as E;
}

function roadCasing(p: Palette): E {
  const r = p.road;
  const m = r.casingMajor;
  return roadClass(
    {
      motorway: m.motorway,
      trunk: m.trunk,
      primary: m.primary,
      secondary: m.secondary,
      tertiary: r.casing,
      minor: r.casing,
      service: r.casing,
    },
    r.casing,
  );
}

/** Streets drawn as minor roads: `minor_road`, and the service roads among the paths. */
const MINOR: E = [
  "any",
  ["==", KIND, "minor_road"],
  ["all", ["in", KIND, ["literal", ["path", "other"]]], ["in", DETAIL, ["literal", SERVICE_PATHS]]],
];
const MAJOR: E = ["in", KIND, ["literal", ["highway", "major_road"]]];
const ROAD: E = ["any", MAJOR, MINOR];
/** Pedestrian streets and living streets are drawn like streets, in their own colour. */
const STREETLIKE: E = [
  "all",
  ["in", KIND, ["literal", ["other", "path"]]],
  ["in", DETAIL, ["literal", ["pedestrian", "living_street", "busway"]]],
];

/** Paths by type: each its own colour and dash pattern. */
const PATHS: {
  id: string;
  details: string[];
  color: keyof Palette["path"];
  dash: number[];
  width: number;
}[] = [
  {
    id: "foot",
    details: ["footway", "path", "sidewalk", "crossing", "footpath", "corridor", "alley"],
    color: "foot",
    dash: [1.6, 1.1],
    width: 1,
  },
  { id: "cycle", details: ["cycleway"], color: "cycle", dash: [2.2, 1], width: 1.1 },
  { id: "track", details: ["track"], color: "track", dash: [3, 1.2], width: 1.3 },
  { id: "steps", details: ["steps"], color: "steps", dash: [0.5, 0.5], width: 2.4 },
  { id: "bridle", details: ["bridleway"], color: "bridle", dash: [2, 1.2], width: 1.1 },
];

export function waterLayers({
  source,
  palette: p,
  dark,
  detailed3d,
}: Pick<BasemapOptions, "source" | "dark" | "palette" | "detailed3d">): LayerSpecification[] {
  const water = dark ? "#113852" : "#489db6";
  const lakes: F = [
    "all",
    ["==", ["geometry-type"], "Polygon"],
    ["!", ["in", KIND, ["literal", ["swimming_pool", "fountain"]]]],
  ];
  const areas: LayerSpecification[] = [
    {
      id: "water",
      type: "fill",
      source,
      "source-layer": "water",
      filter: lakes,
      paint: detailed3d
        ? {
            "fill-color": linear(12, p.water, 15, water),
            "fill-outline-color": dark ? "#416c81" : "#b9e6e5",
          }
        : { "fill-color": p.water },
    },
    {
      id: "water_pools",
      type: "fill",
      source,
      "source-layer": "water",
      minzoom: 15,
      filter: [
        "all",
        ["==", ["geometry-type"], "Polygon"],
        ["in", KIND, ["literal", ["swimming_pool", "fountain"]]],
      ],
      paint: { "fill-color": p.water, "fill-outline-color": p.waterLine },
    },
  ];
  const channels: LayerSpecification[] = [
    {
      id: "water_stream",
      type: "line",
      source,
      "source-layer": "water",
      minzoom: 13,
      filter: ["in", KIND, ["literal", ["stream", "ditch", "drain"]]],
      paint: {
        "line-color": detailed3d ? water : p.waterLine,
        "line-width": width(13, 0.5, 18, 3),
      },
    },
    {
      id: "water_river",
      type: "line",
      source,
      "source-layer": "water",
      minzoom: 8,
      filter: ["in", KIND, ["literal", ["river", "canal"]]],
      paint: {
        "line-color": detailed3d ? linear(12, p.waterLine, 15, water) : p.waterLine,
        "line-width": width(8, 0.6, 12, 1.5, 18, 8),
      },
    },
  ];
  if (!detailed3d) return [...areas, ...channels];
  // A wide river has both banks and a centreline. Let the surface hide the
  // centreline, so the sky reflection runs uninterrupted across the river.
  return [
    ...channels,
    ...areas,
    {
      id: "owm-shore",
      type: "line",
      source,
      "source-layer": "water",
      minzoom: 14,
      filter: lakes,
      layout: { "line-join": "round" },
      paint: {
        "line-color": dark ? "#548d94" : "#acdfce",
        "line-opacity": 0.68,
        "line-blur": width(14, 0.2, 18, 3.8, 21, 21),
        "line-width": width(14, 1, 18, 8, 21, 50),
      },
    },
  ];
}

function groundLayers(o: BasemapOptions): LayerSpecification[] {
  const { source, palette: p } = o;
  const g = p.green;
  const a = p.area;
  const fill = (
    id: string,
    kinds: string[],
    color: E | string,
    minzoom = 0,
    extra: Record<string, unknown> = {},
  ): LayerSpecification =>
    ({
      id,
      type: "fill",
      source,
      "source-layer": "landuse",
      minzoom,
      filter: ["in", KIND, ["literal", kinds]],
      paint: { "fill-color": color, ...extra },
    }) as LayerSpecification;
  return [
    { id: "background", type: "background", paint: { "background-color": p.earth } },
    {
      id: "earth",
      type: "fill",
      source,
      "source-layer": "earth",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": p.earth },
    },
    {
      id: "landcover",
      type: "fill",
      source,
      "source-layer": "landcover",
      paint: {
        "fill-color": [
          "match",
          KIND,
          "grassland",
          p.cover.grassland,
          "barren",
          p.cover.barren,
          "urban_area",
          p.cover.urban,
          "farmland",
          p.cover.farmland,
          "glacier",
          p.cover.glacier,
          "scrub",
          p.cover.scrub,
          p.cover.forest,
        ],
        "fill-opacity": linear(5, 1, 7.5, 0),
      },
    },
    fill("landuse_residential", ["residential"], a.residential, 0, {
      "fill-opacity": linear(10, 0, 12, 1),
    }),
    fill("landuse_commercial", ["commercial", "retail"], a.commercial, 0, {
      "fill-opacity": linear(11, 0, 13, 1),
    }),
    fill("landuse_industrial", ["industrial", "railway", "quarry", "landfill"], a.industrial, 0, {
      "fill-opacity": linear(10, 0, 12, 1),
    }),
    fill("landuse_hospital", ["hospital"], a.hospital),
    fill("landuse_school", ["school", "university", "college", "kindergarten"], a.school),
    fill("landuse_military", ["military", "naval_base"], a.military),
    fill("landuse_farm", ["farmland", "farmyard", "orchard", "vineyard"], p.cover.farmland, 0, {
      "fill-opacity": linear(7, 0, 9, 1),
    }),
    {
      id: "landuse_park",
      type: "fill",
      source,
      "source-layer": "landuse",
      filter: [
        "in",
        KIND,
        [
          "literal",
          [
            "park",
            "forest",
            "wood",
            "grass",
            "grassland",
            "meadow",
            "scrub",
            "cemetery",
            "garden",
            "village_green",
            "recreation_ground",
            "allotments",
            "golf_course",
            "dog_park",
            "zoo",
            "national_park",
          ],
        ],
      ],
      paint: {
        "fill-color": [
          "match",
          KIND,
          ["forest", "wood"],
          o.detailed3d ? (o.dark ? "#1f3a32" : "#92b17a") : g.forest,
          ["grass", "grassland", "meadow", "village_green"],
          g.grass,
          "scrub",
          o.detailed3d ? (o.dark ? "#213b34" : "#abc280") : g.scrub,
          "cemetery",
          g.cemetery,
          ["garden", "allotments"],
          g.garden,
          g.park,
        ],
        "fill-opacity": linear(6, 0, 8, 1),
      },
    },
    fill("landuse_pitch", ["pitch", "playground", "track"], a.pitch, 13, {
      "fill-outline-color": a.pitchOutline,
    }),
    fill("landuse_sand", ["sand", "beach"], a.sand),
    fill("landuse_rock", ["bare_rock", "scree", "glacier"], a.rock),
    fill("landuse_wetland", ["wetland", "marsh", "swamp", "bog"], a.wetland),
    fill("landuse_aerodrome", ["aerodrome", "airfield"], a.aerodrome),
    fill("landuse_runway", ["runway", "taxiway"], a.runway),
    fill("landuse_parking", ["parking"], a.parking, 15, { "fill-outline-color": p.road.casing }),
    ...waterLayers(o),
    fill(
      "landuse_pedestrian",
      ["pedestrian", "platform", "dam"],
      ["match", KIND, "platform", a.platform, o.detailed3d && !o.dark ? "#c8c0b5" : a.pedestrian],
      14,
      // At street scale the 3D layer draws the above-ground platforms.
      // Don't leave their underground counterparts across the plaza.
      o.detailed3d
        ? {
            "fill-opacity": [
              "step",
              ["zoom"],
              ["match", KIND, "pedestrian", 0.64, 1],
              16,
              ["match", KIND, "pedestrian", 0.64, "platform", 0, 1],
            ],
          }
        : {},
    ),
    fill("landuse_pier", ["pier"], p.earth),
  ];
}

function roadLayers(o: BasemapOptions): LayerSpecification[] {
  const { source, palette: p } = o;
  const line = (
    id: string,
    filter: F,
    paint: Record<string, unknown>,
    layout: Record<string, unknown> = {},
    minzoom?: number,
    maxzoom?: number,
  ): LayerSpecification =>
    ({
      id,
      type: "line",
      source,
      "source-layer": "roads",
      ...(minzoom !== undefined ? { minzoom } : {}),
      ...(maxzoom !== undefined ? { maxzoom } : {}),
      filter,
      layout: { "line-join": "round", ...layout },
      paint,
    }) as LayerSpecification;
  const casingWidth = roadWidth(1.2);
  const pedestrianCasing = width(14, 1.5, 15, 4, 18, 13);
  const pedestrianWidth = width(13, 0.8, 15, 2.8, 18, 11);
  // trams, subways and the like thinner than main lines
  const light = (thin: number, main: number): E =>
    [
      "match",
      DETAIL,
      ["tram", "light_rail", "subway", "funicular", "narrow_gauge", "monorail"],
      thin,
      main,
    ] as E;
  const plain = [notTunnel, notBridge];
  const surfaceTracks: E = ["all", TRACKS, notTunnel];
  const ground: E = ["all", ...plain];
  // The tiles group living streets with footways, but cars can use them.
  const living: E = ["==", DETAIL, "living_street"];
  const motor: E = ["any", ROAD, ["all", STREETLIKE, living]];
  const tunnelPaths = o.driving3d ? [...SERVICE_PATHS, "living_street"] : SERVICE_PATHS;
  const closeOpacity = (opacity: number): E => ["step", ["zoom"], 0, 15, opacity];
  // With a steep pitch MapLibre loads several tile zooms at once. A width
  // expression mixing feature data and zoom steps down at tile boundaries.
  // Layer zoom limits also skip distant tiles. Switch in paint so both
  // visibility and width depend only on camera zoom.
  function drivingRoads(id: string, filter: E, normal: LayerSpecification[]) {
    if (!o.driving3d) return normal;
    const size: E = [
      "case",
      ["has", "is_link"],
      STREET_WIDTH.minor,
      roadClass(STREET_WIDTH, STREET_WIDTH.minor),
    ];
    // Let wider roads cover the edges of side streets at junctions.
    const sizes = [...new Set(Object.values(STREET_WIDTH))].sort((a, b) => a - b);
    const close = sizes.flatMap((px) =>
      [true, false].map((casing) => {
        const width: E = ["interpolate", ["exponential", 2], ["zoom"], 14, px / 16, 20, px * 4];
        return line(
          `${id}_${px}${casing ? "_casing" : ""}`,
          ["all", filter, motor, ["==", size, px]],
          {
            "line-color": casing ? (o.dark ? "#a3b2c5" : "#f7fbff") : streetColor(o.dark),
            "line-width": casing ? linear(16, 0, 19, 1.4) : width,
            "line-opacity": closeOpacity(casing ? 0.5 : 1),
            ...(casing && { "line-gap-width": width }),
            ...(id === "roads_tunnels" && casing && { "line-dasharray": [3, 2] }),
          },
          { "line-cap": casing || id === "roads_bridges" ? "butt" : "round" },
        );
      }),
    );
    for (const layer of normal) {
      if (layer.type !== "line" || !layer.paint) continue;
      // Extend the casings' existing linear fade-ins.
      const fade = layer.paint["line-opacity"];
      layer.paint["line-opacity"] = Array.isArray(fade)
        ? ([...fade, 14.99, 1, 15, 0] as E)
        : ["step", ["zoom"], 1, 15, 0];
    }
    return [...normal, ...close];
  }
  const out: LayerSpecification[] = [
    // tunnels: light, with a dashed outline
    ...drivingRoads(
      "roads_tunnels",
      ["has", "is_tunnel"],
      [
        line(
          "roads_tunnels_casing",
          ["all", ["has", "is_tunnel"], ROAD],
          { "line-color": p.road.casing, "line-width": casingWidth, "line-dasharray": [3, 2] },
          { "line-sort-key": sortKey },
          12,
        ),
        line(
          "roads_tunnels",
          ["all", ["has", "is_tunnel"], ROAD],
          { "line-color": p.road.tunnel, "line-width": roadWidth() },
          { "line-cap": "round", "line-sort-key": sortKey },
          12,
        ),
      ],
    ),
    buildingLayer(o),
    // covered passages and footways in tunnels (shopping arcades, underpasses): faint, above
    // the buildings they run through
    line(
      "roads_tunnels_path",
      [
        "all",
        ["has", "is_tunnel"],
        ["in", KIND, ["literal", ["path", "other"]]],
        ["!", ["in", DETAIL, ["literal", tunnelPaths]]],
      ],
      {
        "line-color": p.path.foot,
        "line-width": width(15, 0.8, 18, 2),
        "line-dasharray": [1, 1.2],
        "line-opacity": 0.55,
      },
      {},
      15,
    ),
    line("roads_runway", ["==", DETAIL, "runway"], {
      "line-color": p.area.runway,
      "line-width": width(10, 1, 13, 6, 18, 60),
    }),
    line(
      "roads_taxiway",
      ["==", DETAIL, "taxiway"],
      { "line-color": p.area.runway, "line-width": width(13, 1, 18, 15) },
      {},
      13,
    ),
    line(
      "roads_pier",
      ["==", DETAIL, "pier"],
      { "line-color": p.earth, "line-width": width(13, 1, 18, 12) },
      {},
      13,
    ),
    // platforms drawn as lines (the areas are in landuse)
    line(
      "roads_platform",
      ["all", notTunnel, ["==", KIND, "other"], ["==", DETAIL, "platform"]],
      { "line-color": p.area.platform, "line-width": width(15, 2, 18, 9) },
      {},
      15,
    ),
    // On terrain the deck belongs to the ground pass, underneath the
    // path markings, traffic and directions. The shader converts metres
    // to pixels at the latitude of the tile, including at high zooms.
    ...(o.drapedTransport
      ? [
          line(
            "owm-bridge-deck",
            [
              "all",
              ["has", "is_bridge"],
              notTunnel,
              ["in", KIND, ["literal", ["path", "minor_road", "major_road", "highway"]]],
            ],
            {
              "line-color": o.dark ? "#414d5e" : "#c4c0b9",
              "line-width": [
                "*",
                ["case", ["has", "is_link"], BRIDGE.link, 1],
                [
                  "match",
                  KIND,
                  "path",
                  2 * BRIDGE.path,
                  "minor_road",
                  2 * BRIDGE.minor,
                  2 * BRIDGE.major,
                ],
              ],
            },
            { "line-cap": "butt" },
            16,
          ),
        ]
      : []),
    // paths: dashed, by type
    ...PATHS.map((path) =>
      line(
        `roads_path_${path.id}`,
        [
          "all",
          notTunnel,
          ["in", KIND, ["literal", ["path", "other"]]],
          ["in", DETAIL, ["literal", path.details]],
        ],
        {
          "line-color": p.path[path.color],
          "line-width": width(14, path.width * 0.6, 16, path.width, 18, path.width * 2),
          "line-dasharray": path.dash,
          "line-opacity": linear(14, 0.6, 15, 1),
        },
        { "line-join": "bevel" },
        14,
      ),
    ),
    // streets: casing below fill, minor → major → motorway
    line(
      "roads_pedestrian_casing",
      ["all", ...plain, STREETLIKE],
      { "line-color": p.road.casing, "line-width": pedestrianCasing },
      { "line-cap": "round" },
      14,
    ),
    line(
      "roads_pedestrian",
      ["all", ...plain, STREETLIKE],
      { "line-color": p.road.pedestrian, "line-width": pedestrianWidth },
      { "line-cap": "round" },
      13,
    ),
    ...drivingRoads("roads_drive", ground, [
      line(
        "roads_minor_casing",
        ["all", ...plain, MINOR],
        {
          "line-color": p.road.casing,
          "line-width": casingWidth,
          "line-opacity": linear(13, 0, 14, 1),
        },
        { "line-cap": "round" },
        13,
      ),
      line(
        "roads_minor",
        ["all", ...plain, MINOR],
        { "line-color": roadFill(p), "line-width": roadWidth() },
        { "line-cap": "round", "line-sort-key": sortKey },
        11,
      ),
      line(
        "roads_major_casing",
        ["all", ...plain, ["==", KIND, "major_road"]],
        {
          "line-color": roadCasing(p),
          "line-width": casingWidth,
          "line-opacity": linear(9, 0, 10, 1),
        },
        { "line-cap": "round", "line-sort-key": sortKey },
        9,
      ),
      line(
        "roads_major",
        ["all", ...plain, ["==", KIND, "major_road"]],
        { "line-color": majorFill(p), "line-width": roadWidth() },
        { "line-cap": "round", "line-sort-key": sortKey },
      ),
      line(
        "roads_highway_casing",
        ["all", ...plain, ["==", KIND, "highway"]],
        {
          "line-color": roadCasing(p),
          "line-width": casingWidth,
          "line-opacity": linear(7, 0, 8, 1),
        },
        { "line-cap": "round", "line-sort-key": sortKey },
        7,
      ),
      line(
        "roads_highway",
        ["all", ...plain, ["==", KIND, "highway"]],
        { "line-color": majorFill(p), "line-width": roadWidth() },
        { "line-cap": "round", "line-sort-key": sortKey },
      ),
    ]),
    // rail: grey with white dashes from z13 (main lines), trams and subways thinner
    line(
      "roads_rail",
      [
        "all",
        ["==", KIND, "rail"],
        ...(o.drapedTransport ? [["any", ["<", ["zoom"], 16], ["!", surfaceTracks]] as E] : []),
        [
          "!",
          [
            "in",
            DETAIL,
            [
              "literal",
              [
                "disused",
                "abandoned",
                "construction",
                "proposed",
                "platform",
                "station",
                "signal_box",
                "gantry",
                "fuel",
                "loading_ramp",
              ],
            ],
          ],
        ],
      ],
      {
        "line-color": p.rail,
        "line-width": width(
          8,
          light(0, 0.6),
          12,
          light(0.5, 1.3),
          13,
          light(0.7, 1.6),
          18,
          light(2.5, 4),
        ),
        "line-opacity": ["case", ["has", "is_tunnel"], 0.35, 1],
      },
      {},
      8,
    ),
    line(
      "roads_rail_dash",
      ["all", ["==", KIND, "rail"], ["==", DETAIL, "rail"], notTunnel],
      {
        "line-color": p.railDash,
        "line-width": width(13, 0.6, 18, 2),
        "line-dasharray": [4, 4],
      },
      {},
      13,
      o.detailed3d ? 16 : undefined,
    ),
    line(
      "roads_ferry",
      ["==", KIND, "ferry"],
      { "line-color": p.ferry, "line-width": width(9, 0.6, 18, 2.5), "line-dasharray": [3, 2.5] },
      {},
      9,
    ),
  ];
  if (o.detailed3d) {
    // Surface crossings are in the path data. Keep their dots visible across the
    // carriageway without assuming anything about the road markings or signals.
    out.push(
      line(
        "owm-crossings",
        ["all", ...plain, ["==", KIND, "path"], ["==", DETAIL, "crossing"]],
        {
          "line-color": o.dark ? "#fbe4ab" : "#fff3ca",
          "line-width": width(16, 1, 18, 4.2, 20, 10),
          "line-dasharray": [0.12, 1.9],
        },
        { "line-cap": "round" },
        17,
      ),
    );
  }
  // Bridges cross above the ground. In 3D continue the road's own markings
  // across the span and leave footbridges the same width as the approach.
  const bridge = (id: string, roads: E, color: string | E, size: E) =>
    line(
      id,
      ["all", ["has", "is_bridge"], roads],
      { "line-color": color, "line-width": size },
      { "line-cap": "butt", "line-sort-key": sortKey },
      12,
    );
  const all: E = ["any", ROAD, STREETLIKE];
  out.push(
    ...drivingRoads(
      "roads_bridges",
      ["has", "is_bridge"],
      o.detailed3d && !o.driving3d
        ? [
            bridge("roads_bridges_casing", ROAD, p.road.bridgeCasing, roadWidth(2)),
            bridge("roads_bridges", MINOR, roadFill(p), roadWidth()),
            bridge("roads_bridges_major", MAJOR, roadFill(p), roadWidth()),
            bridge(
              "roads_pedestrian_bridge_casing",
              STREETLIKE,
              p.road.bridgeCasing,
              pedestrianCasing,
            ),
            bridge("roads_pedestrian_bridge", STREETLIKE, p.road.pedestrian, pedestrianWidth),
          ]
        : [
            bridge("roads_bridges_casing", all, p.road.bridgeCasing, roadWidth(2)),
            bridge(
              "roads_bridges",
              all,
              ["case", STREETLIKE, p.road.pedestrian, roadFill(p)],
              roadWidth(),
            ),
          ],
    ),
  );
  // The ballast gives way to pavement on shared streets. Continue the
  // steel rails through the crossing in the same pass as the roadway.
  if (o.drapedTransport)
    out.push(
      line(
        "owm-rails",
        surfaceTracks,
        {
          "line-color": p.label.road,
          "line-width": width(16, 0.6, 18, 1, 21, 6),
          "line-gap-width": ["interpolate", ["exponential", 2], ["zoom"], 16, 1.6, 21, 51.2],
        },
        {},
        16,
      ),
    );
  if (o.driving3d)
    out.push(
      line("roads_pedestrian_bridge", ["all", ["has", "is_bridge"], STREETLIKE, ["!", living]], {
        "line-color": p.road.pedestrian,
        "line-width": width(15, 2.8, 18, 11),
        "line-opacity": closeOpacity(1),
      }),
    );
  return out;
}

/** Buildings: above tunnels, below the streets. */
// The 3D building covers its footprint. Move the fill a few metres east-southeast,
// away from the sun, for a short ground shadow without a second mesh.
export function buildingShadow(
  dark: boolean,
): Extract<LayerSpecification, { type: "fill" }>["paint"] {
  return {
    "fill-color": dark ? "rgba(0,0,12,.44)" : "rgba(35,51,78,.23)",
    "fill-translate": [
      "interpolate",
      ["exponential", 2],
      ["zoom"],
      14,
      ["literal", [1.14, 0.3]],
      20,
      ["literal", [73, 19]],
    ],
    "fill-antialias": false,
  };
}

function buildingLayer(o: BasemapOptions): LayerSpecification {
  const { source, palette: p } = o;
  return {
    id: "buildings",
    type: "fill",
    source,
    "source-layer": "buildings",
    minzoom: o.detailed3d ? 14 : 13,
    filter: ["in", KIND, ["literal", ["building", "building_part"]]],
    paint: o.detailed3d
      ? buildingShadow(o.dark)
      : {
          "fill-color": p.building,
          "fill-opacity": linear(13, 0, 14, 1),
          "fill-outline-color": p.buildingOutline,
        },
  };
}

/** A boundary's admin_level; 99 without one (`to-number` alone makes a missing one 0). */
const ADMIN_LEVEL: E = ["to-number", ["coalesce", DETAIL, 99], 99];

function boundaryLayers(o: BasemapOptions): LayerSpecification[] {
  const { source, palette: p } = o;
  return [
    {
      id: "boundaries_country",
      type: "line",
      source,
      "source-layer": "boundaries",
      // a boundary without an admin_level isn't drawn
      filter: ["<=", ADMIN_LEVEL, 2],
      layout: { "line-join": "round" },
      paint: {
        "line-color": p.boundary.country,
        "line-width": linear(3, 0.8, 10, 1.8),
        "line-dasharray": [3, 1.5],
      },
    },
    {
      id: "boundaries",
      type: "line",
      source,
      "source-layer": "boundaries",
      filter: ["all", [">", ADMIN_LEVEL, 2], ["<=", ADMIN_LEVEL, 4]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": p.boundary.region,
        "line-width": linear(4, 0.5, 10, 1.1),
        "line-dasharray": [2, 1.5],
      },
    },
  ];
}

function labelLayers(o: BasemapOptions): LayerSpecification[] {
  const { source, palette: p, dark, lang } = o;
  const text = labelText(lang);
  const halo = { "text-halo-color": p.label.halo, "text-halo-width": 1.3 };
  return [
    {
      id: "water_waterway_label",
      type: "symbol",
      source,
      "source-layer": "water",
      minzoom: 13,
      filter: ["in", KIND, ["literal", ["river", "canal", "stream"]]],
      layout: {
        "symbol-placement": "line",
        "text-field": text,
        "text-font": ["Noto Sans Italic"],
        "text-size": 12,
        "text-letter-spacing": 0.1,
      },
      paint: { "text-color": p.waterLabel, ...halo },
    },
    {
      id: "roads_oneway",
      type: "symbol",
      source,
      "source-layer": "roads",
      minzoom: 16,
      // "-1": one-way against the way's direction
      filter: [
        "all",
        ["in", ["get", "oneway"], ["literal", ["yes", "-1"]]],
        ["any", ROAD, STREETLIKE],
      ],
      layout: {
        "symbol-placement": "line",
        "icon-image": "oneway",
        "icon-rotate": ["match", ["get", "oneway"], "-1", 180, 0],
        "symbol-spacing": 120,
        "icon-rotation-alignment": "map",
        "icon-size": o.detailed3d ? linear(16, 0.95, 19, 1.5) : linear(16, 0.7, 19, 1),
      },
      paint: { "icon-opacity": o.detailed3d ? 1 : 0.8 },
    },
    {
      id: "address_label",
      type: "symbol",
      source,
      "source-layer": "buildings",
      // At street scale fewer numbers project onto unrelated buildings
      // in front of them, especially around a tall landmark.
      minzoom: o.detailed3d ? 18 : 17,
      filter: ["has", "addr_housenumber"],
      layout: {
        // Anchor the number on its own roof. Street labels test this
        // depth against the buildings between them and the camera.
        ...(o.detailed3d && {
          "symbol-height-offset": ["coalesce", ["get", "owmHeight"], 0] as ExpressionSpecification,
        }),
        "text-field": ["get", "addr_housenumber"],
        "text-font": ["Noto Sans Regular"],
        "text-size": linear(17, 9.5, 19, 11.5),
        "text-padding": 2,
        "text-max-width": 4,
      },
      // Numbers can sit over light and dark walls in one view.
      paint: o.detailed3d
        ? { "text-color": p.label.road, ...halo }
        : {
            "text-color": p.label.housenumber,
            "text-halo-color": p.building,
            "text-halo-width": 1,
          },
    },
    {
      id: "roads_labels_minor",
      type: "symbol",
      source,
      "source-layer": "roads",
      minzoom: 14,
      filter: ["all", ["in", KIND, ["literal", ["minor_road", "other", "path"]]], ["has", "name"]],
      layout: {
        "symbol-placement": "line",
        "symbol-sort-key": ["get", "min_zoom"],
        "text-field": text,
        "text-font": ["Noto Sans Regular"],
        "text-size": linear(14, 10, 18, 13),
        "text-max-angle": 30,
      },
      paint: { "text-color": p.label.road, ...halo },
    },
    {
      id: "roads_labels_major",
      type: "symbol",
      source,
      "source-layer": "roads",
      minzoom: 12,
      filter: ["all", MAJOR, ["has", "name"]],
      layout: {
        "symbol-placement": "line",
        "symbol-sort-key": ["get", "min_zoom"],
        "text-field": text,
        "text-font": ["Noto Sans Medium"],
        "text-size": linear(12, 10.5, 18, 14),
        "text-max-angle": 30,
      },
      paint: { "text-color": p.label.roadMajor, ...halo },
    },
    {
      id: "water_label_lakes",
      type: "symbol",
      source,
      "source-layer": "water",
      // bays, straits and fjords too: OSM's bays are often parts of lakes (Überlinger See in
      // the Bodensee), and the sea style would make them larger than the lake
      filter: [
        "all",
        [
          "in",
          KIND,
          ["literal", ["lake", "water", "reservoir", "basin", "bay", "strait", "fjord"]],
        ],
        ["has", "name"],
      ],
      layout: {
        "text-field": text,
        "text-font": ["Noto Sans Italic"],
        // larger lakes larger: the tiles show a water's name from a zoom by its area (the
        // Bodensee from 9, the Überlinger See, a part of it, from 11)
        "text-size": linear(
          10,
          byMinZoom(8, 15, 9, 14, 11, 11),
          16,
          byMinZoom(8, 19, 9, 18, 11, 14),
        ),
        "text-max-width": 7,
      },
      paint: { "text-color": p.waterLabel, ...halo },
    },
    {
      id: "water_label_ocean",
      type: "symbol",
      source,
      "source-layer": "water",
      filter: ["in", KIND, ["literal", ["sea", "ocean"]]],
      layout: {
        "text-field": text,
        "text-font": ["Noto Sans Italic"],
        "text-size": linear(3, 11, 10, 16),
        "text-letter-spacing": 0.15,
        "text-max-width": 6,
      },
      paint: { "text-color": p.waterLabel, ...halo },
    },
    {
      id: "earth_label_islands",
      type: "symbol",
      source,
      "source-layer": "earth",
      filter: ["==", KIND, "island"],
      layout: {
        "text-field": text,
        "text-font": ["Noto Sans Italic"],
        "text-size": 11,
        "text-max-width": 8,
      },
      paint: { "text-color": p.label.subplace, ...halo },
    },
    // below the basemap's POIs: those are placed first
    ...(o.extraPoiSource ? [poiLayer(o.extraPoiSource, p, dark, text, "extra")] : []),
    poiLayer(source, p, dark, text, o.detailed3d ? "tilted" : "flat"),
    ...o.shields,
    {
      id: "places_subplace",
      type: "symbol",
      source,
      "source-layer": "places",
      minzoom: 12,
      filter: ["in", KIND, ["literal", ["neighbourhood", "macrohood"]]],
      layout: {
        "symbol-sort-key": ["coalesce", ["get", "sort_key"], ["get", "min_zoom"]],
        "text-field": text,
        "text-font": ["Noto Sans Medium"],
        "text-size": linear(12, 10, 16, 13),
        "text-transform": "uppercase",
        "text-letter-spacing": 0.08,
        "text-max-width": 7,
        "text-padding": 6,
      },
      paint: { "text-color": p.label.subplace, ...halo },
    },
    {
      id: "places_locality",
      type: "symbol",
      source,
      "source-layer": "places",
      filter: [
        "all",
        ["==", KIND, "locality"],
        // The tiles can carry a place a zoom before its min_zoom. At 7 that is most towns,
        // more names than at 8: below 8 only those of roughly 10,000 people and more
        // (population_rank 6) show early, the rest from their zoom.
        [
          "any",
          [">=", ["zoom"], 8],
          ["<=", ["coalesce", ["get", "min_zoom"], 0], ["zoom"]],
          [">=", ["coalesce", ["get", "population_rank"], 0], 6],
        ],
      ],
      layout: {
        "symbol-sort-key": ["coalesce", ["get", "sort_key"], ["get", "min_zoom"]],
        "icon-image": [
          "step",
          ["zoom"],
          ["case", ["==", ["get", "capital"], "yes"], "capital", "townspot"],
          8,
          "",
        ],
        "icon-size": 0.8,
        "text-field": text,
        // cities, towns and villages bold; hamlets and the like regular
        "text-font": [
          "match",
          DETAIL,
          ["hamlet", "isolated_dwelling", "farm", "locality", "allotments"],
          ["literal", ["Noto Sans Regular"]],
          ["literal", ["Noto Sans Medium"]],
        ],
        // cities by population (population_rank 9: 100,000, 11: half a million, 12: a million
        // and more), so that Leipzig stands out from the towns around it
        "text-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          4,
          ["match", DETAIL, "city", byRank(9, 11, 11, 12.5, 13, 14), "town", 10, 9],
          8,
          ["match", DETAIL, "city", byRank(9, 14, 11, 17, 12, 19), "town", 12.5, "village", 11, 10],
          12,
          ["match", DETAIL, "city", byRank(9, 21, 11, 23), "town", 16, "village", 14, 11.5],
          16,
          ["match", DETAIL, "city", byRank(9, 24, 11, 26), "town", 20, "village", 18, 14],
        ],
        // more room at 10, where the tiles bring many villages (min_zoom 11); MapLibre takes
        // it at the tile's zoom, so 9 and 11 keep theirs
        "text-padding": linear(5, 3, 8, 6, 9, 7, 10, 14, 11, 9, 12, 10),
        "text-max-width": 8,
        "text-justify": "auto",
        "text-variable-anchor": [
          "step",
          ["zoom"],
          ["literal", ["bottom", "left", "right", "top"]],
          8,
          ["literal", ["center"]],
        ],
        "text-radial-offset": 0.35,
      },
      paint: {
        "text-color": [
          "match",
          DETAIL,
          ["city", "town", "village"],
          p.label.place,
          p.label.placeMinor,
        ],
        "text-halo-color": p.label.halo,
        "text-halo-width": 1.6,
      },
    },
    {
      id: "places_region",
      type: "symbol",
      source,
      "source-layer": "places",
      filter: ["==", KIND, "region"],
      layout: {
        "symbol-sort-key": ["get", "sort_key"],
        "text-field": ["step", ["zoom"], ["coalesce", ["get", "ref"], text], 6, text],
        "text-font": ["Noto Sans Medium"],
        "text-size": linear(3, 10, 7, 14),
        "text-transform": "uppercase",
        "text-letter-spacing": 0.1,
      },
      paint: { "text-color": p.label.region, ...halo },
    },
    {
      id: "places_country",
      type: "symbol",
      source,
      "source-layer": "places",
      filter: ["==", KIND, "country"],
      layout: {
        "symbol-sort-key": ["coalesce", ["get", "sort_key"], ["get", "min_zoom"]],
        "text-field": text,
        "text-font": ["Noto Sans Medium"],
        "text-size": linear(2, 10, 6, 15, 8, 18),
        "text-transform": "uppercase",
        "text-letter-spacing": 0.08,
        "text-max-width": 6,
      },
      paint: { "text-color": p.label.country, ...halo },
    },
  ];
}

/** The whole basemap, bottom to top. */
export function basemapLayers(o: BasemapOptions): LayerSpecification[] {
  return [...groundLayers(o), ...roadLayers(o), ...boundaryLayers(o), ...labelLayers(o)];
}
