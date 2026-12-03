import { readdirSync, readFileSync } from "node:fs";
import {
  createExpression,
  type ExpressionSpecification,
  validateStyleMin,
} from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { buildStyle, type StyleOptions } from "../style.ts";
import { DETAIL_ICONS, POI_KINDS, poiFilter, poiIcon, poiSprites } from "./pois.ts";
import { display, type ShieldCountry, shieldColor, shieldZoom, withSlots } from "./shields.ts";

type Props = Record<string, string | number | boolean>;

/** Evaluates a style expression for one feature at one zoom. */
function evaluate(expression: unknown, properties: Props, zoom = 18): unknown {
  const parsed = createExpression(expression, "test");
  if (parsed.result !== "success")
    throw new Error(parsed.value.map((e) => `${e.key}: ${e.message}`).join("\n"));
  return parsed.value.evaluate({ zoom }, { type: "Point", properties, geometry: [] } as never);
}

const ICONS = new URL("../../../map-icons/", import.meta.url);

describe("the map style", () => {
  const variants: StyleOptions[] = [
    { dark: false, base: "map", terrain: false, terrain3d: false, origin: "https://owm.test" },
    { dark: true, base: "map", terrain: false, terrain3d: false, origin: "https://owm.test" },
    { dark: false, base: "satellite", terrain: true, terrain3d: true, origin: "https://owm.test" },
  ];
  for (const options of variants) {
    it(`is valid (${options.base}${options.dark ? ", dark" : ""})`, () => {
      expect(validateStyleMin(buildStyle(options)).map((e) => e.message)).toEqual([]);
    });
  }

  it("stays small enough to load fast (every shield layer carries the country outlines)", () => {
    const size = JSON.stringify(buildStyle(variants[0] as StyleOptions)).length;
    expect(size).toBeLessThan(450_000);
  });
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

  it("kinds without a category are not drawn", () => {
    expect(shown({ kind: "bench", name: "Bank" }, 18)).toBe(false);
    expect(shown({ kind: "something_new", name: "X" }, 18)).toBe(false);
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
  /** The shields of a road: [text, colour, zoom from which the road's shields show]. */
  function shields(country: ShieldCountry, properties: Props): [string, string][] {
    const out: [string, string][] = [];
    for (const slot of [0, 1, 2]) {
      const s: ExpressionSpecification = ["var", `s${slot}`];
      const text = evaluate(withSlots(country, display(s)), properties) as string;
      if (!text) break;
      out.push([text, evaluate(withSlots(country, shieldColor(country, s)), properties) as string]);
    }
    return out;
  }
  const zoom = (country: ShieldCountry, properties: Props) =>
    evaluate(withSlots(country, shieldZoom(country, ["var", "s0"])), properties);

  it("Germany: Autobahn blue, Bundesstraße yellow, L and K white, E green and second", () => {
    expect(
      shields("DE", {
        kind_detail: "motorway",
        ref: "A 8",
        network_2: "e-road",
        shield_text_2: "E52",
      }),
    ).toEqual([
      ["A8", "blue"],
      ["E52", "green"],
    ]);
    expect(shields("DE", { kind_detail: "primary", ref: "B 10;B 14" })).toEqual([
      ["B10", "yellow"],
      ["B14", "yellow"],
    ]);
    expect(shields("DE", { kind_detail: "secondary", ref: "L 253" })).toEqual([["L253", "white"]]);
    expect(shields("DE", { kind_detail: "tertiary", ref: "K 6742" })).toEqual([["K6742", "white"]]);
    // Augsburg district roads start with "A" too, but aren't motorways
    expect(shields("DE", { kind_detail: "tertiary", ref: "A 23" })).toEqual([["A23", "white"]]);
  });

  it("Germany: motorways from zoom 6, Bundesstraßen 8, Landesstraßen 10, Kreisstraßen 12", () => {
    expect(zoom("DE", { kind_detail: "motorway", ref: "A 81" })).toBe(6);
    expect(zoom("DE", { kind_detail: "primary", ref: "B 312" })).toBe(8);
    expect(zoom("DE", { kind_detail: "secondary", ref: "L 253" })).toBe(10);
    expect(zoom("DE", { kind_detail: "tertiary", ref: "K 6742" })).toBe(12);
  });

  it("Netherlands: A red, N yellow, S outlined", () => {
    expect(shields("NL", { kind_detail: "motorway", ref: "A2;E25" })).toEqual([
      ["A2", "red"],
      ["E25", "green"],
    ]);
    expect(shields("NL", { kind_detail: "primary", ref: "N230" })).toEqual([["N230", "yellow"]]);
    expect(shields("NL", { kind_detail: "secondary", ref: "S100" })).toEqual([
      ["S100", "outlined"],
    ]);
    expect(zoom("NL", { ref: "N2" })).toBe(8);
    expect(zoom("NL", { ref: "N230" })).toBe(10);
  });

  it("Belgium: the E number first, N blue, R outlined", () => {
    expect(shields("BE", { kind_detail: "motorway", ref: "A10;E40" })).toEqual([
      ["E40", "green"],
      ["A10", "outlined"],
    ]);
    expect(shields("BE", { kind_detail: "primary", ref: "N9" })).toEqual([["N9", "blue"]]);
    expect(shields("BE", { kind_detail: "trunk", ref: "R0" })).toEqual([["R0", "outlined"]]);
  });

  it("Luxembourg: A and B blue, N red, CR yellow", () => {
    expect(shields("LU", { kind_detail: "motorway", ref: "A1" })).toEqual([["A1", "blue"]]);
    expect(shields("LU", { kind_detail: "primary", ref: "N7" })).toEqual([["N7", "red"]]);
    expect(shields("LU", { kind_detail: "secondary", ref: "CR102" })).toEqual([
      ["CR102", "yellow"],
    ]);
  });

  it("elsewhere one neutral shield", () => {
    expect(shields("other", { kind_detail: "motorway", ref: "A 1" })).toEqual([["A1", "white"]]);
  });

  it("at most three shields; a name-like ref isn't mistaken for a road number", () => {
    expect(shields("DE", { ref: "B 1;B 2;B 3;B 4" })).toHaveLength(3);
    expect(shields("DE", { ref: "Am Bach" })[0]?.[1]).toBe("white");
  });
});
