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
export const SHIELD_CHAR_EM = 0.62;
const CHAR_EM = SHIELD_CHAR_EM;
/**
 * Space between two shields side by side (ems): more than the two collision paddings
 * (`icon-padding`, 2 px each), or the second shield hides the first.
 */
const GAP_EM = 0.5;

/**
 * Each road number becomes one string, its "key": a zoom code, a colour code and the shield's
 * text ("6bA8": from zoom 6, blue, "A8"). The slots and the zoom tiers then only move strings
 * around, so the expressions stay small: every layout property repeats them.
 *
 * Zoom codes compare as strings: "6" < "8" < "a" (zoom 10) < "c" (12) < "z" (never). Colour
 * codes are the first letter of the shield colour.
 */
const ZOOM_CODES: [number, string][] = [
  [6, "6"],
  [8, "8"],
  [10, "a"],
  [12, "c"],
];
const COLOR_CODES = Object.keys(SHIELD_COLORS) as ShieldColor[];

/** Letters of a road number before its digits ("A8" → "A", "St2240" → "St"), "" for none. */
function prefixOf(d: E): E {
  const digitAt = (i: number): E => [
    "all",
    [">", ["length", d], i],
    ["in", ["slice", d, i, i + 1], "0123456789"],
  ];
  return ["case", digitAt(1), ["slice", d, 0, 1], digitAt(2), ["slice", d, 0, 2], ""];
}

/** Zoom and colour code of a number with prefix `p` and text `d`, by country and network. */
function codes(country: ShieldCountry, p: E, d: E): E {
  // N1–N99 are national roads in NL and BE, three digits regional
  const short = (national: string, regional: string): E => [
    "case",
    ["<=", ["length", d], 3],
    national,
    regional,
  ];
  const rules: Record<ShieldCountry, E> = {
    // Zeichen 405 (Autobahn: white on blue), 406 (Bundesstraße: black on yellow). L/K have no
    // number plates: neutral. In the Augsburg district Kreisstraßen also start with "A".
    DE: [
      "case",
      ["all", ["==", p, "A"], ["in", DETAIL, ["literal", MOTORWAY]]],
      "6b",
      ["match", p, "B", "8y", ["L", "S", "St"], "aw", "cw"],
    ],
    NL: ["match", p, "A", "6r", "N", short("8y", "ay"), "S", "co", "cw"],
    BE: ["match", p, "A", "6o", "N", short("8b", "ab"), ["R", "B"], "ao", "cw"],
    LU: ["match", p, "A", "6b", "B", "8b", "N", "8r", "CR", "cy", "cw"],
    other: [
      "match",
      DETAIL,
      MOTORWAY,
      "6w",
      ["primary", "primary_link"],
      "8w",
      ["secondary", "secondary_link"],
      "aw",
      "cw",
    ],
  };
  return [
    "case",
    ["==", p, "E"],
    "6g",
    // no digit in the first three characters: a name ("Am Bach"), not a road number
    ["all", ["==", p, ""], ["!", ["in", ["slice", d, 0, 1], "0123456789"]]],
    "zw",
    rules[country],
  ];
}

/** The text on a shield: the number without its first space ("B 312" → "B312"). */
function display(s: E): E {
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

/** The key of ref token `i` ("" for none; zoom "z" for a number too long for a shield). */
function token(country: ShieldCountry, i: number): E {
  const raw: E = ["case", [">", ["length", v("r")], i], ["at", i, v("r")], ""];
  // without a leading space ("A 1; A 6")
  const trimmed: E = [
    "case",
    ["==", ["slice", v("raw"), 0, 1], " "],
    ["slice", v("raw"), 1],
    v("raw"),
  ];
  return [
    "let",
    "raw",
    raw,
    [
      "let",
      "d",
      ["let", "t", trimmed, display(v("t"))],
      [
        "case",
        ["==", v("d"), ""],
        "",
        [">", ["length", v("d")], 8],
        ["concat", "zw", v("d")],
        ["concat", ["let", "p", prefixOf(v("d")), codes(country, v("p"), v("d"))], v("d")],
      ],
    ],
  ];
}

/**
 * The road's numbers: the route relation's `shield_text` first (only three are read, and a
 * ref can hold three E numbers: "E25;E40;E42" + "A3" at Liège), then its `ref`. The
 * relation's number is left out if the ref has it already, and if it is a bare number ("1"
 * for the Antwerp ring R1, "12" for the Luxembourg N 12) on a road with a ref. "A8" and
 * "A 8" are both read and count once (`withSlots`).
 */
const NUMBERS: E = [
  "let",
  "ref",
  ["coalesce", ["get", "ref"], ""],
  "st",
  ["coalesce", ["get", "shield_text"], ""],
  [
    "case",
    [
      "any",
      ["==", v("st"), ""],
      ["all", ["!=", v("ref"), ""], ["in", ["slice", v("st"), 0, 1], "0123456789"]],
      ["in", ["concat", ";", v("st"), ";"], ["concat", ";", v("ref"), ";"]],
    ],
    v("ref"),
    ["==", v("ref"), ""],
    v("st"),
    ["concat", v("st"), ";", v("ref")],
  ],
];

/** Key of the E number of route relation `i` (1–4), "" if it is none. */
function relationE(i: number): E {
  return [
    "case",
    ["all", ["==", ["get", `network_${i}`], "e-road"], ["has", `shield_text_${i}`]],
    // written without a space in the tiles ("E52")
    ["concat", "6g", ["get", `shield_text_${i}`]],
    "",
  ];
}

/**
 * The route relations whose E numbers are read: the first is usually the national road
 * (`BAB`, `BE:A-road`), so E numbers sit at 2–4 (A 3 / A 4 near Köln: E35 at 3, E40 at 4).
 */
const RELATIONS = [1, 2, 3, 4];

/** How many shields a road can have at most, for the filters (duplicates counted). */
export const NUMBER_COUNT: E = [
  "+",
  ["length", ["split", NUMBERS, ";"]],
  ...RELATIONS.map((i) => ["case", ["==", ["get", `network_${i}`], "e-road"], 1, 0]),
] as unknown as E;

/**
 * Binds `s0`, `s1`, `s2` (the keys of the shields, "" for none) around `body`: the road's
 * numbers without E numbers, then up to two E numbers (from the ref, else the route
 * relations); in Belgium the E numbers first. Duplicates ("A 8" in the ref, "A8" in
 * `shield_text`) count once. Also `q0`–`q2`, their zoom codes.
 */
function withSlots(country: ShieldCountry, body: E): E {
  const k = (i: number) => v(`k${i}`);
  // u: the token is there and not a repeat; m: a road number other than an E number; x: an E number
  const m = (i: number) => v(`m${i}`);
  const x = (i: number) => v(`x${i}`);
  /** The first and second of `items` whose flag is set, without gaps. */
  const firstTwo = (flag: (i: number) => E): [E, E] => [
    ["case", flag(0), k(0), flag(1), k(1), flag(2), k(2), ""],
    [
      "case",
      flag(0),
      ["case", flag(1), k(1), flag(2), k(2), ""],
      flag(1),
      ["case", flag(2), k(2), ""],
      "",
    ],
  ];
  const [n0, n1] = firstTwo(m);
  const n2: E = ["case", ["all", m(0), m(1), m(2)], k(2), ""];
  const [te0, te1] = firstTwo(x);
  const has = (name: string): E => ["!=", v(name), ""];
  const g = (i: number) => v(`g${i}`);
  // the relations' E numbers that aren't the first one already
  const other = (i: number): E => ["all", ["!=", g(i), ""], ["!=", g(i), v("ea")]];
  const ea: E = [
    "case",
    has("te0"),
    v("te0"),
    ...RELATIONS.slice(0, -1).flatMap((i) => [has(`g${i}`), g(i)]),
    g(RELATIONS.length),
  ] as unknown as E;
  const eb: E = [
    "case",
    has("te1"),
    v("te1"),
    ...RELATIONS.flatMap((i) => [other(i), g(i)]),
    "",
  ] as unknown as E;
  // "" (no shield) as zoom "z": never
  const q = (i: number): E => ["slice", ["concat", v(`s${i}`), "z"], 0, 1];
  const slots: E =
    country === "BE"
      ? [
          "let",
          "s0",
          ["case", has("ea"), v("ea"), v("n0")],
          "s1",
          ["case", has("ea"), ["case", has("eb"), v("eb"), v("n0")], v("n1")],
          "s2",
          ["case", has("ea"), ["case", has("eb"), v("n0"), v("n1")], v("n2")],
          ["let", "q0", q(0), "q1", q(1), "q2", q(2), body],
        ]
      : [
          "let",
          "s0",
          ["case", has("n0"), v("n0"), v("ea")],
          "s1",
          ["case", has("n0"), ["case", has("n1"), v("n1"), v("ea")], v("eb")],
          "s2",
          ["case", has("n1"), ["case", has("n2"), v("n2"), v("ea")], has("n0"), v("eb"), ""],
          ["let", "q0", q(0), "q1", q(1), "q2", q(2), body],
        ];
  const unique: E[] = [
    has("k0"),
    ["all", has("k1"), ["!=", k(1), k(0)]],
    ["all", has("k2"), ["!=", k(2), k(0)], ["!=", k(2), k(1)]],
  ];
  const flags = (i: number): unknown[] => [
    `x${i}`,
    ["all", unique[i], ["==", ["slice", k(i), 1, 2], "g"]],
    `m${i}`,
    ["all", unique[i], ["!=", ["slice", k(i), 1, 2], "g"]],
  ];
  return [
    "let",
    "r",
    ["split", NUMBERS, ";"],
    [
      "let",
      "k0",
      token(country, 0),
      "k1",
      token(country, 1),
      "k2",
      token(country, 2),
      [
        "let",
        ...flags(0),
        ...flags(1),
        ...flags(2),
        [
          "let",
          "n0",
          n0,
          "n1",
          n1,
          "n2",
          n2,
          "te0",
          te0,
          "te1",
          te1,
          ...RELATIONS.flatMap((i) => [`g${i}`, relationE(i)]),
          ["let", "ea", ea, ["let", "eb", eb, slots]],
        ],
      ],
    ],
  ] as unknown as E;
}

/**
 * Binds `v0`–`v2` (those in `slots`) around `body`: the keys of the shields shown at zoom code
 * `z`, in order, without gaps (a "K 1;B 10" road shows only B 10 below zoom 12, centred, not
 * after an empty slot).
 */
function visibleAt(z: string, body: E, slots: number[]): E {
  const a = (i: number) => v(`a${i}`);
  const s = (i: number) => v(`s${i}`);
  const picks: E[] = [
    ["case", a(0), s(0), a(1), s(1), a(2), s(2), ""],
    ["case", a(0), ["case", a(1), s(1), a(2), s(2), ""], a(1), ["case", a(2), s(2), ""], ""],
    ["case", ["all", a(0), a(1), a(2)], s(2), ""],
  ];
  return [
    "let",
    "a0",
    ["<=", v("q0"), z],
    "a1",
    ["<=", v("q1"), z],
    "a2",
    ["<=", v("q2"), z],
    ["let", ...slots.flatMap((i) => [`v${i}`, picks[i]]), body],
  ] as unknown as E;
}

/**
 * `body` with `v0`–`v2` (those in `slots`) bound for the current zoom: a zoom `step` as the
 * innermost `let` body (still the expression's zoom curve), as layout properties can't use the
 * zoom otherwise.
 */
function byZoom(body: E, slots: number[]): E {
  const steps: unknown[] = ["step", ["zoom"], visibleAt("6", body, slots)];
  for (const [zoom, code] of ZOOM_CODES.slice(1)) steps.push(zoom, visibleAt(code, body, slots));
  return steps as unknown as E;
}

/** `value(color)` for each shield colour, by the colour code of `key`; `none` for no shield. */
function byColor(key: E, value: (color: ShieldColor) => unknown, none: unknown): E {
  const out: unknown[] = ["match", ["slice", key, 1, 2]];
  for (const color of COLOR_CODES) out.push(color.slice(0, 1), value(color));
  out.push(none);
  return out as unknown as E;
}

/**
 * `[x, 0]` (ems) for `sign` · (`edges` half gaps plus half the width of the texts whose keys
 * are `length` long together): keys have two characters more than their texts, and no shield
 * text is longer than 8 characters.
 */
function shift(sign: number, edges: number, length: E, keys: number): E {
  const edge = PAD_X / TEXT_SIZE + GAP_EM / 2;
  const at = (chars: number) => [
    "literal",
    [Math.round(sign * (edges * edge + (chars * CHAR_EM) / 2) * 1000) / 1000, 0],
  ];
  const out: unknown[] = ["match", length];
  for (let len = 3 * keys; len < 10 * keys; len++) out.push(len, at(len - 2 * keys));
  out.push(at(8 * keys));
  return out as unknown as E;
}

/**
 * `text-offset` of shield `slot` (0–2) around the line's anchor, so that the group is centred:
 * a shield moves by the widths of the others (the first of two by half the second and a gap).
 */
function offset(slot: number): E {
  const count: E = ["case", ["==", v("v1"), ""], 1, ["==", v("v2"), ""], 2, 3];
  const len = (i: number): E => ["length", v(`v${i}`)];
  if (slot === 0)
    return [
      "match",
      count,
      1,
      ["literal", [0, 0]],
      2,
      shift(-1, 1, len(1), 1),
      shift(-1, 2, ["+", len(1), len(2)], 2),
    ];
  if (slot === 1) {
    // the middle of three: half the difference of the outer two
    const middle: unknown[] = ["match", ["-", len(0), len(2)]];
    for (let d = -7; d <= 7; d++)
      if (d !== 0) middle.push(d, ["literal", [Math.round(((d * CHAR_EM) / 2) * 1000) / 1000, 0]]);
    middle.push(["literal", [0, 0]]);
    return ["match", count, 2, shift(1, 1, len(0), 1), middle as unknown as E];
  }
  return shift(1, 2, ["+", len(0), len(1)], 2);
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
    const single = shieldSlots(country).length === 1;
    // the first shield on top: higher layers are placed first and win collisions
    for (const slot of shieldSlots(country).toReversed()) {
      const shown = v(`v${slot}`);
      const shield = (body: E, slots = [slot]): E => withSlots(country, byZoom(body, slots));
      out.push({
        id: shieldLayerId(country, slot),
        type: "symbol",
        source,
        "source-layer": "roads",
        minzoom: 6,
        // only roads with enough numbers for this slot; whether the shield shows at this zoom
        // is decided in the layout (an empty text without an icon draws nothing)
        filter: [
          "all",
          ["in", ["get", "kind"], ["literal", ["highway", "major_road", "minor_road"]]],
          ["any", ["has", "ref"], ["has", "shield_text"]],
          ["<", slot, NUMBER_COUNT],
          where(country),
        ] as FilterSpecification,
        layout: {
          // one group in the middle of each piece of road, the same point in every slot's layer.
          // Not "line": MapLibre joins touching pieces with the same text per layer, so where
          // "B 10" becomes "B 10;B 14" the slots would join different pieces and drift apart.
          "symbol-placement": "line-center",
          // the colour inside the text, not as a data-driven `text-color`: MapLibre sends a
          // paint expression along with every tile, and this one is large
          "text-field": shield([
            "format",
            ["slice", shown, 2],
            {
              "text-color": byColor(
                shown,
                (color) => SHIELD_COLORS[color].text,
                SHIELD_COLORS.white.text,
              ),
            },
          ] as unknown as E),
          "text-font": ["Noto Sans Medium"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 6, TEXT_SIZE, 16, TEXT_SIZE + 1],
          "text-rotation-alignment": "viewport",
          ...(single ? {} : { "text-offset": shield(offset(slot), [0, 1, 2]) }),
          // no image without a shield: an empty text and no icon draw nothing
          "icon-image": shield(byColor(shown, (color) => `shield-${color}`, "")),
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
