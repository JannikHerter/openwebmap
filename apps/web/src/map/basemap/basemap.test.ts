import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import {
  Color,
  createExpression,
  createPropertyExpression,
  latest,
  type StylePropertySpecification,
  validateStyleMin,
} from "@maplibre/maplibre-gl-style-spec";
import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { boxesOf } from "../../../scripts/build-country-boxes.ts";
import { crossings } from "../../../scripts/build-country-outlines.ts";
import { buildStyle, SHIELD_TILES_SOURCE, type StyleOptions } from "../style.ts";
import { COUNTRY_OUTLINES } from "./countries.ts";
import { COUNTRY_BOXES } from "./country-boxes.ts";
import { SHIELD_COLORS } from "./palette.ts";
import {
  DETAIL_ICONS,
  EXTRA_POI_KINDS,
  POI_KINDS,
  poiFilter,
  poiIcon,
  poiSprites,
} from "./pois.ts";
import { shieldCountry, shieldProps } from "./shield-values.ts";
import {
  SHIELD_CHAR_EM,
  SHIELD_COUNTRIES,
  SHIELD_MARGIN_X,
  type ShieldCountry,
  shieldLayerId,
  shieldLayers,
  shieldSlots,
  shieldSprites,
  shieldTileLayers,
} from "./shields.ts";
import { SPRITE_VERSION } from "./sprite-version.ts";

// CPU-bound tests: they parse the shield layers' large expressions (country outlines included)
// for each road, and rebuild country-boxes.ts from the outlines. Alone they take up to 1.5 s,
// but on the shared machine under load (pnpm check in other worktrees) they took 5-8.5 s and
// failed Vitest's 5 s default. A hanging test still fails, after a minute.
vi.setConfig({ testTimeout: 60_000 });

type Props = Record<string, string | number | boolean>;

/** A road line in the zoom 12 tile of its first point, as MapLibre loads it (extent 8192). */
function tileLine(line: [number, number][]) {
  const n = 2 ** 12;
  const world = ([lon, lat]: [number, number]) => {
    const r = (lat * Math.PI) / 180;
    return [
      ((lon + 180) / 360) * n,
      ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n,
    ];
  };
  const [x0, y0] = world(line[0] as [number, number]).map(Math.floor) as [number, number];
  const geometry = [
    line.map((p) => {
      const [x, y] = world(p) as [number, number];
      return { x: (x - x0) * 8192, y: (y - y0) * 8192 };
    }),
  ];
  return { geometry, tile: { z: 12, x: x0, y: y0 } };
}

/** A filter (MapLibre's own `within` among others) for a road line, in the zoom 12 tile of its first point. */
function lineMatches(filter: unknown, line: [number, number][]): boolean {
  const { geometry, tile } = tileLine(line);
  const parsed = createExpression(filter, "filter");
  if (parsed.result !== "success") throw new Error("filter");
  const feature = { type: "LineString", geometry, properties: {} } as never;
  return Boolean(parsed.value.evaluate({ zoom: 12 } as never, feature, {}, tile as never));
}

/** Evaluates a style expression for one feature at one zoom. */
function evaluate(expression: unknown, properties: Props, zoom = 18): unknown {
  return parse(expression, () => createExpression(expression, "test")).evaluate({ zoom }, {
    type: "Point",
    properties,
    geometry: [],
  } as never);
}

/** Parsed expressions, by the expression: the shields' are large and asked often. */
const parsedExpressions = new WeakMap<object, { evaluate(...args: unknown[]): unknown }>();
function parse(
  expression: unknown,
  create: () => ReturnType<typeof createExpression>,
): { evaluate(...args: unknown[]): unknown } {
  const cached = typeof expression === "object" && expression && parsedExpressions.get(expression);
  if (cached) return cached;
  const parsed = create();
  if (parsed.result !== "success")
    throw new Error(parsed.value.map((e) => `${e.key}: ${e.message}`).join("\n"));
  const value = parsed.value as unknown as { evaluate(...args: unknown[]): unknown };
  if (typeof expression === "object" && expression) parsedExpressions.set(expression, value);
  return value;
}

const ICONS = new URL("../../../map-icons/", import.meta.url);

describe("the map style", () => {
  const variants: StyleOptions[] = [
    { dark: false, base: "map", terrain: false, terrain3d: false, origin: "https://owm.test" },
    { dark: true, base: "map", terrain: false, terrain3d: false, origin: "https://owm.test" },
    {
      dark: true,
      base: "map",
      terrain: true,
      terrain3d: true,
      driving3d: true,
      origin: "https://owm.test",
    },
    { dark: false, base: "satellite", terrain: true, terrain3d: true, origin: "https://owm.test" },
    // every map layer the user can switch on
    {
      dark: true,
      base: "map",
      terrain: false,
      terrain3d: false,
      hiking: true,
      cycling: true,
      indoor: true,
      transit: true,
      origin: "https://owm.test",
    },
  ];
  for (const options of variants) {
    it(`is valid (${options.base}${options.dark ? ", dark" : ""})`, () => {
      expect(validateStyleMin(buildStyle(options)).map((e) => e.message)).toEqual([]);
    });
  }

  it("the web map's shields come from their own tiles, the Android app's from the basemap", () => {
    const options = variants[0] as StyleOptions;
    const tiles = buildStyle(options);
    const expressions = buildStyle({ ...options, shields: "expressions" });
    expect(validateStyleMin(expressions).map((e) => e.message)).toEqual([]);
    const ids = (style: StyleSpecification) => style.layers.map((l) => l.id);
    const isShield = (l: { id: string }) => l.id.includes("roads_shields");
    // everything else the same
    expect(tiles.layers.filter((l) => !isShield(l))).toEqual(
      expressions.layers.filter((l) => !isShield(l)),
    );
    expect(ids(tiles).filter((id) => isShield({ id }))).toEqual([
      "roads_shields_3",
      "roads_shields_2",
      "roads_shields_1",
      "backdrop-roads_shields",
      "roads_shields",
    ]);
    // in the same place
    const first = ids(expressions).indexOf("roads_shields_de_3");
    expect(ids(tiles).indexOf("roads_shields_3")).toBe(first);
    expect(ids(tiles).at(first - 1)).toBe(ids(expressions).at(first - 1));
    const after = (style: StyleSpecification) =>
      ids(style).find((id, i) => i > first && !isShield({ id }));
    expect(after(tiles)).toBe(after(expressions));
    expect(tiles.sources[SHIELD_TILES_SOURCE]).toEqual({
      type: "vector",
      url: "pmtiles://https://owm.test/tiles/shields.pmtiles",
    });
    // outside the region the world overview's roads, by expressions: there every road is outside
    // our countries, so without the outlines
    const backdrop = (style: StyleSpecification) =>
      style.layers.find((l) => l.id === "backdrop-roads_shields") as { filter: unknown[] };
    const [, all, outside] = backdrop(expressions).filter as [string, unknown[], unknown];
    expect(backdrop(tiles).filter).toEqual([...all.slice(0, -1), outside]);
    expect(JSON.stringify(backdrop(tiles).filter).length).toBeLessThan(2000);
  });

  /** The layers of the light map whose filter a feature of `sourceLayer` passes. */
  const drawnBy = (sourceLayer: string, properties: Props, zoom = 17) =>
    buildStyle(variants[0] as StyleOptions)
      .layers.filter(
        (l) =>
          "source-layer" in l &&
          l["source-layer"] === sourceLayer &&
          l.filter &&
          evaluate(l.filter, properties, zoom) === true,
      )
      .map((l) => l.id);

  it("draws the service roads the tiles file under path (parking aisles, driveways)", () => {
    for (const kind_detail of ["parking_aisle", "driveway", "emergency_access"]) {
      const layers = drawnBy("roads", { kind: "path", kind_detail });
      expect(layers, kind_detail).toContain("roads_minor");
      expect(
        layers.filter((id) => id.startsWith("roads_path")),
        kind_detail,
      ).toEqual([]);
    }
    expect(
      drawnBy("roads", { kind: "other", kind_detail: "parking_aisle", is_tunnel: true }),
    ).toEqual(["roads_tunnels_casing", "roads_tunnels"]);
  });

  it("draws platforms the tiles have as lines", () => {
    expect(drawnBy("roads", { kind: "other", kind_detail: "platform" })).toEqual([
      "roads_platform",
    ]);
    // in a tunnel: faint, as the other paths there
    const tunnel = { kind: "other", kind_detail: "platform", is_tunnel: true };
    expect(drawnBy("roads", tunnel)).toEqual(["roads_tunnels_path"]);
  });

  it("names a bay like a lake, and a large lake larger than a part of it", () => {
    const bodensee = { kind: "water", kind_detail: "lake", name: "Bodensee", min_zoom: 9 };
    const ueberlinger = { kind: "bay", name: "Überlinger See", min_zoom: 11 };
    expect(drawnBy("water", ueberlinger)).toContain("water_label_lakes");
    expect(drawnBy("water", ueberlinger)).not.toContain("water_label_ocean");
    expect(drawnBy("water", { kind: "sea", name: "Nordsee" })).toContain("water_label_ocean");
    const lakes = buildStyle(variants[0] as StyleOptions).layers.find(
      (l) => l.id === "water_label_lakes",
    ) as { layout: Record<string, unknown> };
    const size = (properties: Props) =>
      evaluate(lakes.layout["text-size"], properties, 11) as number;
    expect(size(bodensee)).toBeGreaterThan(size(ueberlinger) + 2);
  });

  it("names towns the tiles bring a zoom early at 7 only from 10,000 people", () => {
    const town = (population_rank: number) =>
      ({ kind: "locality", kind_detail: "town", min_zoom: 8, population_rank }) as Props;
    expect(drawnBy("places", town(5), 7)).not.toContain("places_locality");
    expect(drawnBy("places", town(6), 7)).toContain("places_locality");
    expect(drawnBy("places", town(5), 8)).toContain("places_locality");
    // a small town the tiles mean for 7 (Diekirch) is there; one without a rank waits for 8
    expect(drawnBy("places", { ...town(5), min_zoom: 7 }, 7)).toContain("places_locality");
    const unranked = { kind: "locality", kind_detail: "town", min_zoom: 8 };
    expect(drawnBy("places", unranked, 7)).not.toContain("places_locality");
    // villages, a zoom early at 10, stay
    const village = { kind: "locality", kind_detail: "village", min_zoom: 11, population_rank: 2 };
    expect(drawnBy("places", village, 10)).toContain("places_locality");
  });

  it("doesn't draw a boundary without an admin level as a country border", () => {
    expect(drawnBy("boundaries", { kind: "country" })).toEqual([]);
    expect(drawnBy("boundaries", { kind: "country", kind_detail: 2 })).toContain(
      "boundaries_country",
    );
  });

  // The style's size (what MapLibre parses and compiles, once per worker before it lays out
  // the first tile, and what the Android app ships per look) and its layer counts have
  // budgets: map.style.* in scripts/ci/perf-budgets.json (docs/map-style.md#changing-the-style).
  // The Android app's shield layers are most of it (outlines, and expressions written for
  // evaluation cost rather than size, see shields.ts): 680 kB compile in ~60 ms, 50 kB
  // gzipped; a new layer needs room made in them first. The web map reads the shields from
  // their own tiles: 139 kB. 9 kB of both since the extra POI layer draws the kinds of the
  // Overture places too (ADR 0020; ~1 ms to compile).
});

describe("POI icons", () => {
  const files = (dir: URL, prefix = ""): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`)
        : entry.name.endsWith(".svg")
          ? [`${prefix}${entry.name.slice(0, -4)}`]
          : [],
    );
  const vendored = new Set(
    readdirSync(ICONS, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .flatMap((set) => files(new URL(`${set.name}/`, ICONS)).map((name) => `${set.name}:${name}`)),
  );
  const used = new Set(poiSprites().map((s) => s.icon));

  it("every icon a POI asks for is in map-icons/", () => {
    expect([...used].filter((icon) => !vendored.has(icon))).toEqual([]);
  });

  it("every file in map-icons/ is used (no dead icons shipped in the sprite)", () => {
    expect([...vendored].filter((icon) => !used.has(icon))).toEqual([]);
  });

  it("detail icons only for kinds the style knows", () => {
    expect(Object.keys(DETAIL_ICONS).filter((kind) => !POI_KINDS[kind])).toEqual([]);
  });

  it("icons are single-colour SVGs the sprite builder can tint", () => {
    for (const icon of used) {
      const [set, name] = icon.split(":") as [string, string];
      const text = readFileSync(new URL(`${set}/${name}.svg`, ICONS), "utf8");
      expect(text, icon).toMatch(/<svg\b/);
      expect(text, icon).not.toMatch(/<image\b|<script\b/);
    }
  });
});

describe("the sprite (public/map-sprites, build-sprites)", () => {
  const SPRITES = new URL("../../../public/map-sprites/", import.meta.url);
  const names = ["dark", "dark@2x", "light", "light@2x"].flatMap((n) => [`${n}.json`, `${n}.png`]);

  it("is the version the style asks for, and the only one", () => {
    expect(readdirSync(SPRITES)).toEqual([SPRITE_VERSION]);
    // the builder's hash: rebuild after changing a sprite file
    const hash = createHash("sha256");
    for (const name of names.toSorted())
      hash.update(name).update(readFileSync(new URL(`${SPRITE_VERSION}/${name}`, SPRITES)));
    expect(hash.digest("hex").slice(0, 10)).toBe(SPRITE_VERSION);
  });

  it("matches the offline sprite bundled with the Android app", () => {
    const android = new URL(
      "../../../../android/app/src/main/assets/offline/sprites/",
      import.meta.url,
    );
    for (const name of names) {
      const web = readFileSync(new URL(`${SPRITE_VERSION}/${name}`, SPRITES));
      expect(readFileSync(new URL(name, android)).equals(web), name).toBe(true);
    }
  });

  it("has every image the style uses, and no others", () => {
    const expected = [
      ...poiSprites().map((s) => s.id),
      ...shieldSprites().map((s) => s.id),
      "oneway",
      "townspot",
      "capital",
    ].toSorted();
    for (const sheet of ["light", "dark", "light@2x", "dark@2x"]) {
      const json = JSON.parse(
        readFileSync(new URL(`${SPRITE_VERSION}/${sheet}.json`, SPRITES), "utf8"),
      );
      expect(Object.keys(json).toSorted(), sheet).toEqual(expected);
    }
  });

  it("shields are as wide outside their content box as the shield spacing assumes", () => {
    for (const sheet of ["light", "dark", "light@2x", "dark@2x"]) {
      const json = JSON.parse(
        readFileSync(new URL(`${SPRITE_VERSION}/${sheet}.json`, SPRITES), "utf8"),
      ) as Record<string, { width: number; pixelRatio: number; content: number[] }>;
      for (const { id } of shieldSprites()) {
        const { width, pixelRatio, content } = json[id] as (typeof json)[string];
        expect((content[0] as number) / pixelRatio, `${sheet} ${id}`).toBe(SHIELD_MARGIN_X);
        expect((width - (content[2] as number)) / pixelRatio, `${sheet} ${id}`).toBe(
          SHIELD_MARGIN_X,
        );
      }
    }
  });
});

describe("country outlines (for the shields)", () => {
  type Outline = (typeof COUNTRY_OUTLINES)[keyof typeof COUNTRY_OUTLINES];
  /** Even-odd ray casting over every ring: inside an outline and not in one of its holes. */
  function contains(outline: Outline, [x, y]: [number, number]): boolean {
    let inside = false;
    for (const ring of outline.coordinates.flat())
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i] as [number, number];
        const [xj, yj] = ring[j] as [number, number];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    return inside;
  }

  it("don't overlap: next to every border point, at most one country", () => {
    const outlines = Object.entries(COUNTRY_OUTLINES);
    const overlaps: string[] = [];
    for (const [, outline] of outlines)
      for (const [x, y] of outline.coordinates.flat(2) as [number, number][])
        for (const [dx, dy] of [
          [0.003, 0.001],
          [-0.003, -0.001],
          [0.001, -0.003],
          [-0.001, 0.003],
        ] as const) {
          const point: [number, number] = [x + dx, y + dy];
          const hits = outlines.filter(([, o]) => contains(o, point)).map(([code]) => code);
          if (hits.length > 1) overlaps.push(`${point} in ${hits}`);
        }
    expect(overlaps).toEqual([]);
  });

  it("roads onto islands and over dams are within one country (MapLibre's line rule)", () => {
    const lineWithin = (code: keyof typeof COUNTRY_OUTLINES, line: [number, number][]) =>
      lineMatches(["within", COUNTRY_OUTLINES[code]], line);
    // the roads' own lines from the zoom 12 tiles (wider straits, like the Oosterschelde mouth
    // at 8 km, stay open: the coast push is 3 km)
    const links: [keyof typeof COUNTRY_OUTLINES, string, [number, number][]][] = [
      [
        "DE",
        "Rügendamm (B 96)",
        [
          [13.1018, 54.3015],
          [13.1061, 54.306],
          [13.1289, 54.3173],
        ],
      ],
      [
        "DE",
        "Wolgast–Usedom (B 111)",
        [
          [13.7744, 54.0528],
          [13.789, 54.0552],
          [13.8002, 54.0585],
        ],
      ],
      [
        "NL",
        "Zeelandbrug (N256)",
        [
          [3.898, 51.6172],
          [3.9149, 51.6297],
          [3.9258, 51.6309],
        ],
      ],
    ];
    for (const [code, name, line] of links) expect(lineWithin(code, line), name).toBe(true);
  });

  it("the quick checks before the outline (country-boxes.ts) give the outline's answer", () => {
    // the country part of each shield layer's filter, and the outline alone
    const quick = (country: ShieldCountry) => {
      const layer = shieldLayers("basemap").find((l) => l.id === shieldLayerId(country, 0));
      const filter = (layer as { filter?: unknown[] } | undefined)?.filter as unknown[];
      return filter[filter.length - 1];
    };
    const outline = (country: ShieldCountry) =>
      country === "other"
        ? ["!", ["any", ...Object.values(COUNTRY_OUTLINES).map((o) => ["within", o])]]
        : ["within", COUNTRY_OUTLINES[country]];
    const roads: [string, [number, number][]][] = [
      [
        "Köln",
        [
          [6.95, 50.94],
          [6.97, 50.95],
        ],
      ],
      [
        "Geisingen",
        [
          [9.36, 48.32],
          [9.37, 48.33],
        ],
      ],
      // across two of Germany's inner rectangles (8.252°E): no rectangle holds it, the outline does
      [
        "Baden-Baden",
        [
          [8.2, 48.76],
          [8.3, 48.77],
        ],
      ],
      [
        "Amsterdam",
        [
          [4.89, 52.37],
          [4.9, 52.38],
        ],
      ],
      [
        "Brussels",
        [
          [4.35, 50.84],
          [4.36, 50.85],
        ],
      ],
      [
        "Luxembourg",
        [
          [6.13, 49.61],
          [6.14, 49.62],
        ],
      ],
      // near and across borders: only the outline knows
      [
        "Aachen",
        [
          [6.08, 50.77],
          [6.09, 50.78],
        ],
      ],
      [
        "Aachen–Vaals",
        [
          [6.09, 50.775],
          [5.98, 50.77],
        ],
      ],
      [
        "Kerkrade–Herzogenrath",
        [
          [6.0, 50.87],
          [6.12, 50.87],
        ],
      ],
      [
        "Maastricht",
        [
          [5.69, 50.85],
          [5.7, 50.86],
        ],
      ],
      [
        "Trier–Luxembourg",
        [
          [6.5, 49.7],
          [6.4, 49.65],
        ],
      ],
      [
        "Paris",
        [
          [2.35, 48.85],
          [2.36, 48.86],
        ],
      ],
      [
        "Lille",
        [
          [3.06, 50.63],
          [3.07, 50.64],
        ],
      ],
    ];
    for (const country of SHIELD_COUNTRIES)
      for (const [name, line] of roads)
        expect(lineMatches(quick(country), line), `${name} in ${country}`).toBe(
          lineMatches(outline(country), line),
        );
    // the build of the shields' own tiles takes the same country (shield-values.ts)
    for (const [name, line] of roads) {
      const { geometry, tile } = tileLine(line);
      const country = SHIELD_COUNTRIES.find((c) => lineMatches(quick(c), line));
      expect(shieldCountry(2, geometry, 8192, tile), name).toBe(country);
    }
    // and the roads above are the cases they're meant to be
    expect(roads.filter(([, l]) => lineMatches(outline("other"), l)).map(([n]) => n)).toEqual([
      "Aachen–Vaals",
      "Kerkrade–Herzogenrath",
      "Trier–Luxembourg",
      "Paris",
      "Lille",
    ]);
  });

  it("country-boxes.ts is what scripts/build-country-boxes.ts makes of the outlines", () => {
    for (const country of Object.keys(COUNTRY_OUTLINES) as (keyof typeof COUNTRY_OUTLINES)[]) {
      const { inner, bounds } = boxesOf(country);
      expect({ inner, bounds }, `${country}: run node scripts/build-country-boxes.ts`).toEqual(
        COUNTRY_BOXES[country],
      );
    }
  });

  it("don't cross themselves (MapLibre's `within` counts a fold as outside)", () => {
    for (const [code, outline] of Object.entries(COUNTRY_OUTLINES))
      for (const polygon of outline.coordinates)
        expect(crossings(polygon as [number, number][][]), code).toEqual([]);
  });

  it("each country's towns are inside its own outline only", () => {
    const towns: [string, [number, number]][] = [
      ["DE", [9.367, 48.329]], // Geisingen (Pfronstetten)
      ["DE", [6.083, 50.776]], // Aachen
      ["NL", [5.69, 50.851]], // Maastricht
      ["NL", [6.02, 50.888]], // Kerkrade
      ["BE", [5.847, 50.651]], // Welkenraedt
      ["BE", [4.352, 50.847]], // Brussels
      ["LU", [6.13, 49.611]], // Luxembourg
      ["DE", [6.637, 49.75]], // Trier
      // coasts, dams and islands (the coast is pushed out to sea)
      ["NL", [5.1854, 53.0093]], // A7 on the Afsluitdijk
      ["NL", [3.8564, 51.7633]], // N57 on the Brouwersdam
      ["NL", [3.573, 51.442]], // Vlissingen
      ["NL", [3.441, 51.529]], // Westkapelle
      ["DE", [7.155, 53.707]], // Norderney
      ["DE", [6.665, 53.588]], // Borkum
      ["DE", [8.569, 54.692]], // Wyk auf Föhr
      ["DE", [13.64, 54.516]], // Sassnitz
      // estuaries and inlets, where pushed or simplified shores could fold over
      ["DE", [8.58, 53.55]], // Bremerhaven (Weser)
      ["DE", [8.48, 53.49]], // Nordenham (Weser)
      ["DE", [9.14, 53.9]], // Brunsbüttel (Elbe)
      ["DE", [9.48, 53.6]], // Stade (Elbe)
      ["DE", [7.2, 53.37]], // Emden (Ems)
      ["DE", [12.13, 54.09]], // Rostock (Warnow)
      ["DE", [12.69, 54.44]], // Zingst (bodden)
    ];
    for (const [code, point] of towns) {
      const hits = Object.entries(COUNTRY_OUTLINES)
        .filter(([, o]) => contains(o, point))
        .map(([c]) => c);
      expect(hits, `${point}`).toEqual([code]);
    }
  });
});

describe("which POIs are shown", () => {
  const shown = (properties: Props, zoom: number) => evaluate(poiFilter(), properties, zoom);

  it("named POIs from their tier's zoom: fire station from 15, hairdresser from 17", () => {
    const station = { kind: "fire_station", name: "Feuerwehrhaus" };
    expect(shown(station, 14.9)).toBe(false);
    expect(shown(station, 15)).toBe(true);
    const hairdresser = { kind: "hairdresser", name: "Frisör" };
    expect(shown(hairdresser, 16.9)).toBe(false);
    expect(shown(hairdresser, 17)).toBe(true);
  });

  it("unnamed ones only for a few kinds, from zoom 17", () => {
    expect(shown({ kind: "toilets" }, 16.9)).toBe(false);
    expect(shown({ kind: "toilets" }, 17)).toBe(true);
    expect(shown({ kind: "drinking_water" }, 18)).toBe(true);
    expect(shown({ kind: "playground" }, 16.9)).toBe(false);
    expect(shown({ kind: "playground" }, 17)).toBe(true);
    expect(shown({ kind: "fire_station" }, 18)).toBe(false);
    expect(shown({ kind: "restaurant" }, 18)).toBe(false);
  });

  it("kinds without a category are not drawn", () => {
    expect(shown({ kind: "bench", name: "Bank" }, 18)).toBe(false);
    expect(shown({ kind: "something_new", name: "X" }, 18)).toBe(false);
  });

  it("the extra layer: offices and healthcare places, never before zoom 16", () => {
    const extra = (properties: Props, zoom: number) =>
      evaluate(poiFilter(EXTRA_POI_KINDS), properties, zoom);
    const lawyer = { kind: "lawyer", name: "Kanzlei Schmitz" };
    expect(extra(lawyer, 16.9)).toBe(false);
    expect(extra(lawyer, 17)).toBe(true);
    expect(extra({ kind: "doctor", name: "Dr. Weber" }, 16)).toBe(true);
    // toilets and playgrounds mapped as an area, which the basemap leaves out unnamed
    expect(extra({ kind: "toilets" }, 17)).toBe(true);
    expect(extra({ kind: "playground" }, 16.9)).toBe(false);
    expect(extra({ kind: "playground" }, 17)).toBe(true);
    expect(extra({ kind: "restaurant" }, 18)).toBe(false);
    // a university's office isn't the university (tier 1 in the basemap)
    expect(extra({ kind: "university", name: "Prüfungsamt" }, 15.9)).toBe(false);
    expect(shown({ kind: "university", name: "Universität zu Köln" }, 13)).toBe(true);
    expect(extra({ kind: "forestry", name: "Forstamt" }, 18)).toBe(false);
    // the office kinds aren't in the basemap's expressions: its tiles have none
    expect(shown(lawyer, 18)).toBe(false);
    const icon = evaluate(poiIcon(EXTRA_POI_KINDS), { kind: "insurance" });
    expect(icon).toBe("poi:services:temaki:briefcase_shield");
  });

  it("details pick their own icon: a church's religion, a restaurant's cuisine", () => {
    const icon = (properties: Props) => evaluate(poiIcon(), properties);
    expect(icon({ kind: "place_of_worship", kind_detail: "christian" })).not.toBe(
      icon({ kind: "place_of_worship", kind_detail: "muslim" }),
    );
    expect(icon({ kind: "fire_station" })).toBe("poi:public:maki:fire-station");
    expect(icon({ kind: "hairdresser" })).toBe("poi:services:carto:shop/hairdresser");
  });
});

describe("road shields", () => {
  type ShieldLayer = { filter: unknown[]; layout: Record<string, unknown> };
  const layers = shieldLayers("test") as unknown as (ShieldLayer & { id: string })[];
  const layer = (country: ShieldCountry, slot: number) =>
    layers.find((l) => l.id === shieldLayerId(country, slot)) as ShieldLayer;

  /** A layout property of a shield layer, for one road at one zoom. */
  function layout(l: ShieldLayer, name: string, properties: Props, zoom: number): unknown {
    const specs = latest.layout_symbol as unknown as Record<string, StylePropertySpecification>;
    const value = l.layout[name];
    const parsed = parse(
      value,
      () =>
        createPropertyExpression(value, name, specs[name] as never) as ReturnType<
          typeof createExpression
        >,
    );
    const feature = { type: "LineString", properties, geometry: [] } as never;
    return parsed.evaluate({ zoom }, feature);
  }

  /**
   * The shields a road shows at a zoom, slot by slot: [text, colour, x offset (ems)]. The
   * country outline isn't checked (`within` needs a tile), the rest of the filter is.
   */
  /** Every road the tests below look at, and in which country, for the last one. */
  const roads = new Map<string, [ShieldCountry, Props]>();
  function shields(country: ShieldCountry, road: Props, zoom = 16): [string, string, number][] {
    const properties = { kind: "major_road", ...road };
    roads.set(JSON.stringify([country, properties]), [country, properties]);
    const out: [string, string, number][] = [];
    for (const slot of shieldSlots(country)) {
      const l = layer(country, slot);
      const passes = l.filter.slice(1, -1).every((part) => evaluate(part, properties, zoom));
      const text = passes ? String(layout(l, "text-field", properties, zoom)) : "";
      const icon = passes
        ? (layout(l, "icon-image", properties, zoom) as { name: string } | null)
        : null;
      const offset = l.layout["text-offset"]
        ? (layout(l, "text-offset", properties, zoom) as number[])
        : [0, 0];
      out.push([text, icon?.name.replace("shield-", "") ?? "", text ? (offset[0] as number) : 0]);
    }
    while (out.length > 0 && out.at(-1)?.[0] === "") out.pop();
    return out;
  }
  /** Only the texts and colours. */
  const looks = (country: ShieldCountry, properties: Props, zoom = 16) =>
    shields(country, properties, zoom).map(([text, color]) => [text, color]);
  const texts = (country: ShieldCountry, properties: Props, zoom: number) =>
    shields(country, properties, zoom).map(([text]) => text);

  it("Germany: Autobahn blue, Bundesstraße yellow, L and K white, E green and second", () => {
    expect(
      looks(
        "DE",
        {
          kind: "highway",
          kind_detail: "motorway",
          ref: "A 8",
          network_2: "e-road",
          shield_text_2: "E52",
        },
        10,
      ),
    ).toEqual([
      ["A8", "blue"],
      ["E52", "green"],
    ]);
    expect(looks("DE", { kind: "major_road", kind_detail: "primary", ref: "B 10;B 14" })).toEqual([
      ["B10", "yellow"],
      ["B14", "yellow"],
    ]);
    expect(looks("DE", { kind_detail: "secondary", ref: "L 253" })).toEqual([["L253", "white"]]);
    expect(looks("DE", { kind_detail: "tertiary", ref: "K 6742" })).toEqual([["K6742", "white"]]);
    // Augsburg district roads start with "A" too, but aren't motorways
    expect(looks("DE", { kind_detail: "tertiary", ref: "A 23" })).toEqual([["A23", "white"]]);
  });

  it("Germany: Autobahn numbers from zoom 6, Bundesstraßen 9, Landesstraßen 11, Kreisstraßen 13", () => {
    const from = (properties: Props) =>
      [6, 7, 8, 9, 10, 11, 12, 13].find((z) => texts("DE", properties, z).length > 0);
    expect(from({ kind_detail: "motorway", ref: "A 81" })).toBe(6);
    expect(from({ kind_detail: "primary", ref: "B 312" })).toBe(9);
    expect(from({ kind_detail: "secondary", ref: "L 253" })).toBe(11);
    expect(from({ kind_detail: "tertiary", ref: "K 6742" })).toBe(13);
    expect(texts("DE", { kind_detail: "primary", ref: "B 312" }, 8.9)).toEqual([]);
  });

  it("E numbers give way to the national ones from zoom 11, except in Belgium", () => {
    const a8 = { kind_detail: "motorway", ref: "A 8", network_2: "e-road", shield_text_2: "E52" };
    expect(texts("DE", a8, 10)).toEqual(["A8", "E52"]);
    expect(shields("DE", a8, 11)).toEqual([["A8", "blue", 0]]);
    expect(texts("NL", { kind_detail: "motorway", ref: "A2;E25" }, 11)).toEqual(["A2"]);
    expect(texts("LU", { kind_detail: "motorway", ref: "A6;E25;E44" }, 16)).toEqual(["A6"]);
    // on the Belgian signs the E number comes first
    expect(texts("BE", { kind_detail: "motorway", ref: "A10;E40" }, 16)).toEqual(["E40", "A10"]);
    // a road with only E numbers keeps them
    expect(texts("DE", { kind_detail: "motorway", ref: "E 40" }, 16)).toEqual(["E40"]);
    const onlyE = {
      kind_detail: "motorway",
      ref: "E 40",
      network_1: "e-road",
      shield_text_1: "E44",
    };
    expect(texts("DE", onlyE, 16)).toEqual(["E40", "E44"]);
  });

  it("each number from its own zoom: no gap where a later one isn't shown yet", () => {
    const road = { kind_detail: "secondary", ref: "K 1;B 10" };
    // only B 10, centred on the line
    expect(shields("DE", road, 9)).toEqual([["B10", "yellow", 0]]);
    // and the second slot draws nothing: no text, no empty shield
    const hidden = { kind: "major_road", ...road };
    expect(String(layout(layer("DE", 1), "text-field", hidden, 9))).toBe("");
    expect(layout(layer("DE", 1), "icon-image", hidden, 9)).toBeNull();
    expect(texts("DE", road, 13)).toEqual(["K1", "B10"]);
    const motorway = { kind_detail: "motorway", ref: "A 8;B 10" };
    expect(texts("DE", motorway, 8)).toEqual(["A8"]);
    expect(texts("DE", motorway, 9)).toEqual(["A8", "B10"]);
  });

  it("several shields side by side around the line, the first on the left", () => {
    const [first, second] = shields("DE", { ref: "B 10;B 14" });
    expect(first?.[2]).toBeLessThan(0);
    expect(second?.[2]).toBeGreaterThan(0);
    expect(first?.[2]).toBeCloseTo(-(second?.[2] as number));
    const three = shields("DE", { ref: "B 1;B 2;B 3" });
    expect(three.map(([, , x]) => Math.sign(x))).toEqual([-1, 0, 1]);
    // shields of different lengths: the group's outer edges are equally far from the anchor
    // (a shield is SHIELD_CHAR_EM per character wide, plus the same padding on every shield)
    for (const ref of ["A 8;E 531", "B 1;B 312", "B 1;B 27;B 312", "B 312;B 1;B 27"]) {
      const group = shields("DE", { ref, kind_detail: "motorway" }, 10);
      const half = ([text, , x]: [string, string, number], side: number) =>
        x + (side * text.length * SHIELD_CHAR_EM) / 2;
      const left = half(group[0] as [string, string, number], -1);
      const right = half(group.at(-1) as [string, string, number], 1);
      expect(left, ref).toBeCloseTo(-right, 2);
    }
  });

  it("Netherlands: A red, N yellow, S outlined", () => {
    expect(looks("NL", { kind_detail: "motorway", ref: "A2;E25" }, 10)).toEqual([
      ["A2", "red"],
      ["E25", "green"],
    ]);
    expect(looks("NL", { kind_detail: "primary", ref: "N230" })).toEqual([["N230", "yellow"]]);
    expect(looks("NL", { kind_detail: "secondary", ref: "S100" })).toEqual([["S100", "outlined"]]);
    expect(texts("NL", { ref: "N2" }, 9)).toEqual(["N2"]);
    expect(texts("NL", { ref: "N230" }, 10)).toEqual([]);
    expect(texts("NL", { ref: "N230" }, 11)).toEqual(["N230"]);
  });

  it("Belgium: the E number first, N blue, R outlined; three numbers without an E number", () => {
    expect(looks("BE", { kind_detail: "motorway", ref: "A10;E40" })).toEqual([
      ["E40", "green"],
      ["A10", "outlined"],
    ]);
    expect(looks("BE", { kind_detail: "primary", ref: "N9" })).toEqual([["N9", "blue"]]);
    expect(looks("BE", { kind_detail: "trunk", ref: "R0" })).toEqual([["R0", "outlined"]]);
    expect(texts("BE", { ref: "N9;N460;N466" }, 16)).toEqual(["N9", "N460", "N466"]);
  });

  it("numbers from the route relations too: shield_text, two E numbers, no repeats", () => {
    // Liège: the way says only E25, the relation A602 (in Belgium the E number first)
    expect(looks("BE", { kind_detail: "motorway", ref: "E25", shield_text: "A602" })).toEqual([
      ["E25", "green"],
      ["A602", "outlined"],
    ]);
    // Luxembourg's A6 is E25 and E44
    const a6 = {
      kind_detail: "motorway",
      ref: "A6",
      shield_text: "A6",
      network_1: "e-road",
      shield_text_1: "E25",
      network_2: "e-road",
      shield_text_2: "E44",
    };
    expect(texts("LU", a6, 10)).toEqual(["A6", "E25", "E44"]);
    // the same number in the ref and the relation once
    const a8 = {
      kind_detail: "motorway",
      ref: "A 8",
      shield_text: "A8",
      network_1: "e-road",
      shield_text_1: "E52",
    };
    expect(texts("DE", a8, 10)).toEqual(["A8", "E52"]);
    expect(texts("DE", { ...a8, ref: "A 8;E 52" }, 10)).toEqual(["A8", "E52"]);
    // "A8" isn't part of "A81"; the relation's number first
    expect(texts("NL", { ref: "A81", shield_text: "A8" }, 16)).toEqual(["A8", "A81"]);
  });

  it("route relations, as in the tiles: the national number survives three E numbers", () => {
    // Liège A3: three E numbers in the ref, the national number only on the relation
    const a3 = {
      kind_detail: "motorway",
      ref: "E25;E40;E42",
      shield_text: "A3",
      network_1: "BE:A-road",
    };
    expect(texts("BE", a3, 16)).toEqual(["E25", "E40", "A3"]);
    // a bare relation number on a road with a ref is the ref's number without its letters
    const ring = { kind_detail: "motorway", ref: "R1", shield_text: "1" };
    expect(texts("BE", { ...ring, network_2: "e-road", shield_text_2: "E34" }, 16)).toEqual([
      "E34",
      "R1",
    ]);
    expect(
      texts("LU", { ref: "N 12;N 15", shield_text: "12", network_1: "LU:N-road" }, 16),
    ).toEqual(["N12", "N15"]);
    // A 3 / A 4 near Köln: the E numbers on relations 3 and 4
    const koeln = {
      kind_detail: "motorway",
      ref: "A 3;A 4",
      shield_text: "A3",
      network_1: "BAB",
      shield_text_1: "A3",
      network_2: "BAB",
      shield_text_2: "A4",
      network_3: "e-road",
      shield_text_3: "E35",
      network_4: "e-road",
      shield_text_4: "E40",
    };
    expect(texts("DE", koeln, 10)).toEqual(["A3", "A4", "E35"]);
    // the relation's "A3" is the ref's "A 3": it doesn't push out the third number
    expect(texts("DE", { ...koeln, ref: "A 3;A 4;A 59" }, 10)).toEqual(["A3", "A4", "A59"]);
    expect(texts("DE", { ref: "B 7;B 8;B 1", shield_text: "B7" }, 16)).toEqual(["B7", "B8", "B1"]);
    // the relation's number matching a later ref number: once (Köln, B 9 / B 51)
    expect(texts("DE", { ref: "B 9;B 51", shield_text: "B51" }, 16)).toEqual(["B9", "B51"]);
    expect(texts("DE", { ...koeln, ref: "A 3" }, 10)).toEqual(["A3", "E35", "E40"]);
  });

  it("a number shows once, however often the ref and the relations have it", () => {
    expect(texts("DE", { ref: "B 7;B7;B 8" }, 16)).toEqual(["B7", "B8"]);
    expect(texts("BE", { ref: "N9;N9;B 14" }, 16)).toEqual(["N9", "B14"]);
    expect(texts("BE", { ref: "E40;N 12;E 40" }, 16)).toEqual(["E40", "N12"]);
    const twice = {
      kind_detail: "motorway",
      network_1: "e-road",
      shield_text_1: "E52",
      network_2: "e-road",
    };
    expect(texts("DE", { ref: "A 1", ...twice, shield_text_2: "E52" }, 10)).toEqual(["A1", "E52"]);
    const lu = {
      network_1: "e-road",
      shield_text_1: "E25",
      network_2: "e-road",
      shield_text_2: "E25",
    };
    expect(
      texts("LU", { ref: "A 6;E 25", ...lu, network_3: "e-road", shield_text_3: "E44" }, 10),
    ).toEqual(["A6", "E25", "E44"]);
    // the ref's E number and two relations with it: the next E number still shows
    const twoE40 = {
      network_1: "e-road",
      shield_text_1: "E40",
      network_2: "e-road",
      shield_text_2: "E40",
    };
    expect(
      texts("DE", { ref: "E 40", ...twoE40, network_3: "e-road", shield_text_3: "E44" }, 16),
    ).toEqual(["E40", "E44"]);
    // a space after the semicolon
    const e40 = {
      kind_detail: "motorway",
      ref: "A 4; E 40",
      network_1: "e-road",
      shield_text_1: "E40",
    };
    expect(texts("DE", e40, 10)).toEqual(["A4", "E40"]);
    // the LU A6 with its E numbers on the relations and the ref once more
    const a6 = { ref: "A6", network_1: "e-road", shield_text_1: "E25", network_2: "e-road" };
    expect(
      texts("LU", { ...a6, shield_text_2: "E25", network_3: "e-road", shield_text_3: "E44" }, 10),
    ).toEqual(["A6", "E25", "E44"]);
  });

  it("Bavarian district roads: three capitals, white from zoom 13; exits and names aren't", () => {
    expect(looks("DE", { kind_detail: "tertiary", ref: "HAS 23" })).toEqual([["HAS23", "white"]]);
    expect(texts("DE", { kind_detail: "tertiary", ref: "HAS 23" }, 12)).toEqual([]);
    expect(texts("DE", { kind_detail: "tertiary", ref: "NEA 12" }, 13)).toEqual(["NEA12"]);
    expect(texts("DE", { kind_detail: "motorway_link", ref: "Ast 9 A 10" }, 16)).toEqual([]);
    expect(texts("DE", { kind_detail: "residential", ref: "KT-01" }, 16)).toEqual([]);
    expect(texts("DE", { ref: "143-lollar" }, 16)).toEqual([]);
    expect(texts("DE", { ref: "Am Bach" }, 16)).toEqual([]);
  });

  it("a one-letter relation number isn't a road number, a one-digit one is", () => {
    // LU N7 pieces without a ref of their own: like the N12's "12"
    expect(texts("LU", { kind_detail: "primary", shield_text: "7" }, 13)).toEqual(["7"]);
    expect(texts("LU", { kind_detail: "primary", shield_text: "12" }, 13)).toEqual(["12"]);
    // Zum Eichbach: the road's L 877, and "R" from a cycle route relation
    expect(texts("DE", { kind_detail: "secondary", ref: "L 877", shield_text: "R" }, 12)).toEqual([
      "L877",
    ]);
  });

  it("a relation's list of numbers isn't a number, and doesn't hide the road's E number", () => {
    const hainaut = {
      kind_detail: "motorway",
      shield_text: "A8;A16;A7;A15;E42;E19;E429",
      network_2: "e-road",
      shield_text_2: "E42",
    };
    expect(texts("BE", hainaut, 16)).toEqual(["E42"]);
  });

  it("only the space after the letters goes; tiers count the text on the shield", () => {
    expect(texts("DE", { ref: "L 170 R", shield_text: "B51" }, 16)).toEqual(["B51", "L170 R"]);
    expect(texts("DE", { ref: "St 2240" }, 16)).toEqual(["St2240"]);
    // a space after a digit stays
    expect(texts("NL", { ref: "N9 Zuid" }, 16)).toEqual(["N9 Zuid"]);
    // N 1–N 99 are national roads in Belgium, from zoom 9, with or without the space
    expect(texts("BE", { ref: "N 99" }, 9)).toEqual(["N99"]);
    expect(texts("BE", { ref: "N 199" }, 10)).toEqual([]);
    // a suffix counts as a digit for the tier
    expect(texts("BE", { ref: "N34z" }, 10)).toEqual([]);
    expect(texts("BE", { ref: "N34z" }, 11)).toEqual(["N34z"]);
  });

  it("Luxembourg: A and B blue, N red, CR yellow", () => {
    expect(looks("LU", { kind_detail: "motorway", ref: "A1" })).toEqual([["A1", "blue"]]);
    expect(looks("LU", { kind_detail: "primary", ref: "N7" })).toEqual([["N7", "red"]]);
    expect(looks("LU", { kind_detail: "secondary", ref: "CR102" })).toEqual([["CR102", "yellow"]]);
  });

  it("read a road's properties only so often (MapLibre doesn't cache a `var`)", () => {
    // every number and both kinds of E numbers: the most expensive roads there are
    const road = {
      kind: "highway",
      kind_detail: "motorway",
      ref: "A 3;A 4;E 35",
      shield_text: "A59",
      network_3: "e-road",
      shield_text_3: "E40",
      network_4: "e-road",
      shield_text_4: "E41",
    };
    const onlyE = {
      ...road,
      ref: "E 19;E 34;E 40",
      shield_text: "",
      network_1: "e-road",
      shield_text_1: "E42",
    };
    // Counts the work rather than timing it: a `var` read again evaluates its expression again,
    // and that reads the road's properties again. A wall-clock limit failed whenever the machine
    // was busy (a road took 26-90 ms under load, 3-5 ms on a quiet one).
    const reads = (country: ShieldCountry, properties: Props, zoom: number) => {
      const parsed = shieldSlots(country).flatMap((slot) => {
        const l = layer(country, slot);
        return ["text-field", "icon-image", "text-offset"]
          .filter((name) => l.layout[name])
          .map((name) => {
            const spec = (latest.layout_symbol as unknown as Record<string, unknown>)[name];
            const p = createPropertyExpression(l.layout[name], name, spec as never);
            if (p.result !== "success") throw new Error(name);
            return p.value;
          });
      });
      let count = 0;
      const counted = new Proxy(properties, {
        get: (target, key) => {
          count++;
          return Reflect.get(target, key);
        },
      });
      const feature = { type: "LineString", properties: counted, geometry: [] } as never;
      for (const p of parsed) p.evaluate({ zoom }, feature);
      return count;
    };
    // At zoom 12: DE 8,300 and 6,000 reads, BE 14,700 and 10,300 (zoom 10, where Germany adds
    // the E shields: up to 12,000); a road with one number ~1,100. The layered `let`s before read
    // 1.3 million (DE) and 4.1 million (BE) times, took 120 ms and more, and Köln's tiles never
    // finished loading. The limit sits between the two. (Measured on both: 0.2–0.4 µs of
    // evaluating per read, so roughly 20 ms; a new kind of expression may cost more per read.)
    for (const country of ["DE", "BE"] as const) {
      for (const properties of [road, onlyE]) {
        for (const zoom of [10, 12]) {
          const n = reads(country, properties, zoom);
          expect(n, `${country} z${zoom}`).toBeGreaterThan(0); // MapLibre reads through the proxy
          expect(n, `${country} z${zoom}`).toBeLessThan(50_000);
        }
      }
    }
  });

  it("elsewhere one neutral shield, by road class", () => {
    expect(looks("other", { kind_detail: "motorway", ref: "A 1" })).toEqual([["A1", "white"]]);
    expect(texts("other", { kind_detail: "motorway", ref: "A 1" }, 6)).toEqual(["A1"]);
    expect(texts("other", { kind_detail: "tertiary", ref: "D 12" }, 12)).toEqual([]);
  });

  it("at most three shields; a name-like or too long ref isn't drawn as a road number", () => {
    expect(texts("DE", { ref: "B 1;B 2;B 3;B 4" }, 16)).toEqual(["B1", "B2", "B3"]);
    expect(texts("DE", { ref: "Am Bach" }, 16)).toEqual([]);
    expect(texts("DE", { ref: "Ortsumgehung Nord" }, 16)).toEqual([]);
  });

  // last: it checks the roads of all the tests above
  it("the shields' own tiles show the same shields (web map, shieldTileLayers)", () => {
    const tileLayers = shieldTileLayers("test") as unknown as (ShieldLayer & { id: string })[];
    /** The shields of the tile layers for the properties the build gives a road. */
    const fromTiles = (country: ShieldCountry, road: Props, zoom: number) => {
      const properties = shieldProps(country, road, zoom);
      if (!properties) return [];
      const out: [string, string, number][] = [];
      // slot 1, 2, 3, then the neutral one (one slot)
      for (const l of tileLayers.toReversed()) {
        if (!evaluate(l.filter, properties, zoom)) continue;
        const text = String(layout(l, "text-field", properties, zoom));
        const icon = layout(l, "icon-image", properties, zoom) as { name: string };
        const offset = l.layout["text-offset"]
          ? (layout(l, "text-offset", properties, zoom) as number[])
          : [0, 0];
        // the text's colour goes by the shield's colour, as in shieldLayers
        const formatted = layout(l, "text-field", properties, zoom) as {
          sections: { textColor: { toString(): string } }[];
        };
        const color = icon.name.replace("shield-", "") as keyof typeof SHIELD_COLORS;
        expect(formatted.sections[0]?.textColor.toString()).toBe(
          Color.parse(SHIELD_COLORS[color].text)?.toString(),
        );
        out.push([text, color, offset[0] as number]);
      }
      return out;
    };
    expect(roads.size).toBeGreaterThan(40);
    // a zoom of each tier (ZOOM_CODES), and one beyond the basemap's last
    for (const [country, road] of roads.values())
      for (const zoom of [6, 9, 11, 13, 16])
        expect(
          fromTiles(country, road, zoom),
          `${country} z${zoom} ${JSON.stringify(road)}`,
        ).toEqual(shields(country, road, zoom));
    // one layer per slot, and the neutral shields on top (placed first, as before)
    expect(tileLayers.map((l) => l.id)).toEqual([
      "roads_shields_3",
      "roads_shields_2",
      "roads_shields_1",
      "roads_shields",
    ]);
  }, 20_000);
});
