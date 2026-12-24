import { ASK_MODES, type AskQuery, type AskStop } from "@openwebmap/shared/ask";
import { SCHEMA, SYSTEM } from "./prompt.ts";

/**
 * The same task for a small model on our own server. It forgets what the form lets it leave out
 * (one with 4 billion parameters never gave a time or a price), so its form has every field, in the
 * order one thinks in, and begins with what the question wants, word by word. Pure.
 */

type Json = Record<string, unknown>;

const text = { type: "string" };
const form = (properties: Json) => ({
  ...{ type: "object", properties },
  ...{ required: Object.keys(properties), additionalProperties: false },
});
const kind = (is: string) => ({ type: "string", enum: [is] });
const orNull = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });
/** Each kind of place has only its own fields. */
const WHERE = {
  anyOf: [
    form({ kind: kind("map") }),
    form({ kind: kind("me") }),
    form({ kind: kind("place"), text }),
    form({
      ...{ kind: kind("route"), to: text, from: orNull(text) },
      mode: orNull({ type: "string", enum: ASK_MODES }),
    }),
    form({
      ...{ kind: kind("reach"), mode: { type: "string", enum: ASK_MODES } },
      ...{ withinMin: { type: "number" }, from: orNull(text) },
    }),
  ],
};
/** Small words at the end of a wish, that may still be left out. */
const isAside = (key: string, value: unknown) =>
  /^(optional|not|kitchen)$/.test(key) && (value as Json).type === "boolean";

/** Every field has to be there; those that may be missing elsewhere can be null. */
function strict(schema: unknown): unknown {
  const s = schema as Json & { properties?: Json; required?: string[]; items?: unknown };
  if (s.type === "array") return { ...s, items: strict(s.items) };
  if (!s.properties) return s;
  const { properties, required = [] } = s;
  return {
    ...s,
    properties: Object.fromEntries(
      Object.entries(properties).map(([key, value]) => {
        const field = key === "where" ? WHERE : strict(value);
        return [key, required.includes(key) || isAside(key, value) ? field : orNull(field)];
      }),
    ),
    required: Object.keys(properties).filter((key) => !isAside(key, properties[key])),
  };
}
const whole = strict(SCHEMA) as Json & { properties: Json; required: string[] };
export const SMALL_SCHEMA = {
  ...whole,
  properties: { wishes: { type: "array", items: { type: "string" } }, ...whole.properties },
  required: ["wishes", ...whole.required],
};

/** Nulls stand for what is left out. */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v)]),
  );
}

/** A query in the form of a schema: its fields in that order, null for the missing ones. */
function filled(value: unknown, schema: unknown): unknown {
  const s = schema as Json & { properties?: Json; anyOf?: unknown[]; items?: unknown };
  if (value === undefined) return s.type === "array" ? [] : null;
  if (s.anyOf === WHERE.anyOf) {
    const { kind } = value as { kind: string };
    const one = WHERE.anyOf.find((f) => (f.properties.kind as { enum: string[] }).enum[0] === kind);
    return filled(value, one);
  }
  if (s.anyOf) return filled(value, s.anyOf[0]);
  if (Array.isArray(value)) return value.map((v) => filled(v, s.items));
  if (!s.properties) return value;
  return Object.fromEntries(
    Object.entries(s.properties)
      .filter(([key, of]) => key in (value as Json) || !isAside(key, of))
      .map(([key, of]) => [key, filled((value as Json)[key], of)]),
  );
}

const stop = (find: string[], more: Partial<AskStop> = {}): AskStop => ({
  ...{ find, traits: [], nearby: [] },
  ...more,
});
const eating = ["amenity=restaurant", "amenity=fast_food", "amenity=cafe"];
const map: AskQuery["where"] = { kind: "map" };

const EXAMPLES: Array<[question: string, wishes: string[], query: Partial<AskQuery>]> = [
  [
    "Linsen mit Spätzle unter 12 Euro, heute Abend um 7, gern draußen",
    ["Linsen mit Spätzle", "unter 12 Euro", "heute Abend um 7", "gern draußen"],
    {
      stops: [
        stop(eating, {
          dish: ["Linsen mit Spätzle"],
          traits: [{ id: "outdoorSeating", optional: true }],
          price: { max: 12, of: "main" },
          time: { day: "today", at: "19:00" },
        }),
      ],
    },
  ],
  [
    "vegan ramen near the opera, not a chain, still open at 11pm",
    ["vegan", "ramen", "near the opera", "not a chain", "still open at 11pm"],
    {
      stops: [
        stop(eating, {
          cuisine: ["ramen", "japanese"],
          traits: [{ id: "vegan" }, { id: "independent" }],
          time: { day: "today", at: "23:00" },
        }),
      ],
      where: { kind: "place", text: "the opera" },
    },
  ],
  [
    "welche Bäckerei hat Sonntag früh auf",
    ["Bäckerei", "Sonntag früh auf"],
    { stops: [stop(["shop=bakery"], { time: { day: "su", at: "09:00" } })] },
  ],
  [
    "café où on peut travailler avec un ordi, wifi, pas de musique",
    ["café", "travailler avec un ordi", "wifi", "pas de musique"],
    {
      stops: [stop(["amenity=cafe"], { traits: [{ id: "laptop" }, { id: "wifi" }] })],
      notUnderstood: ["pas de musique"],
    },
  ],
  [
    "a thermal bath with a sauna, ideally under 20 euros",
    ["thermal bath", "with a sauna", "ideally under 20 euros"],
    {
      stops: [
        stop(["leisure=water_park", "amenity=public_bath"], {
          price: { max: 20, of: "entry", optional: true },
          nearby: [{ find: ["leisure=sauna"], traits: [], withinM: 100 }],
        }),
      ],
      notUnderstood: ["thermal"],
    },
  ],
  [
    "Tischtennisplatte mit Bank daneben und Trinkwasser in der Nähe",
    ["Tischtennisplatte", "Bank daneben", "Trinkwasser in der Nähe"],
    {
      stops: [
        stop(["sport=table_tennis"], {
          nearby: [
            { find: ["amenity=bench"], traits: [], withinM: 50 },
            { find: ["amenity=drinking_water"], traits: [], withinM: 300 },
          ],
        }),
      ],
    },
  ],
  [
    "zaterdag eerst naar een markt en daarna koffie met taart in Delft",
    ["zaterdag", "eerst een markt", "daarna koffie met taart", "in Delft"],
    {
      stops: [
        stop(["amenity=marketplace"], { time: { day: "sa" } }),
        stop(["amenity=cafe"], { traits: [{ id: "cake" }], time: { day: "sa" } }),
      ],
      where: { kind: "place", text: "Delft" },
    },
  ],
  [
    "Apotheke, die jetzt offen ist, auf dem Weg zu Oma",
    ["Apotheke", "jetzt offen", "auf dem Weg zu Oma"],
    {
      stops: [stop(["amenity=pharmacy"], { time: { day: "today", at: "now" } })],
      where: { kind: "route", to: "Oma" },
    },
  ],
  [
    "a lake to swim in, 45 minutes by train at most, home by six",
    ["lake to swim in", "45 minutes by train at most", "home by six"],
    {
      stops: [stop(["natural=beach", "leisure=swimming_area", "leisure=bathing_place"])],
      where: { kind: "reach", mode: "transit", withinMin: 45 },
      back: "18:00",
    },
  ],
  [
    "Restaurant für 14 Leute am Freitag, wo man auch mit Karte zahlen kann, bitte kein Asiate",
    ["Restaurant", "für 14 Leute", "am Freitag", "mit Karte zahlen", "kein Asiate"],
    {
      stops: [
        stop(["amenity=restaurant"], {
          traits: [{ id: "groups" }, { id: "cards" }],
          not: { cuisine: ["asian", "chinese", "thai", "vietnamese"] },
          time: { day: "fr" },
        }),
      ],
    },
  ],
  [
    "the cheapest coffee around here, 2.50 or less, dogs allowed",
    ["cheapest", "coffee 2.50 or less", "around here", "dogs allowed"],
    {
      stops: [
        stop(["amenity=cafe"], {
          traits: [{ id: "dogs" }],
          price: { max: 2.5, of: "coffee" },
        }),
      ],
      where: { kind: "me" },
      sort: "price",
    },
  ],
  ["Wie wird das Wetter morgen?", [], { stops: [] }],
];

const examples = EXAMPLES.map(([question, wishes, query]) =>
  [
    JSON.stringify({ question }),
    JSON.stringify(
      filled({ wishes, stops: [], where: map, notUnderstood: [], ...query }, SMALL_SCHEMA),
    ),
  ].join("\n"),
).join("\n");

const at = SYSTEM.indexOf("# Examples");
export const SMALL_SYSTEM = `${SYSTEM.slice(0, at)}# The reply
First "wishes": every demand of the question, in its own words, none forgotten: kind of place, dish, price, day and hour, properties, place. Then the query. Every one of the wishes must be in it: in its field, or in notUnderstood. Fields that the question says nothing about are null.

# Examples
${examples}`;
