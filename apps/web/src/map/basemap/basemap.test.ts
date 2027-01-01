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
import { describe, expect, it, vi } from "vitest";
import { buildStyle, SHIELD_TILES_SOURCE, type StyleOptions } from "../style.ts";
import { SHIELD_LOOKS, type ShieldLook } from "./palette.ts";
import {
  DETAIL_ICONS,
  EXTRA_POI_KINDS,
  POI_KINDS,
  poiFilter,
  poiIcon,
  poiSprites,
} from "./pois.ts";
import { SHIELD_TABLE, shieldRow } from "./shield-table.ts";
import { shieldCountry, shieldProps } from "./shield-values.ts";
import {
  NEUTRAL,
  SHIELD_CHAR_EM,
  SHIELD_MARGIN_X,
  shieldLayers,
  shieldSlots,
  shieldSprites,
  shieldTileLayers,
} from "./shields.ts";
import { SPRITE_VERSION } from "./sprite-version.ts";
import { tileLine } from "./test-lines.ts";

// CPU-bound tests: they parse the shield layers' large expressions. Alone they take up to 1.5 s,
// but on the shared machine under load (pnpm check in other worktrees) they took 5-8.5 s and
// failed Vitest's 5 s default. A hanging test still fails, after a minute.
vi.setConfig({ testTimeout: 60_000 });

type Props = Record<string, string | number | boolean>;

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
    { dark: false, base: "map", terrain: false, tilted: false, origin: "https://owm.test" },
    { dark: true, base: "map", terrain: false, tilted: false, origin: "https://owm.test" },
    {
      dark: true,
      base: "map",
      terrain: true,
      tilted: true,
      driving3d: true,
      origin: "https://owm.test",
    },
    { dark: false, base: "satellite", terrain: true, tilted: true, origin: "https://owm.test" },
    { dark: false, base: "map", terrain: true, tilted: true, origin: "https://owm.test" },
    // every map layer the user can switch on
    {
      dark: true,
      base: "map",
      terrain: false,
      tilted: false,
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

  it("the shields come from their own tiles, outside the region from the world overview", () => {
    const { layers, sources } = buildStyle(variants[0] as StyleOptions);
    expect(layers.map((l) => l.id).filter((id) => id.includes("roads_shields"))).toEqual([
      "roads_shields_3",
      "roads_shields_2",
      "roads_shields_1",
      "backdrop-roads_shields",
      "roads_shields",
    ]);
    expect(sources[SHIELD_TILES_SOURCE]).toEqual({
      type: "vector",
      url: "pmtiles://https://owm.test/tiles/shields.pmtiles",
    });
    // no country's outline in the browser's style
    const backdrop = layers.find((l) => l.id === "backdrop-roads_shields") as { filter: unknown };
    expect(JSON.stringify(backdrop.filter).length).toBeLessThan(2000);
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
    expect(shown({ kind: "fire_station" }, 18)).toBe(false);
    expect(shown({ kind: "restaurant" }, 18)).toBe(false);
  });

  it("draws playgrounds only from the layer that checks access, even when both have a point", () => {
    const filter = poiFilter(EXTRA_POI_KINDS);
    const playgrounds: Props[] = [{ kind: "playground" }, { kind: "playground", name: "Park" }];
    for (const props of playgrounds) {
      const from = props.name ? 16 : 17;
      expect(shown(props, 18)).toBe(false);
      expect(evaluate(filter, props, from - 0.1)).toBe(false);
      expect(evaluate(filter, props, from)).toBe(true);
      expect(evaluate(poiIcon(EXTRA_POI_KINDS), props)).toBe("poi:nature:maki:playground");
    }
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
    // toilets mapped as an area, which the basemap leaves out unnamed
    expect(extra({ kind: "toilets" }, 17)).toBe(true);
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
  const byCountry = new Map<string, ShieldLayer[]>();
  const layer = (country: string, slot: number) => {
    let layers = byCountry.get(country);
    if (!layers) {
      const row = shieldRow(country);
      layers = shieldLayers("test", row).toReversed() as unknown as ShieldLayer[];
      byCountry.set(country, layers);
    }
    return layers[slot] as ShieldLayer;
  };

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

  /** The shields a road shows at a zoom, slot by slot: [text, look, x offset (ems)]. */
  /** Every road the tests below look at, and in which country, for the last one. */
  const roads = new Map<string, [string, Props]>();
  function shields(country: string, road: Props, zoom = 16): [string, string, number][] {
    const properties = { kind: "major_road", ...road };
    roads.set(JSON.stringify([country, properties]), [country, properties]);
    const out: [string, string, number][] = [];
    for (const slot of shieldSlots(shieldRow(country))) {
      const l = layer(country, slot);
      const passes = evaluate(l.filter, properties, zoom) === true;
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
  /** Only the texts and looks. */
  const looks = (country: string, properties: Props, zoom = 16) =>
    shields(country, properties, zoom).map(([text, color]) => [text, color]);
  const texts = (country: string, properties: Props, zoom: number) =>
    shields(country, properties, zoom).map(([text]) => text);

  it("Germany: Autobahn blue, Bundesstraße yellow, L and K white, E green and second", () => {
    expect(
      looks(
        "de",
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
      ["A8", "blue-hex"],
      ["E52", "green"],
    ]);
    expect(looks("de", { kind: "major_road", kind_detail: "primary", ref: "B 10;B 14" })).toEqual([
      ["B10", "yellow"],
      ["B14", "yellow"],
    ]);
    expect(looks("de", { kind_detail: "secondary", ref: "L 253" })).toEqual([["L253", "white"]]);
    expect(looks("de", { kind_detail: "tertiary", ref: "K 6742" })).toEqual([["K6742", "white"]]);
    // Augsburg district roads start with "A" too, but aren't motorways
    expect(looks("de", { kind_detail: "tertiary", ref: "A 23" })).toEqual([["A23", "white"]]);
  });

  it("Germany: Autobahn numbers from zoom 6, Bundesstraßen 9, Landesstraßen 11, Kreisstraßen 13", () => {
    const from = (properties: Props) =>
      [6, 7, 8, 9, 10, 11, 12, 13].find((z) => texts("de", properties, z).length > 0);
    expect(from({ kind_detail: "motorway", ref: "A 81" })).toBe(6);
    expect(from({ kind_detail: "primary", ref: "B 312" })).toBe(9);
    expect(from({ kind_detail: "secondary", ref: "L 253" })).toBe(11);
    expect(from({ kind_detail: "tertiary", ref: "K 6742" })).toBe(13);
    expect(texts("de", { kind_detail: "primary", ref: "B 312" }, 8.9)).toEqual([]);
  });

  it("E numbers give way to the national ones from zoom 11, except in Belgium", () => {
    const a8 = { kind_detail: "motorway", ref: "A 8", network_2: "e-road", shield_text_2: "E52" };
    expect(texts("de", a8, 10)).toEqual(["A8", "E52"]);
    expect(shields("de", a8, 11)).toEqual([["A8", "blue-hex", 0]]);
    expect(texts("nl", { kind_detail: "motorway", ref: "A2;E25" }, 11)).toEqual(["A2"]);
    expect(texts("lu", { kind_detail: "motorway", ref: "A6;E25;E44" }, 16)).toEqual(["A6"]);
    // on the Belgian signs the E number comes first
    expect(texts("be", { kind_detail: "motorway", ref: "A10;E40" }, 16)).toEqual(["E40", "A10"]);
    // a road with only E numbers keeps them
    expect(texts("de", { kind_detail: "motorway", ref: "E 40" }, 16)).toEqual(["E40"]);
    const onlyE = {
      kind_detail: "motorway",
      ref: "E 40",
      network_1: "e-road",
      shield_text_1: "E44",
    };
    expect(texts("de", onlyE, 16)).toEqual(["E40", "E44"]);
  });

  it("each number from its own zoom: no gap where a later one isn't shown yet", () => {
    const road = { kind_detail: "secondary", ref: "K 1;B 10" };
    // only B 10, centred on the line
    expect(shields("de", road, 9)).toEqual([["B10", "yellow", 0]]);
    // and the second slot draws nothing: no text, no empty shield
    const hidden = { kind: "major_road", ...road };
    expect(String(layout(layer("de", 1), "text-field", hidden, 9))).toBe("");
    expect(layout(layer("de", 1), "icon-image", hidden, 9)).toBeNull();
    expect(texts("de", road, 13)).toEqual(["K1", "B10"]);
    const motorway = { kind_detail: "motorway", ref: "A 8;B 10" };
    expect(texts("de", motorway, 8)).toEqual(["A8"]);
    expect(texts("de", motorway, 9)).toEqual(["A8", "B10"]);
  });

  it("several shields side by side around the line, the first on the left", () => {
    const [first, second] = shields("de", { ref: "B 10;B 14" });
    expect(first?.[2]).toBeLessThan(0);
    expect(second?.[2]).toBeGreaterThan(0);
    expect(first?.[2]).toBeCloseTo(-(second?.[2] as number));
    const three = shields("de", { ref: "B 1;B 2;B 3" });
    expect(three.map(([, , x]) => Math.sign(x))).toEqual([-1, 0, 1]);
    // shields of different lengths: the group's outer edges are equally far from the anchor
    // (a shield is SHIELD_CHAR_EM per character wide, plus the same padding on every shield)
    for (const ref of ["A 8;E 531", "B 1;B 312", "B 1;B 27;B 312", "B 312;B 1;B 27"]) {
      const group = shields("de", { ref, kind_detail: "motorway" }, 10);
      const half = ([text, , x]: [string, string, number], side: number) =>
        x + (side * text.length * SHIELD_CHAR_EM) / 2;
      const left = half(group[0] as [string, string, number], -1);
      const right = half(group.at(-1) as [string, string, number], 1);
      expect(left, ref).toBeCloseTo(-right, 2);
    }
  });

  it("Netherlands: A red, N yellow, S outlined", () => {
    expect(looks("nl", { kind_detail: "motorway", ref: "A2;E25" }, 10)).toEqual([
      ["A2", "red"],
      ["E25", "green"],
    ]);
    expect(looks("nl", { kind_detail: "primary", ref: "N230" })).toEqual([["N230", "yellow"]]);
    expect(looks("nl", { kind_detail: "secondary", ref: "S100" })).toEqual([["S100", "outlined"]]);
    expect(texts("nl", { ref: "N2" }, 9)).toEqual(["N2"]);
    expect(texts("nl", { ref: "N230" }, 10)).toEqual([]);
    expect(texts("nl", { ref: "N230" }, 11)).toEqual(["N230"]);
  });

  it("Belgium: the E number first, N blue, R outlined; three numbers without an E number", () => {
    expect(looks("be", { kind_detail: "motorway", ref: "A10;E40" })).toEqual([
      ["E40", "green"],
      ["A10", "outlined"],
    ]);
    expect(looks("be", { kind_detail: "primary", ref: "N9" })).toEqual([["N9", "blue"]]);
    expect(looks("be", { kind_detail: "trunk", ref: "R0" })).toEqual([["R0", "outlined"]]);
    expect(texts("be", { ref: "N9;N460;N466" }, 16)).toEqual(["N9", "N460", "N466"]);
  });

  it("numbers from the route relations too: shield_text, two E numbers, no repeats", () => {
    // Liège: the way says only E25, the relation A602 (in Belgium the E number first)
    expect(looks("be", { kind_detail: "motorway", ref: "E25", shield_text: "A602" })).toEqual([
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
    expect(texts("lu", a6, 10)).toEqual(["A6", "E25", "E44"]);
    // the same number in the ref and the relation once
    const a8 = {
      kind_detail: "motorway",
      ref: "A 8",
      shield_text: "A8",
      network_1: "e-road",
      shield_text_1: "E52",
    };
    expect(texts("de", a8, 10)).toEqual(["A8", "E52"]);
    expect(texts("de", { ...a8, ref: "A 8;E 52" }, 10)).toEqual(["A8", "E52"]);
    // "A8" isn't part of "A81"; the relation's number first
    expect(texts("nl", { ref: "A81", shield_text: "A8" }, 16)).toEqual(["A8", "A81"]);
  });

  it("route relations, as in the tiles: the national number survives three E numbers", () => {
    // Liège A3: three E numbers in the ref, the national number only on the relation
    const a3 = {
      kind_detail: "motorway",
      ref: "E25;E40;E42",
      shield_text: "A3",
      network_1: "BE:A-road",
    };
    expect(texts("be", a3, 16)).toEqual(["E25", "E40", "A3"]);
    // a bare relation number on a road with a ref is the ref's number without its letters
    const ring = { kind_detail: "motorway", ref: "R1", shield_text: "1" };
    expect(texts("be", { ...ring, network_2: "e-road", shield_text_2: "E34" }, 16)).toEqual([
      "E34",
      "R1",
    ]);
    expect(
      texts("lu", { ref: "N 12;N 15", shield_text: "12", network_1: "LU:N-road" }, 16),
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
    expect(texts("de", koeln, 10)).toEqual(["A3", "A4", "E35"]);
    // the relation's "A3" is the ref's "A 3": it doesn't push out the third number
    expect(texts("de", { ...koeln, ref: "A 3;A 4;A 59" }, 10)).toEqual(["A3", "A4", "A59"]);
    expect(texts("de", { ref: "B 7;B 8;B 1", shield_text: "B7" }, 16)).toEqual(["B7", "B8", "B1"]);
    // the relation's number matching a later ref number: once (Köln, B 9 / B 51)
    expect(texts("de", { ref: "B 9;B 51", shield_text: "B51" }, 16)).toEqual(["B9", "B51"]);
    expect(texts("de", { ...koeln, ref: "A 3" }, 10)).toEqual(["A3", "E35", "E40"]);
  });

  it("a number shows once, however often the ref and the relations have it", () => {
    expect(texts("de", { ref: "B 7;B7;B 8" }, 16)).toEqual(["B7", "B8"]);
    expect(texts("be", { ref: "N9;N9;B 14" }, 16)).toEqual(["N9", "B14"]);
    expect(texts("be", { ref: "E40;N 12;E 40" }, 16)).toEqual(["E40", "N12"]);
    const twice = {
      kind_detail: "motorway",
      network_1: "e-road",
      shield_text_1: "E52",
      network_2: "e-road",
    };
    expect(texts("de", { ref: "A 1", ...twice, shield_text_2: "E52" }, 10)).toEqual(["A1", "E52"]);
    const lu = {
      network_1: "e-road",
      shield_text_1: "E25",
      network_2: "e-road",
      shield_text_2: "E25",
    };
    expect(
      texts("lu", { ref: "A 6;E 25", ...lu, network_3: "e-road", shield_text_3: "E44" }, 10),
    ).toEqual(["A6", "E25", "E44"]);
    // the ref's E number and two relations with it: the next E number still shows
    const twoE40 = {
      network_1: "e-road",
      shield_text_1: "E40",
      network_2: "e-road",
      shield_text_2: "E40",
    };
    expect(
      texts("de", { ref: "E 40", ...twoE40, network_3: "e-road", shield_text_3: "E44" }, 16),
    ).toEqual(["E40", "E44"]);
    // a space after the semicolon
    const e40 = {
      kind_detail: "motorway",
      ref: "A 4; E 40",
      network_1: "e-road",
      shield_text_1: "E40",
    };
    expect(texts("de", e40, 10)).toEqual(["A4", "E40"]);
    // the LU A6 with its E numbers on the relations and the ref once more
    const a6 = { ref: "A6", network_1: "e-road", shield_text_1: "E25", network_2: "e-road" };
    expect(
      texts("lu", { ...a6, shield_text_2: "E25", network_3: "e-road", shield_text_3: "E44" }, 10),
    ).toEqual(["A6", "E25", "E44"]);
  });

  it("Bavarian district roads: three capitals, white from zoom 13; exits and names aren't", () => {
    expect(looks("de", { kind_detail: "tertiary", ref: "HAS 23" })).toEqual([["HAS23", "white"]]);
    expect(texts("de", { kind_detail: "tertiary", ref: "HAS 23" }, 12)).toEqual([]);
    expect(texts("de", { kind_detail: "tertiary", ref: "NEA 12" }, 13)).toEqual(["NEA12"]);
    expect(texts("de", { kind_detail: "motorway_link", ref: "Ast 9 A 10" }, 16)).toEqual([]);
    expect(texts("de", { kind_detail: "residential", ref: "KT-01" }, 16)).toEqual([]);
    expect(texts("de", { ref: "143-lollar" }, 16)).toEqual([]);
    expect(texts("de", { ref: "Am Bach" }, 16)).toEqual([]);
  });

  it("a one-letter relation number isn't a road number, a one-digit one is", () => {
    // LU N7 pieces without a ref of their own: like the N12's "12"
    expect(texts("lu", { kind_detail: "primary", shield_text: "7" }, 13)).toEqual(["7"]);
    expect(texts("lu", { kind_detail: "primary", shield_text: "12" }, 13)).toEqual(["12"]);
    // Zum Eichbach: the road's L 877, and "R" from a cycle route relation
    expect(texts("de", { kind_detail: "secondary", ref: "L 877", shield_text: "R" }, 12)).toEqual([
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
    expect(texts("be", hainaut, 16)).toEqual(["E42"]);
  });

  it("only the space after the letters goes; tiers count the text on the shield", () => {
    expect(texts("de", { ref: "L 170 R", shield_text: "B51" }, 16)).toEqual(["B51", "L170 R"]);
    expect(texts("de", { ref: "St 2240" }, 16)).toEqual(["St2240"]);
    // a space after a digit stays
    expect(texts("nl", { ref: "N9 Zuid" }, 16)).toEqual(["N9 Zuid"]);
    // N 1–N 99 are national roads in Belgium, from zoom 9, with or without the space
    expect(texts("be", { ref: "N 99" }, 9)).toEqual(["N99"]);
    expect(texts("be", { ref: "N 199" }, 10)).toEqual([]);
    // a suffix counts as a digit for the tier
    expect(texts("be", { ref: "N34z" }, 10)).toEqual([]);
    expect(texts("be", { ref: "N34z" }, 11)).toEqual(["N34z"]);
  });

  it("Luxembourg: A and B blue, N red, CR yellow", () => {
    expect(looks("lu", { kind_detail: "motorway", ref: "A1" })).toEqual([["A1", "blue"]]);
    expect(looks("lu", { kind_detail: "primary", ref: "N7" })).toEqual([["N7", "red"]]);
    expect(looks("lu", { kind_detail: "secondary", ref: "CR102" })).toEqual([["CR102", "yellow"]]);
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
    const reads = (country: string, properties: Props, zoom: number) => {
      const parsed = shieldSlots(shieldRow(country)).flatMap((slot) => {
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
    for (const country of ["de", "be"] as const) {
      for (const properties of [road, onlyE]) {
        for (const zoom of [10, 12]) {
          const n = reads(country, properties, zoom);
          expect(n, `${country} z${zoom}`).toBeGreaterThan(0); // MapLibre reads through the proxy
          expect(n, `${country} z${zoom}`).toBeLessThan(50_000);
        }
      }
    }
  });

  /** What each kind of road number looks like: country, road class, ref, look, first zoom. */
  const signs: [string, string, string, ShieldLook, number][] = [
    ["at", "motorway", "A 1", "blue", 6],
    ["at", "motorway", "S 5", "blue", 6],
    ["at", "primary", "B 1", "blue", 9],
    ["at", "secondary", "L 117", "outlined", 11],
    ["ch", "motorway", "A1", "red-hex", 6],
    ["ch", "primary", "3", "blue", 9],
    ["li", "primary", "28", "blue", 9],
    ["fr", "motorway", "A 64", "red", 6],
    ["fr", "trunk", "N 20", "red", 9],
    ["fr", "primary", "D 820", "yellow", 9],
    ["fr", "secondary", "D 632", "yellow", 11],
    ["fr", "tertiary", "D 24", "yellow", 13],
    ["es", "motorway", "AP-7", "blue", 6],
    ["es", "motorway", "N-420", "blue", 6],
    ["es", "primary", "N-340", "red", 9],
    ["es", "trunk", "C-37", "orange", 9],
    ["es", "primary", "A-376", "green", 9],
    ["es", "tertiary", "CHA-1", "yellow", 13],
    ["pt", "motorway", "IP 4", "green", 6],
    ["pt", "primary", "EN 306-1", "outlined", 9],
    ["pl", "motorway", "S8", "red", 6],
    ["pl", "primary", "91", "red", 9],
    ["pl", "primary", "488", "yellow", 9],
    ["pl", "secondary", "703", "yellow", 11],
    ["gb", "motorway", "M25", "blue", 6],
    ["gb", "motorway", "A1(M)", "blue", 6],
    ["gb", "trunk", "A1", "green-gold", 9],
    ["gb", "primary", "A76", "outlined", 9],
    ["gb", "secondary", "B156", "outlined", 11],
    ["ie", "primary", "N62", "green-gold", 9],
    ["cz", "motorway", "D1", "red", 6],
    ["cz", "secondary", "388", "blue", 11],
    ["hu", "primary", "7", "green", 9],
    ["it", "motorway", "A14", "green-cut", 6],
    ["it", "trunk", "SS3bis", "blue", 9],
    ["it", "primary", "SP17", "blue", 9],
    ["it", "secondary", "SP12", "blue", 11],
    ["it", "tertiary", "SP12", "blue", 13],
    ["bg", "motorway", "А1", "green", 6],
    ["me", "motorway", "A-1", "green", 6],
    ["hr", "secondary", "3009", "yellow", 11],
    ["si", "primary", "4", "yellow", 9],
    ["ba", "trunk", "M-17", "blue", 9],
    ["gr", "motorway", "Α1", "green-hex", 6],
    ["gr", "primary", "ΕΟ1", "blue", 9],
    ["cy", "motorway", "A6", "gold-hex", 6],
    // no E number: a class of road in Cyprus
    ["cy", "secondary", "E802", "blue-gold", 11],
    ["tr", "motorway", "O-4", "orange-hex", 6],
    ["tr", "trunk", "D 200", "blue", 9],
    ["ua", "motorway", "М-03", "green", 6],
    ["ua", "trunk", "М-05", "blue", 6],
    ["ua", "secondary", "Т-10-06", "white", 11],
    ["by", "primary", "Р65", "red", 9],
    ["no", "trunk", "7", "green", 9],
    ["no", "primary", "284", "outlined", 9],
    ["se", "motorway", "E 20", "green", 6],
    ["se", "secondary", "243", "blue", 11],
    ["fi", "trunk", "3", "red", 9],
    ["fi", "trunk", "12", "red", 9],
    ["fi", "primary", "65", "yellow", 9],
    ["fi", "secondary", "308", "outlined", 11],
    ["fi", "secondary", "2774", "blue", 13],
    ["dk", "primary", "28", "yellow", 9],
    ["dk", "secondary", "417", "outlined", 11],
    ["ee", "trunk", "2", "red", 9],
    ["ee", "secondary", "15", "yellow", 11],
    ["lt", "primary", "141", "yellow", 9],
    ["lt", "secondary", "1907", "blue", 11],
    ["ro", "secondary", "DJ679", "blue", 11],
    ["ro", "motorway", "DEx 12", "red", 6],
    ["xk", "motorway", "R 7", "green-hex", 6],
    ["xk", "secondary", "R-105", "white", 11],
  ];
  it("each country's numbers look like its signs, from the zoom of their network", () => {
    for (const [country, kind_detail, ref, look, zoom] of signs) {
      const from = [6, 9, 11, 13].find((z) => texts(country, { kind_detail, ref }, z).length > 0);
      const shown = looks(country, { kind_detail, ref }).map(([, l]) => l);
      expect([country, ref, shown, from]).toEqual([country, ref, [look], zoom]);
    }
  });

  it("every country of the table has a source and says what it has none for", () => {
    for (const [country, { rules, source, unsourced }] of Object.entries(SHIELD_TABLE)) {
      expect(source.length, country).toBeGreaterThan(0);
      for (const url of source) expect(url, country).toMatch(/^https:\/\/[^ ]+$/);
      // a neutral shield in the rules is one without a source
      if (rules.some(([, look]) => look === "white")) expect(unsourced, country).toBeTruthy();
    }
  });

  it("a hyphen only where the country writes one", () => {
    // the hyphen stays, and is no digit
    expect(looks("es", { kind_detail: "primary", ref: "N-340" })).toEqual([["N-340", "red"]]);
    expect(texts("es", { kind_detail: "residential", ref: "Calle-Mayor 1" }, 16)).toEqual([]);
    expect(texts("de", { kind_detail: "residential", ref: "KT-01" }, 16)).toEqual([]);
  });

  it("British and Irish signs have no E numbers", () => {
    const m1 = { kind_detail: "motorway", ref: "M1", network_1: "e-road", shield_text_1: "E13" };
    for (const country of ["gb", "ie"]) {
      for (const zoom of [6, 10, 16]) expect(texts(country, m1, zoom)).toEqual(["M1"]);
    }
    expect(texts("fr", { ...m1, ref: "A 26" }, 10)).toEqual(["A26", "E13"]);
  });

  it("the country is where the middle of the road piece is", () => {
    const at = (...line: [number, number][]) => {
      const { geometry, tile } = tileLine(line);
      return shieldCountry(geometry, 8192, tile);
    };
    expect(at([6.95, 50.94], [6.97, 50.95])).toBe("de");
    // Aachen–Vaals: most of it in Germany, then in the Netherlands
    expect(at([6.09, 50.775], [6.0, 50.77])).toBe("de");
    expect(at([6.03, 50.775], [5.98, 50.77])).toBe("nl");
    // by length, not by points
    expect(at([6.09, 50.775], [6.0901, 50.775], [6.0902, 50.775], [5.9, 50.77])).toBe("nl");
    expect(at([-20, 45], [-20.1, 45])).toBeUndefined();
  });

  it("the shield tiles name a colour that apps from before the later looks have", () => {
    const old = ["blue", "yellow", "white", "outlined", "red", "green"];
    const props = shieldProps("de", { kind: "highway", kind_detail: "motorway", ref: "A 8" }, 12);
    expect(props).toEqual({ text1: "A8", color1: "blue", look1: "blue-hex" });
    for (const look of Object.values(SHIELD_LOOKS))
      if ("like" in look) expect(old).toContain(look.like);
  });

  it("elsewhere one neutral shield, by road class", () => {
    expect(shieldRow(undefined)).toBe(NEUTRAL);
    expect(looks("other", { kind_detail: "motorway", ref: "A 1" })).toEqual([["A1", "white"]]);
    expect(texts("other", { kind_detail: "motorway", ref: "A 1" }, 6)).toEqual(["A1"]);
    expect(texts("other", { kind_detail: "tertiary", ref: "D 12" }, 12)).toEqual([]);
  });

  it("at most three shields; a name-like or too long ref isn't drawn as a road number", () => {
    expect(texts("de", { ref: "B 1;B 2;B 3;B 4" }, 16)).toEqual(["B1", "B2", "B3"]);
    expect(texts("de", { ref: "Am Bach" }, 16)).toEqual([]);
    expect(texts("de", { ref: "Ortsumgehung Nord" }, 16)).toEqual([]);
  });

  // last: it checks the roads of all the tests above
  it("the shields' own tiles show the same shields (web map, shieldTileLayers)", () => {
    const tileLayers = shieldTileLayers("test") as unknown as (ShieldLayer & { id: string })[];
    /** The shields of the tile layers for the properties the build gives a road. */
    const fromTiles = (country: string, road: Props, zoom: number) => {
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
        // the text's colour goes by the shield's look, as in shieldLayers
        const formatted = layout(l, "text-field", properties, zoom) as {
          sections: { textColor: { toString(): string } }[];
        };
        const color = icon.name.replace("shield-", "") as ShieldLook;
        expect(formatted.sections[0]?.textColor.toString()).toBe(
          Color.parse(SHIELD_LOOKS[color].text)?.toString(),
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
  });
});
