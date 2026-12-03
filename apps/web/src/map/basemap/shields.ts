/**
 * Road number shields (ADR 0015, docs/map-style.md#shields). Every road number gets a shield
 * coloured after its country and network, as on the road signs; each network tier appears from
 * its own zoom (motorways first, local roads last). A road with several numbers shows up to
 * three shields side by side; in Belgium, where the signs show E numbers first, the E shield
 * comes first.
 *
 * The country comes from the road's position (`within` the outlines in countries.ts): the
 * number alone doesn't tell, `A12` exists in Germany, the Netherlands and Belgium. Roads
 * outside the four countries, or crossing a border, get the neutral shield.
 *
 * Protomaps gives every road its `ref` ("B 10;B 14"), and E numbers of route relations as
 * `network_N = e-road` + `shield_text_N`.
 */
import type { ExpressionSpecification, FilterSpecification, LayerSpecification } from "maplibre-gl";
import { COUNTRY_OUTLINES, type Country } from "./countries.ts";
import { SHIELD_COLORS, type ShieldColor } from "./palette.ts";

export type ShieldCountry = Country | "other";

type E = ExpressionSpecification;
const v = (name: string): E => ["var", name];
const DETAIL: E = ["get", "kind_detail"];
const MOTORWAY = ["motorway", "motorway_link", "trunk", "trunk_link"];

/** Text size of the shields; widths below are in ems of it. */
const TEXT_SIZE = 10;
/** Horizontal padding of the shield around its text (px), see `icon-text-fit-padding`. */
const PAD_X = 4;
/** Average width of a character of Noto Sans Medium (ems): digits 0.57, capitals ~0.65. */
const CHAR_EM = 0.62;
/**
 * Space between two shields side by side (ems): more than the two collision paddings
 * (`icon-padding`, 2 px each), or the second shield hides the first.
 */
const GAP_EM = 0.5;

const first = (s: E, n: number): E => ["slice", s, 0, n];

/** `s` starts with `prefix` followed by a digit or a space ("A 8", "A8"; not "Am"). */
function prefixed(s: E, prefix: string): E {
  const starts = [" ", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].map((c) => prefix + c);
  return ["in", first(s, prefix.length + 1), ["literal", starts]];
}

const isE = (s: E): E => prefixed(s, "E");

/** A token of the ref without a leading space ("A 1; A 6"). */
function token(i: number): E {
  const raw: E = ["case", [">", ["length", v("r")], i], ["at", i, v("r")], ""];
  return [
    "let",
    "raw",
    raw,
    ["case", ["==", first(v("raw"), 1), " "], ["slice", v("raw"), 1], v("raw")],
  ];
}

/** The E number of a route relation, if the ref doesn't carry it. */
const E_FROM_NETWORK: E = [
  "case",
  ["==", ["get", "network_1"], "e-road"],
  ["coalesce", ["get", "shield_text_1"], ""],
  ["==", ["get", "network_2"], "e-road"],
  ["coalesce", ["get", "shield_text_2"], ""],
  ["==", ["get", "network_3"], "e-road"],
  ["coalesce", ["get", "shield_text_3"], ""],
  "",
];

/**
 * Binds `s0`, `s1`, `s2` (the shields, "" for none) around `body`: the road's numbers without
 * E numbers, then its E number; in Belgium the E number first.
 */
export function withSlots(country: ShieldCountry, body: E): E {
  const t = (i: number) => v(`t${i}`);
  // m: the token is a road number other than an E number; e: an E number
  const m = (i: number) => v(`m${i}`);
  const n0: E = ["case", m(0), t(0), m(1), t(1), m(2), t(2), ""];
  const n1: E = [
    "case",
    m(0),
    ["case", m(1), t(1), m(2), t(2), ""],
    m(1),
    ["case", m(2), t(2), ""],
    "",
  ];
  const n2: E = ["case", ["all", m(0), m(1), m(2)], t(2), ""];
  const e: E = ["case", v("e0"), t(0), v("e1"), t(1), v("e2"), t(2), E_FROM_NETWORK];
  const has = (name: string): E => ["!=", v(name), ""];
  const slots: E =
    country === "BE"
      ? [
          "let",
          "s0",
          ["case", has("e"), v("e"), v("n0")],
          "s1",
          ["case", has("e"), v("n0"), v("n1")],
          "s2",
          ["case", has("e"), v("n1"), ""],
          body,
        ]
      : [
          "let",
          "s0",
          ["case", has("n0"), v("n0"), v("e")],
          "s1",
          ["case", has("n0"), ["case", has("n1"), v("n1"), v("e")], ""],
          "s2",
          ["case", ["all", has("n0"), has("n1")], ["case", has("n2"), v("n2"), v("e")], ""],
          body,
        ];
  return [
    "let",
    "r",
    ["split", ["coalesce", ["get", "ref"], ["get", "shield_text"], ""], ";"],
    [
      "let",
      "t0",
      token(0),
      "t1",
      token(1),
      "t2",
      token(2),
      [
        "let",
        "e0",
        isE(t(0)),
        "e1",
        isE(t(1)),
        "e2",
        isE(t(2)),
        [
          "let",
          "m0",
          ["all", ["!=", t(0), ""], ["!", v("e0")]],
          "m1",
          ["all", ["!=", t(1), ""], ["!", v("e1")]],
          "m2",
          ["all", ["!=", t(2), ""], ["!", v("e2")]],
          ["let", "n0", n0, "n1", n1, "n2", n2, "e", e, slots],
        ],
      ],
    ],
  ];
}

/** The text on a shield: the number without its first space ("B 312" → "B312"). */
export function display(s: E): E {
  return [
    "let",
    "space",
    ["index-of", " ", s],
    [
      "case",
      [">=", v("space"), 0],
      ["concat", ["slice", s, 0, v("space")], ["slice", s, ["+", v("space"), 1]]],
      s,
    ],
  ];
}

/** Which shield a number gets, by country and network. */
export function shieldColor(country: ShieldCountry, s: E): E {
  const p = (prefix: string) => prefixed(s, prefix);
  const rules: Record<ShieldCountry, E> = {
    // Zeichen 405 (Autobahn: white on blue), 406 (Bundesstraße: black on yellow). L/K have no
    // number plates: neutral. In the Augsburg district Kreisstraßen also start with "A ".
    DE: [
      "case",
      ["all", p("A"), ["in", DETAIL, ["literal", MOTORWAY]]],
      "blue",
      p("B"),
      "yellow",
      "white",
    ],
    NL: ["case", p("A"), "red", p("N"), "yellow", p("S"), "outlined", "white"],
    BE: ["case", p("N"), "blue", ["any", p("A"), p("B"), p("R")], "outlined", "white"],
    LU: ["case", ["any", p("A"), p("B")], "blue", p("N"), "red", p("CR"), "yellow", "white"],
    other: ["literal", "white"],
  };
  return ["case", isE(s), "green", rules[country]];
}

/** The zoom from which a road's shields appear: motorway 6, national 8, regional 10, local 12. */
export function shieldZoom(country: ShieldCountry, s: E): E {
  const p = (prefix: string) => prefixed(s, prefix);
  // N1–N99 are national roads in NL and BE, three digits regional
  const short: E = ["<=", ["length", display(s)], 3];
  const rules: Record<ShieldCountry, E> = {
    DE: [
      "case",
      ["all", p("A"), ["in", DETAIL, ["literal", MOTORWAY]]],
      6,
      p("B"),
      8,
      ["any", p("L"), p("S"), p("St")],
      10,
      12,
    ],
    NL: ["case", p("A"), 6, ["all", p("N"), short], 8, p("N"), 10, 12],
    BE: ["case", p("A"), 6, ["all", p("N"), short], 8, ["any", p("N"), p("R"), p("B")], 10, 12],
    LU: ["case", p("A"), 6, ["any", p("B"), p("N")], 8, 12],
    other: [
      "match",
      DETAIL,
      MOTORWAY,
      6,
      ["primary", "primary_link"],
      8,
      ["secondary", "secondary_link"],
      10,
      12,
    ],
  };
  return ["case", isE(s), 6, rules[country]];
}

/** `text-anchor` and `text-offset` of shield `slot` (0–2), so that the group is centred. */
function placement(slot: number): { anchor: E; offset: E } {
  const count: E = ["case", ["==", v("s1"), ""], 1, ["==", v("s2"), ""], 2, 3];
  const edge = PAD_X / TEXT_SIZE + GAP_EM / 2;
  // with three shields the outer ones move by half the middle one's width
  const outer = (sign: number): E => {
    const branches: unknown[] = [];
    for (let len = 2; len <= 8; len++)
      branches.push(len, ["literal", [sign * ((len * CHAR_EM) / 2 + 2 * edge), 0]]);
    return [
      "match",
      ["length", display(v("s1"))],
      ...branches,
      ["literal", [sign * (4.5 * CHAR_EM + 2 * edge), 0]],
    ] as unknown as E;
  };
  if (slot === 0)
    return {
      anchor: ["match", count, 1, "center", "right"],
      offset: ["match", count, 1, ["literal", [0, 0]], 2, ["literal", [-edge, 0]], outer(-1)],
    };
  if (slot === 1)
    return {
      anchor: ["match", count, 2, "left", "center"],
      offset: ["match", count, 2, ["literal", [edge, 0]], ["literal", [0, 0]]],
    };
  return { anchor: ["literal", "left"], offset: outer(1) };
}

/** Every country's outline in one geometry, for "outside all of them". */
const ALL_COUNTRIES = {
  type: "MultiPolygon",
  coordinates: Object.values(COUNTRY_OUTLINES).flatMap((c) => c.coordinates),
} as const;

function where(country: ShieldCountry): FilterSpecification {
  return (country === "other"
    ? ["!", ["within", ALL_COUNTRIES]]
    : ["within", COUNTRY_OUTLINES[country]]) as unknown as FilterSpecification;
}

export const SHIELD_COUNTRIES: readonly ShieldCountry[] = ["DE", "NL", "BE", "LU", "other"];

/** Layer id of a country's shield slot; the neutral ones are plain `roads_shields`. */
export function shieldLayerId(country: ShieldCountry, slot: number): string {
  const base = country === "other" ? "roads_shields" : `roads_shields_${country.toLowerCase()}`;
  return slot === 0 ? base : `${base}_${slot + 1}`;
}

/** Shields side by side per road; outside our four countries only the first. */
export function shieldSlots(country: ShieldCountry): number[] {
  return country === "other" ? [0] : [0, 1, 2];
}

export function shieldLayers(source: string): LayerSpecification[] {
  const out: LayerSpecification[] = [];
  for (const country of SHIELD_COUNTRIES) {
    // the first shield on top: higher layers are placed first and win collisions
    for (const slot of shieldSlots(country).toReversed()) {
      const s = v(`s${slot}`);
      const { anchor, offset } = placement(slot);
      const color = withSlots(country, shieldColor(country, s));
      const textColor: unknown[] = ["match", shieldColor(country, s)];
      for (const [name, c] of Object.entries(SHIELD_COLORS)) textColor.push(name, c.text);
      textColor.push(SHIELD_COLORS.white.text);
      out.push({
        id: shieldLayerId(country, slot),
        type: "symbol",
        source,
        "source-layer": "roads",
        minzoom: 6,
        filter: [
          "all",
          ["in", ["get", "kind"], ["literal", ["highway", "major_road", "minor_road"]]],
          ["any", ["has", "ref"], ["has", "shield_text"]],
          withSlots(country, ["all", ["!=", s, ""], ["<=", ["length", display(s)], 8]]),
          [">=", ["zoom"], withSlots(country, shieldZoom(country, v("s0")))],
          where(country),
        ] as FilterSpecification,
        layout: {
          "symbol-placement": "line",
          "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 6, 200, 12, 260, 16, 360],
          // the colour inside the text, not as a data-driven `text-color`: MapLibre sends a
          // paint expression along with every tile, and this one is large (~70k objects)
          "text-field": withSlots(country, [
            "format",
            display(s),
            { "text-color": textColor as unknown as E },
          ] as unknown as E),
          "text-font": ["Noto Sans Medium"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 6, TEXT_SIZE, 16, TEXT_SIZE + 1],
          "text-rotation-alignment": "viewport",
          "text-anchor": withSlots(country, anchor),
          "text-offset": withSlots(country, offset),
          "icon-image": ["concat", "shield-", color],
          "icon-rotation-alignment": "viewport",
          "icon-text-fit": "both",
          "icon-text-fit-padding": [2, PAD_X, 2, PAD_X],
        },
      });
    }
  }
  return out;
}

/** The shield images the sprite builder draws (stretchable, one per colour). */
export function shieldSprites(): { id: string; color: ShieldColor }[] {
  return (Object.keys(SHIELD_COLORS) as ShieldColor[]).map((color) => ({
    id: `shield-${color}`,
    color,
  }));
}
