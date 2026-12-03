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
/**
 * The shield sprite's width outside its `content` box, each side (px; build-sprites.ts):
 * `icon-text-fit` fits the content box to the text, so the drawn shield and its collision
 * box are this much wider on both sides.
 */
export const SHIELD_MARGIN_X = 4;
/** Average width of a character of Noto Sans Medium (ems): digits 0.57, capitals ~0.65. */
export const SHIELD_CHAR_EM = 0.62;
const CHAR_EM = SHIELD_CHAR_EM;
/**
 * Space between two shields side by side (ems): more than the two collision paddings
 * (`icon-padding`, 2 px each), or the second shield hides the first; a little more for
 * texts wider than the average.
 */
const GAP_EM = 0.6;

/**
 * Each road number becomes one string, its "key": a zoom code, a colour code and the shield's
 * text ("6bA8": from zoom 6, blue, "A8"). The slots and the zoom tiers then only move strings
 * around.
 *
 * Zoom codes compare as strings: "6" < "8" < "a" (zoom 10) < "c" (12) < "z" (never). Colour
 * codes are the first letter of the shield colour.
 *
 * Cost: MapLibre evaluates a `var` by evaluating its bound expression again, every time (a
 * `let` only saves writing it out). So each step below reads the road's properties, which is
 * cheap, and a key, which is not, is read at most twice per step: the shields of the most
 * expensive road cost ~2 ms, not 120 (tested), and a road with one number takes a short way.
 */
const ZOOM_CODES: [number, string][] = [
  [6, "6"],
  [8, "8"],
  [10, "a"],
  [12, "c"],
];
const COLOR_CODES = Object.keys(SHIELD_COLORS) as ShieldColor[];
const DIGITS = "0123456789";
/** Whether `s` (one character) is a digit; "" counts, as `in` finds the empty string. */
const digit = (s: E): E => ["in", s, DIGITS];
const at = (t: E, i: number): E => ["slice", t, i, i + 1];

/** The text on a shield: the number without its first space ("B 312" → "B312"). */
function display(t: E): E {
  return [
    "let",
    "parts",
    ["split", ["concat", t, " "], " "],
    ["concat", ["at", 0, v("parts")], ["at", 1, v("parts")]],
  ];
}

/**
 * Letters of a road number before its digits, with or without a space ("A8", "B 312" → "B",
 * "St 2240" → "St"); "" for none ("Am Bach": a name).
 */
function prefixOf(t: E): E {
  const c = (i: number) => v(`c${i}`);
  return [
    "let",
    "c1",
    at(t, 1),
    "c2",
    at(t, 2),
    [
      "case",
      ["any", digit(c(1)), ["all", ["==", c(1), " "], digit(c(2))]],
      at(t, 0),
      ["any", digit(c(2)), ["all", ["==", c(2), " "], digit(at(t, 3))]],
      ["slice", t, 0, 2],
      "",
    ],
  ];
}

/** Zoom and colour code of road number `t`, by country and network. */
function codes(country: ShieldCountry, t: E): E {
  // a number without letters keeps the country's default; a name gets no shield
  const bare = (fallback: E | string): E => ["case", digit(at(t, 0)), fallback, "zw"];
  // N1–N99 are national roads in NL and BE, three digits regional
  const short = (national: string, regional: string): E => [
    "case",
    ["<=", ["length", t], 3],
    national,
    regional,
  ];
  const byDetail: E = [
    "match",
    DETAIL,
    MOTORWAY,
    "6w",
    ["primary", "primary_link"],
    "8w",
    ["secondary", "secondary_link"],
    "aw",
    "cw",
  ];
  const rules: Record<ShieldCountry, unknown[]> = {
    // Zeichen 405 (Autobahn: white on blue), 406 (Bundesstraße: black on yellow). L/K have no
    // number plates: neutral. In the Augsburg district Kreisstraßen also start with "A".
    DE: [
      "A",
      ["case", ["in", DETAIL, ["literal", MOTORWAY]], "6b", "cw"],
      "B",
      "8y",
      ["L", "S", "St"],
      "aw",
      "",
      bare("cw"),
      "cw",
    ],
    NL: ["A", "6r", "N", short("8y", "ay"), "S", "co", "", bare("cw"), "cw"],
    BE: ["A", "6o", "N", short("8b", "ab"), ["R", "B"], "ao", "", bare("cw"), "cw"],
    LU: ["A", "6b", "B", "8b", "N", "8r", "CR", "cy", "", bare("cw"), "cw"],
    other: ["", bare(byDetail), byDetail],
  };
  return [
    "case",
    // too long for a shield ("Ortsumgehung Nord")
    [">", ["length", t], 9],
    "zw",
    ["match", prefixOf(t), "E", "6g", ...rules[country]],
  ] as unknown as E;
}

/** The key of road number `t`; "" for none. */
function keyOf(country: ShieldCountry, t: E): E {
  return ["case", ["==", t, ""], "", ["concat", codes(country, t), display(t)]];
}

/** Whether road number `t` is an E number ("E 52", "E40"). */
const isE = (t: E): E => [
  "all",
  ["==", at(t, 0), "E"],
  [">", ["length", t], 1],
  ["in", at(t, 1), `${DIGITS} `],
];

/** The road's `ref` and `shield_text`, bound once at the top of `byZoom`. */
const REF: E = v("ref");
const ST: E = v("st");

/** Number `i` of the ref, without a leading space ("A 1; A 6"); "" for none. */
function refNumber(i: number): E {
  return [
    "let",
    "raw",
    ["at", i, ["split", ["concat", REF, ";;;;"], ";"]],
    ["case", ["==", at(v("raw"), 0), " "], ["slice", v("raw"), 1], v("raw")],
  ];
}

/**
 * The route relation's `shield_text` (the tiles write it without spaces), unless the ref has
 * it already ("A3" for "A 3;A 4", "B51" for "B 9;B 51"), or it is a bare number ("1" for the Antwerp ring R1, "12"
 * for the Luxembourg N 12) on a road with a ref. It comes first: only three numbers are read,
 * and a ref can hold three E numbers ("E25;E40;E42" + "A3" at Liège).
 */
const RELATION_NUMBER: E = [
  "case",
  [
    "any",
    ["==", ST, ""],
    ["all", ["!=", REF, ""], digit(at(ST, 0))],
    // one of the ref's numbers read (`n1`–`n3`), without its space ("B51" in "B 9;B 51")
    [
      "in",
      ["concat", ";", ST, ";"],
      ["concat", ";", display(v("n1")), ";", display(v("n2")), ";", display(v("n3")), ";"],
    ],
  ],
  "",
  ST,
];

/**
 * The route relations whose E numbers are read: the first is usually the national road
 * (`BAB`, `BE:A-road`), so E numbers sit at 2–4 (A 3 / A 4 near Köln: E35 at 3, E40 at 4).
 */
const RELATIONS = [1, 2, 3, 4];

/** The E number of route relation `i`, "" if it is none or the road has it already. */
function relationE(i: number): E {
  const text: E = ["get", `shield_text_${i}`];
  // ";<shield_text>;<ref>;", bound in `byZoom`
  const numbers: E = v("all");
  return [
    "case",
    [
      "all",
      ["==", ["get", `network_${i}`], "e-road"],
      ["has", `shield_text_${i}`],
      ["!", ["in", ["concat", ";", text, ";"], numbers]],
      ["!", ["in", ["concat", ";E ", ["slice", text, 1], ";"], numbers]],
    ],
    text,
    "",
  ];
}

/**
 * How many shields a road can have at most, for the filters: duplicates counted, as the
 * layout hides what isn't there.
 */
export const NUMBER_COUNT: E = [
  "+",
  ["length", ["split", ["coalesce", ["get", "ref"], ""], ";"]],
  ["case", ["has", "shield_text"], 1, 0],
  ...RELATIONS.map((i) => ["case", ["==", ["get", `network_${i}`], "e-road"], 1, 0]),
] as unknown as E;

/** The numbers read (`n0`: the relation's, `n1`–`n3`: the ref's first three). */
const NUMBER_VARS = ["n0", "n1", "n2", "n3"];

/**
 * `body(list)` at each zoom: `list` holds the keys of the shields shown at that zoom, in
 * order, ";"-separated, without gaps (a "K 1;B 10" road shows only B 10 below zoom 12,
 * centred, not after an empty slot). The road's numbers other than E numbers come first,
 * then up to two E numbers (from the numbers, else the route relations); in Belgium the E
 * numbers first. A road with one number and nothing else (most of them) takes a short way.
 */
function byZoom(country: ShieldCountry, body: (list: E) => E): E {
  const n = (i: number) => v(NUMBER_VARS[i] as string);
  const k = (i: number) => v(`k${i}`);
  // the E numbers in order, each "6gE52;"
  const eParts: E[] = [
    ...NUMBER_VARS.map((_, i): E => ["case", isE(n(i)), ["concat", "6g", display(n(i)), ";"], ""]),
    ...RELATIONS.map(
      (i): E => [
        "let",
        "e",
        relationE(i),
        ["case", ["==", v("e"), ""], "", ["concat", "6g", v("e"), ";"]],
      ],
    ),
  ];
  const twoE: E = [
    "let",
    "pair",
    ["split", ["concat", v("es"), ";;"], ";"],
    country === "BE"
      ? [
          "case",
          ["==", ["at", 0, v("pair")], ""],
          "",
          ["==", ["at", 1, v("pair")], ""],
          ["concat", ["at", 0, v("pair")], ";"],
          ["concat", ["at", 0, v("pair")], ";", ["at", 1, v("pair")], ";"],
        ]
      : // trailing gaps are no gaps
        ["concat", ["at", 0, v("pair")], ";", ["at", 1, v("pair")]],
  ];
  const listAt = (z: string): E => {
    const others: E = [
      "concat",
      ...NUMBER_VARS.map(
        (_, i): E => [
          "case",
          // no number: zoom "z", never
          ["<=", ["slice", ["concat", v(`m${i}`), "z"], 0, 1], z],
          ["concat", v(`m${i}`), ";"],
          "",
        ],
      ),
    ];
    return [
      "case",
      // one number: the ref's first is the ref
      v("single"),
      ["case", ["<=", ["slice", k(1), 0, 1], z], k(1), ""],
      country === "BE" ? ["concat", v("e2"), others] : ["concat", others, v("e2")],
    ];
  };
  const steps: unknown[] = ["step", ["zoom"], ["let", "list", listAt("6"), body(v("list"))]];
  for (const [zoom, code] of ZOOM_CODES.slice(1))
    steps.push(zoom, ["let", "list", listAt(code), body(v("list"))]);
  return [
    "let",
    "ref",
    ["coalesce", ["get", "ref"], ""],
    "st",
    ["coalesce", ["get", "shield_text"], ""],
    [
      "let",
      "n1",
      refNumber(0),
      "n2",
      refNumber(1),
      "n3",
      refNumber(2),
      "all",
      ["concat", ";", ST, ";", REF, ";"],
      [
        "let",
        "n0",
        RELATION_NUMBER,
        [
          "let",
          ...NUMBER_VARS.flatMap((_, i) => [`k${i}`, keyOf(country, n(i))]),
          "es",
          ["concat", ...eParts],
          "single",
          [
            "all",
            ["==", v("n0"), ""],
            ["!", ["in", ";", REF]],
            ...RELATIONS.map((i) => ["!=", ["get", `network_${i}`], "e-road"]),
          ],
          [
            "let",
            "e2",
            twoE,
            // the keys of the numbers other than E numbers
            ...NUMBER_VARS.flatMap((_, i) => [
              `m${i}`,
              ["case", ["all", ["!=", n(i), ""], ["!", isE(n(i))]], k(i), ""],
            ]),
            steps,
          ],
        ],
      ],
    ],
  ] as unknown as E;
}

/** Shield `slot` (0–2) of `list`, "" for none. */
const slotOf = (list: E, slot: number): E => ["at", slot, ["split", ["concat", list, ";;;"], ";"]];

/** `value(color)` for each shield colour, by the colour code of `key`; `none` for no shield. */
function byColor(key: E, value: (color: ShieldColor) => unknown, none: unknown): E {
  const out: unknown[] = ["match", ["slice", key, 1, 2]];
  for (const color of COLOR_CODES) out.push(color.slice(0, 1), value(color));
  out.push(none);
  return out as unknown as E;
}

/** `[x, 0]` for a number `x` (ems): `interpolate` may output arrays, and its input be any number. */
function xOffset(x: E): E {
  return ["interpolate", ["linear"], x, -50, ["literal", [-50, 0]], 50, ["literal", [50, 0]]];
}

/**
 * `text-offset` of shield `slot` (0–2) of `list` around the line's anchor, so that the group
 * is centred: a shield moves by the widths of the others (the first of two by half the second
 * and a gap; the middle of three by half the difference of the outer two).
 */
function offset(list: E, slot: number): E {
  const key = (i: number) => slotOf(list, i);
  // half a gap plus a shield's padding and margin on both sides, in ems
  const edge = (PAD_X + SHIELD_MARGIN_X) / TEXT_SIZE + GAP_EM / 2;
  // half the width of the texts of shields `slots` (keys have two characters more)
  const half = (...slots: number[]): E => {
    const lengths = slots.map((i): E => ["length", key(i)]);
    const sum = lengths.length === 1 ? lengths[0] : ["+", ...lengths];
    return ["*", CHAR_EM / 2, ["-", sum, 2 * slots.length]] as unknown as E;
  };
  const count: E = ["case", ["==", key(1), ""], 1, ["==", key(2), ""], 2, 3];
  const x: Record<number, E> = {
    0: ["match", count, 1, 0, 2, ["-", -edge, half(1)], ["-", -2 * edge, half(1, 2)]],
    1: [
      "match",
      count,
      2,
      ["+", edge, half(0)],
      ["*", CHAR_EM / 2, ["-", ["length", key(0)], ["length", key(2)]]],
    ],
    2: ["+", 2 * edge, half(0, 1)],
  };
  return xOffset(x[slot] as E);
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
      const shield = (body: (shown: E, list: E) => E): E =>
        byZoom(
          country,
          (list) => ["let", "shown", slotOf(list, slot), body(v("shown"), list)] as E,
        );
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
          "text-field": shield(
            (shown) =>
              [
                "format",
                ["slice", shown, 2],
                {
                  "text-color": byColor(
                    shown,
                    (color) => SHIELD_COLORS[color].text,
                    SHIELD_COLORS.white.text,
                  ),
                },
              ] as unknown as E,
          ),
          "text-font": ["Noto Sans Medium"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 6, TEXT_SIZE, 16, TEXT_SIZE + 1],
          "text-rotation-alignment": "viewport",
          ...(single ? {} : { "text-offset": shield((_, list) => offset(list, slot)) }),
          // no image without a shield: an empty text and no icon draw nothing
          "icon-image": shield((shown) => byColor(shown, (color) => `shield-${color}`, "")),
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
