/**
 * Road number shields (ADR 0015, docs/map-style.md#shields). Every road number gets a shield
 * coloured after its country and network, as on the road signs; each network tier appears from
 * its own zoom (motorways first, local roads last). A road with several numbers shows up to
 * three shields side by side; in Belgium, where the signs show E numbers first, the E shield
 * comes first. Elsewhere E numbers show only zoomed out (to zoom 10), where they help find the
 * way across countries; closer in, the national number is the one on the signs.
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
import { type Box, COUNTRY_BOXES } from "./country-boxes.ts";
import { SHIELD_COLORS, type ShieldColor } from "./palette.ts";

export type ShieldCountry = Country | "other";

type E = ExpressionSpecification;
const v = (name: string): E => ["var", name];
const DETAIL: E = ["get", "kind_detail"];
const MOTORWAY = ["motorway", "motorway_link", "trunk", "trunk_link"];

/** Text size of the shields; widths below are in ems of it. */
const TEXT_SIZE = 10;
/** Horizontal padding of the shield around its text (px), see `icon-text-fit-padding`. */
const PAD_X = 2;
/**
 * The shield sprite's width outside its `content` box, each side (px; build-sprites.ts):
 * `icon-text-fit` fits the content box to the text, so the drawn shield and its collision
 * box are this much wider on both sides.
 */
export const SHIELD_MARGIN_X = 3;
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
 * Zoom codes compare as strings: "6" < "9" < "b" (zoom 11) < "d" (13) < "z" (never). Colour
 * codes are the first letter of the shield colour.
 *
 * Cost: MapLibre evaluates a `var` by evaluating its bound expression again, every time (a
 * `let` only saves writing it out). So each step below reads the road's properties, which is
 * cheap, as often as it likes, and an expensive value (a key, the E numbers) only a few times:
 * the shields of the most expensive road cost a few milliseconds, not 120 (tested), and a road
 * with one number takes a short way.
 *
 * Size: the style holds this expression ~40 times (three properties of every shield layer),
 * so a value used more than once is bound in a `let` (the shield texts `d1`–`d3`), not
 * written out again.
 */
const ZOOM_CODES: [number, string][] = [
  [6, "6"],
  [9, "9"],
  [11, "b"],
  [13, "d"],
];
/** From this zoom code on, E numbers give way to the national numbers (not in Belgium). */
const E_UNTIL = "b";
const COLOR_CODES = Object.keys(SHIELD_COLORS) as ShieldColor[];
const DIGITS = "0123456789";
/** Whether `s` (one character) is a digit; "" counts, as `in` finds the empty string. */
const digit = (s: E): E => ["in", s, DIGITS];
const at = (t: E, i: number): E => ["slice", t, i, i + 1];

/**
 * The text on a shield: the number without the space after its letters (up to three: "B 312"
 * → "B312", "St 2240" → "St2240", "HAS 23" → "HAS23", "L 170 R" → "L170 R"); a space after
 * a digit stays ("N9 Zuid", "14 R").
 */
function display(t: E): E {
  const space = v("space");
  return [
    "let",
    "space",
    ["index-of", " ", t],
    [
      "case",
      [
        "all",
        [">=", space, 1],
        ["<=", space, 3],
        ["!", digit(["slice", t, ["-", space, 1], space])],
      ],
      ["concat", ["slice", t, 0, space], ["slice", t, ["+", space, 1]]],
      t,
    ],
  ];
}

/**
 * Letters of a road number before its digits, with or without a space ("A8", "B 312" → "B",
 * "St 2240" → "St"; three capitals for the Bavarian district roads, "HAS 23" → "HAS"); ""
 * for none ("Am Bach": a name, "Ast 9 A 10": a motorway exit). Reads the number, not its
 * shield text: that one is more expensive to read (a `var` isn't cached).
 */
function prefixOf(t: E): E {
  const c = (i: number) => v(`c${i}`);
  // a digit at `i`, or a space and a digit
  const number = (i: number): E => [
    "any",
    digit(c(i)),
    ["all", ["==", c(i), " "], digit(i < 3 ? c(i + 1) : at(t, i + 1))],
  ];
  return [
    "let",
    "c1",
    at(t, 1),
    "c2",
    at(t, 2),
    "c3",
    at(t, 3),
    [
      "case",
      number(1),
      at(t, 0),
      number(2),
      ["slice", t, 0, 2],
      [
        "all",
        ["!=", c(3), ""],
        number(3),
        // the third a capital letter ("HAS", not "Ast" or "KT-")
        ["!=", ["downcase", c(2)], c(2)],
      ],
      ["slice", t, 0, 3],
      "",
    ],
  ];
}

/**
 * Zoom and colour code of road number `t`, by country and network. Lengths are of the shield
 * text, counted on `t` (cheaper to read than the text): one more if `t` has a space, which
 * the text loses (a space that stays, "N9 A", counts as lost: no such road here).
 */
function codes(country: ShieldCountry, t: E): E {
  const spaced = (n: number): E => ["case", ["in", " ", t], n + 1, n];
  // a number without letters keeps the country's default; a name gets no shield
  const bare = (fallback: E | string): E => ["case", digit(at(t, 0)), fallback, "zw"];
  // N1–N99 are national roads in NL and BE, three digits regional; counted by length, so a
  // suffix counts as a digit ("N34z": regional, from zoom 11)
  const short = (national: string, regional: string): E => [
    "case",
    ["<=", ["length", t], spaced(3)],
    national,
    regional,
  ];
  const byDetail: E = [
    "match",
    DETAIL,
    MOTORWAY,
    "6w",
    ["primary", "primary_link"],
    "9w",
    ["secondary", "secondary_link"],
    "bw",
    "dw",
  ];
  const rules: Record<ShieldCountry, unknown[]> = {
    // Zeichen 405 (Autobahn: white on blue), 406 (Bundesstraße: black on yellow). L/K have no
    // number plates: neutral. In the Augsburg district Kreisstraßen also start with "A".
    DE: [
      "A",
      ["case", ["in", DETAIL, ["literal", MOTORWAY]], "6b", "dw"],
      "B",
      "9y",
      ["L", "S", "St"],
      "bw",
      "",
      bare("dw"),
      "dw",
    ],
    NL: ["A", "6r", "N", short("9y", "by"), "S", "do", "", bare("dw"), "dw"],
    BE: ["A", "6o", "N", short("9b", "bb"), ["R", "B"], "bo", "", bare("dw"), "dw"],
    LU: ["A", "6b", "B", "9b", "N", "9r", "CR", "dy", "", bare("dw"), "dw"],
    other: ["", bare(byDetail), byDetail],
  };
  return [
    "case",
    // too long for a shield ("Ortsumgehung Nord")
    [">", ["length", t], spaced(9)],
    "zw",
    ["match", prefixOf(t), "E", "6g", ...rules[country]],
  ] as unknown as E;
}

/** The key of road number `t` with shield text `d`; "" for none. */
function keyOf(country: ShieldCountry, t: E, d: E): E {
  return ["case", ["==", t, ""], "", ["concat", codes(country, t), d]];
}

/** Whether road number `t` is an E number ("E 52", "E40"). */
const isE = (t: E): E => [
  "in",
  ["concat", "|", ["slice", t, 0, 2], "|"],
  `|${[...`${DIGITS} `].map((c) => `E${c}`).join("|")}|`,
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
 * The route relation's `shield_text` (the tiles write it without spaces), unless it is a bare
 * number ("1" for the Antwerp ring R1, "12" for the Luxembourg N 12) on a road with a ref. It
 * comes first: only three numbers are read, and a ref can hold three E numbers ("E25;E40;E42"
 * + "A3" at Liège). Whether the ref has it already is `REPEATED`. A list ("A8;A16;E42") is
 * none: it isn't one number, and its E numbers would count as the road's.
 */
const RELATION_NUMBER: E = [
  "case",
  [
    "any",
    ["all", ["!=", REF, ""], digit(at(ST, 0))],
    ["in", ";", ST],
    // one letter ("R" on a cycle route relation): no road number ("7" on the LU N7 is one)
    ["all", ["==", ["length", ST], 1], ["!", digit(ST)]],
  ],
  "",
  ST,
];

/**
 * Whether the relation's number is one of the ref's numbers read, as on the shield ("A3" for
 * "A 3;A 4", "B51" for "B 9;B 51"). Not part of `n0` itself: `n0` is read often, and a `var`
 * isn't cached.
 */
const REPEATED: E = [
  "in",
  ["concat", ";", v("n0"), ";"],
  ["concat", ";", v("d1"), ";", v("d2"), ";", v("d3"), ";"],
];

/**
 * The route relations whose E numbers are read: the first is usually the national road
 * (`BAB`, `BE:A-road`), so E numbers sit at 2–4 (A 3 / A 4 near Köln: E35 at 3, E40 at 4).
 */
const RELATIONS = [1, 2, 3, 4];

/**
 * The E number of route relation `i` as a part of `es` ("6gE52;"), "" if it is none or the
 * ref has it already, written the same; other repeats ("E 52" and "E52") are left to
 * `byZoom`.
 */
function relationE(i: number): E {
  const text: E = ["get", `shield_text_${i}`];
  return [
    "case",
    [
      "all",
      ["==", ["get", `network_${i}`], "e-road"],
      ["has", `shield_text_${i}`],
      // ";<n0>;<ref>;", bound in `byZoom`
      ["!", ["in", ["concat", ";", text, ";"], v("all")]],
    ],
    ["concat", "6g", text, ";"],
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

/**
 * The numbers read (`n0`: the relation's, `n1`–`n3`: the ref's first three), and their
 * shield texts (`d0` is `n0`: the tiles write it without spaces).
 */
const NUMBER_VARS = ["n0", "n1", "n2", "n3"];
const TEXT_VARS = ["n0", "d1", "d2", "d3"];
/** Whether each number is an E number. */
const IS_E_VARS = ["isE0", "isE1", "isE2", "isE3"];

/**
 * `body(list)` at each zoom: `list` holds the keys of the shields shown at that zoom, in
 * order, ";"-separated, without gaps (a "K 1;B 10" road shows only B 10 below zoom 12,
 * centred, not after an empty slot). The road's numbers other than E numbers come first,
 * then up to two E numbers (from the numbers, else the route relations); in Belgium the E
 * numbers first, and outside the four countries too (one shield: the E number if there is no
 * other). From zoom 11 the E numbers show in Germany, the Netherlands and Luxembourg only on
 * roads without another number. A number shows once ("B 1;B1"). A road with one number and
 * nothing else (most of them) takes a short way.
 */
function byZoom(country: ShieldCountry, body: (list: E) => E): E {
  const n = (i: number) => v(NUMBER_VARS[i] as string);
  const d = (i: number) => v(TEXT_VARS[i] as string);
  const k = (i: number) => v(`k${i}`);
  const e = (i: number) => v(IS_E_VARS[i] as string);
  // the E numbers in order, each "6gE52;", repeats included (`twoE` skips them)
  const eParts: E[] = [
    ...NUMBER_VARS.map((_, i): E => ["case", e(i), ["concat", "6g", d(i), ";"], ""]),
    ...RELATIONS.map(relationE),
  ];
  // the first two different E numbers ("E52;E52;E40" from the ref and two relations)
  const part = (i: number): E => ["at", i, v("parts")];
  const twoE: E = [
    "let",
    "parts",
    ["split", ["concat", v("es"), ";;;;"], ";"],
    [
      "let",
      "first",
      part(0),
      "second",
      [
        "case",
        ["!=", part(1), part(0)],
        part(1),
        ["!=", part(2), part(0)],
        part(2),
        ["!=", part(3), part(0)],
        part(3),
        "",
      ],
      country === "BE"
        ? [
            "case",
            ["==", v("second"), ""],
            ["case", ["==", v("first"), ""], "", ["concat", v("first"), ";"]],
            ["concat", v("first"), ";", v("second"), ";"],
          ]
        : // trailing gaps are no gaps
          ["concat", v("first"), ";", v("second")],
    ],
  ];
  // not a repeat of an earlier number
  const fresh = (i: number): E[] =>
    i === 0
      ? [["!", v("repeated")]]
      : Array.from({ length: i - 1 }, (_, j): E => ["!=", d(i), d(j + 1)]);
  // a number other than an E number (read cheaply: not its key; a name counts, which has no
  // shield, so a named road with an E number shows none from zoom 11: none such here)
  const hasOther: E = [
    "any",
    ...NUMBER_VARS.map((_, i): E => ["all", ["!=", n(i), ""], ["!", e(i)]]),
  ];
  const listAt = (z: string): E => {
    const others: E = [
      "concat",
      ...NUMBER_VARS.map(
        (_, i): E => ["case", ["<=", v(`z${i}`), z], ["concat", v(`m${i}`), ";"], ""],
      ),
    ];
    const local = z >= E_UNTIL && ["DE", "NL", "LU"].includes(country);
    return [
      "case",
      // one number: the ref's first is the ref
      v("single"),
      ["case", ["<=", v("zk"), z], k(1), ""],
      country === "BE"
        ? ["concat", v("e2"), others]
        : local
          ? ["case", v("other"), others, v("e2")]
          : ["concat", others, v("e2")],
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
      "n0",
      RELATION_NUMBER,
      "n1",
      refNumber(0),
      "n2",
      refNumber(1),
      "n3",
      refNumber(2),
      [
        "let",
        "all",
        ["concat", ";", v("n0"), ";", REF, ";"],
        "d1",
        display(v("n1")),
        "d2",
        display(v("n2")),
        "d3",
        display(v("n3")),
        ...NUMBER_VARS.flatMap((_, i) => [IS_E_VARS[i], isE(n(i))]),
        [
          "let",
          ...NUMBER_VARS.flatMap((_, i) => [`k${i}`, keyOf(country, n(i), d(i))]),
          "repeated",
          REPEATED,
          "es",
          ["concat", ...eParts],
          [
            "let",
            "single",
            [
              "all",
              ["!", ["in", ";", REF]],
              ...RELATIONS.map((i) => ["!=", ["get", `network_${i}`], "e-road"]),
              ["any", ["==", v("n0"), ""], v("repeated")],
            ],
            "e2",
            twoE,
            ...(["DE", "NL", "LU"].includes(country) ? ["other", hasOther] : []),
            // the keys of the numbers other than E numbers
            ...NUMBER_VARS.flatMap((_, i) => [
              `m${i}`,
              ["case", ["all", ["!=", n(i), ""], ["!", e(i)], ...fresh(i)], k(i), ""],
            ]),
            [
              "let",
              // the zoom codes, bound for the size: the steps repeat them ("z" for none, never)
              ...NUMBER_VARS.flatMap((_, i) => [
                `z${i}`,
                ["slice", ["concat", v(`m${i}`), "z"], 0, 1],
              ]),
              "zk",
              ["slice", k(1), 0, 1],
              steps,
            ],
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
  // colours with the same value share a branch, and those with `none`'s value take none's
  const groups = new Map<string, string[]>();
  for (const color of COLOR_CODES) {
    const json = JSON.stringify(value(color));
    if (json !== JSON.stringify(none)) groups.set(json, [...(groups.get(json) ?? []), color]);
  }
  const out: unknown[] = ["match", ["slice", key, 1, 2]];
  for (const [json, colors] of groups) {
    const codes = colors.map((c) => c.slice(0, 1));
    out.push(codes.length === 1 ? codes[0] : codes, JSON.parse(json));
  }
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

const rectangles = (boxes: Box[]) => ({
  type: "MultiPolygon",
  coordinates: boxes.map(([w, s, e, n]) => [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ]),
});
const BOXES = Object.values(COUNTRY_BOXES);
/** Around all four countries, and the rectangles inside them. */
const ALL_BOUNDS = rectangles([
  [
    Math.min(...BOXES.map((b) => b.bounds[0])),
    Math.min(...BOXES.map((b) => b.bounds[1])),
    Math.max(...BOXES.map((b) => b.bounds[2])),
    Math.max(...BOXES.map((b) => b.bounds[3])),
  ],
]);
const ALL_INNER = rectangles(BOXES.flatMap((b) => b.inner));

/**
 * Whether a road is in `country` (wholly: MapLibre's `within` for lines). The outline is the
 * answer, but asking it is slow: MapLibre reprojects all its vertices and tests every road
 * segment against every edge, for each road of each tile in each shield layer. So the bounding
 * box says no first, and a few rectangles inside the outline say yes (country-boxes.ts);
 * only roads near a border get to the outline.
 */
export function where(country: ShieldCountry): FilterSpecification {
  if (country === "other")
    return [
      "any",
      ["!", ["within", ALL_BOUNDS]],
      ["all", ["!", ["within", ALL_INNER]], ["!", ["within", ALL_COUNTRIES]]],
    ] as unknown as FilterSpecification;
  const { inner, bounds } = COUNTRY_BOXES[country];
  return [
    "all",
    ["within", rectangles([bounds])],
    ["any", ["within", rectangles(inner)], ["within", COUNTRY_OUTLINES[country]]],
  ] as unknown as FilterSpecification;
}

export const SHIELD_COUNTRIES: readonly ShieldCountry[] = ["DE", "NL", "BE", "LU", "other"];

/** The layer of the shields' own tiles (scripts/build-shield-tiles.ts), and its first zoom. */
export const SHIELD_TILE_LAYER = "shields";
export const SHIELD_TILE_MIN_ZOOM = 6;

/** Layer id of a country's shield slot; the neutral ones are plain `roads_shields`. */
export function shieldLayerId(country: ShieldCountry, slot: number): string {
  const base = country === "other" ? "roads_shields" : `roads_shields_${country.toLowerCase()}`;
  return slot === 0 ? base : `${base}_${slot + 1}`;
}

/** Shields side by side per road; outside our four countries only the first. */
export function shieldSlots(country: ShieldCountry): number[] {
  return country === "other" ? [0] : [0, 1, 2];
}

/**
 * Room kept free around a shield (`icon-padding`), so that the same road's shields keep apart:
 * MapLibre puts one on the middle of every piece of road (a motorway is a dozen pieces in a
 * zoom 9 tile), and collisions are the only thing that sees across pieces. Wide at zoom 9–10;
 * narrower closer in, where it would hide streets' only shields and the POIs and street names
 * placed after the shields; and none further out, where the town names (placed first) already
 * leave room for few shields. Between a group's own shields it stays at
 * MapLibre's 2 px, or they would hide each other: a group is kept apart only on its outer sides
 * (top, bottom, and the outer sides of its first and third slot; the right of a second slot
 * that ends a group has 2 px, which the next group's left side makes up for).
 */
function spacing(slot: "alone" | "first" | "middle" | "last"): ExpressionSpecification {
  const at = (room: number) => {
    const left = slot === "alone" || slot === "first" ? room : 2;
    const right = slot === "alone" || slot === "last" ? room : 2;
    return ["literal", [room, right, room, left]];
  };
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    8,
    at(2),
    9,
    at(16),
    10,
    at(16),
    13,
    at(8),
  ] as unknown as E;
}

/**
 * A shield layer's layout: the road's `text`, `offset` (none for a single slot) and `icon`
 * around what is the same for every road.
 */
function shieldLayout(
  side: "alone" | "first" | "middle" | "last",
  text: E,
  offset: E | undefined,
  icon: E,
) {
  return {
    // one group in the middle of each piece of road, the same point in every slot's layer.
    // Not "line": MapLibre joins touching pieces with the same text per layer, so where
    // "B 10" becomes "B 10;B 14" the slots would join different pieces and drift apart.
    "symbol-placement": "line-center",
    // the colour inside the text, not as a data-driven `text-color`: MapLibre sends a paint
    // expression along with every tile, and the shields' one was large
    "text-field": text,
    "text-font": ["Noto Sans Medium"],
    "text-size": ["interpolate", ["linear"], ["zoom"], 6, TEXT_SIZE, 16, TEXT_SIZE + 1],
    "text-rotation-alignment": "viewport",
    ...(offset ? { "text-offset": offset } : {}),
    // no image without a shield: an empty text and no icon draw nothing
    "icon-image": icon,
    "icon-rotation-alignment": "viewport",
    "icon-text-fit": "both",
    "icon-text-fit-padding": [0, PAD_X, 0, PAD_X],
    "icon-padding": spacing(side),
  };
}

/** Where a slot sits in its group, for `spacing`. */
const groupSide = (country: ShieldCountry, slot: number) =>
  shieldSlots(country).length === 1
    ? "alone"
    : slot === 0
      ? "first"
      : slot === 2
        ? "last"
        : "middle";

/**
 * The shield layers that work everything out from the basemap's roads (`within` for the
 * country, expressions for the numbers): one per country and slot. The Android app's style
 * uses them; the web map reads the same shields from their own tiles (`shieldTileLayers`),
 * which scripts/build-shield-tiles.ts makes by evaluating these. `countries: false` leaves
 * out the outline filter, for the neutral layer drawn from the world overview outside the
 * region (style.ts `withBackdrop`), where every road is outside our countries.
 */
export function shieldLayers(
  source: string,
  { only, countries = true }: { only?: ShieldCountry; countries?: boolean } = {},
): LayerSpecification[] {
  const out: LayerSpecification[] = [];
  for (const country of only ? [only] : SHIELD_COUNTRIES) {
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
          ...(countries ? [where(country)] : []),
        ] as FilterSpecification,
        layout: shieldLayout(
          groupSide(country, slot),
          shield(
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
          single ? undefined : shield((_, list) => offset(list, slot)),
          shield((shown) => byColor(shown, (color) => `shield-${color}`, "")),
        ),
      } as LayerSpecification);
    }
  }
  return out;
}

/**
 * The same shields from their own tiles (data/tiles/shields.pmtiles, built from the basemap
 * by scripts/build-shield-tiles.ts): the basemap's road pieces that show a shield at the
 * tile's zoom, with each slot's text, colour and offset worked out at build time by
 * evaluating `shieldLayers`. Here only lookups: one layer per slot for all four countries
 * (a road is in one), and one for the neutral shields outside them, which keep more room on
 * their sides. Same order of placement within a country as `shieldLayers`: the neutral
 * shields first, then slot 1, 2, 3.
 */
export function shieldTileLayers(source: string): LayerSpecification[] {
  const textColor = (color: E): E =>
    [
      "match",
      color,
      ...Object.entries(SHIELD_COLORS)
        .filter(([, c]) => c.text !== SHIELD_COLORS.white.text)
        .flatMap(([name, c]) => [name, c.text]),
      SHIELD_COLORS.white.text,
    ] as unknown as E;
  const layer = (id: string, slot: number, side: Parameters<typeof shieldLayout>[0]) => {
    const n = slot + 1;
    const color: E = ["get", `color${n}`];
    return {
      id,
      type: "symbol",
      source,
      "source-layer": SHIELD_TILE_LAYER,
      minzoom: SHIELD_TILE_MIN_ZOOM,
      filter:
        side === "alone"
          ? ["has", "alone"]
          : slot === 0
            ? ["all", ["has", "text1"], ["!", ["has", "alone"]]]
            : ["has", `text${n}`],
      layout: shieldLayout(
        side,
        ["format", ["get", `text${n}`], { "text-color": textColor(color) }],
        side === "alone" ? undefined : xOffset(["coalesce", ["get", `offset${n}`], 0]),
        ["concat", "shield-", color],
      ),
    } as LayerSpecification;
  };
  return [
    layer(shieldTileLayerId(2), 2, "last"),
    layer(shieldTileLayerId(1), 1, "middle"),
    layer(shieldTileLayerId(0), 0, "first"),
    layer(shieldTileLayerId("alone"), 0, "alone"),
  ];
}

/** Layer id of a slot of `shieldTileLayers`; the neutral one is plain `roads_shields`. */
export function shieldTileLayerId(slot: number | "alone"): string {
  return slot === "alone" ? "roads_shields" : `roads_shields_${slot + 1}`;
}

/** The shield images the sprite builder draws (stretchable, one per colour). */
export function shieldSprites(): { id: string; color: ShieldColor }[] {
  return (Object.keys(SHIELD_COLORS) as ShieldColor[]).map((color) => ({
    id: `shield-${color}`,
    color,
  }));
}
