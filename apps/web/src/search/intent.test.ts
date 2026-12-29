import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  extraParams,
  type FilterId,
  matchesIntent,
  type NoteId,
  parseQuery,
  type QueryIntent,
} from "./intent.ts";
import { PLACE_KINDS, placeKinds } from "./kindTable.ts";

interface Case {
  q: string;
  /** App language where a word is ambiguous. Defaults to English. */
  lang?: string;
  intent: Partial<QueryIntent> | null;
  search?: string;
  /** What it asks for if its `location` is a town ("Köln Apotheke"); without it a name. */
  guess?: Partial<QueryIntent>;
  /** A query we don't understand yet, and why (kept so a fix shows up here). */
  gap?: string;
}

// shared with the Android app's QueryIntentTest: the eval set of query understanding
const cases = JSON.parse(
  readFileSync(new URL("./intent-cases.json", import.meta.url), "utf8"),
) as Case[];

const { words } = placeKinds(PLACE_KINDS, "en");

const full = (i: Partial<QueryIntent>): QueryIntent => ({
  categories: i.categories ?? [],
  filters: i.filters ?? ([] as FilterId[]),
  nearMe: i.nearMe ?? false,
  notes: i.notes ?? ([] as NoteId[]),
  ...(i.cuisine ? { cuisine: i.cuisine } : {}),
  ...(i.location ? { location: i.location } : {}),
  ...(i.nearest ? { nearest: true as const } : {}),
});

describe("parseQuery: the eval set", () => {
  it.each(cases)("$q", (c) => {
    const parsed = parseQuery(c.q, c.lang ? placeKinds(PLACE_KINDS, c.lang).words : words);
    expect(parsed.intent ?? null).toEqual(c.intent ? full(c.intent) : null);
    if (c.guess) expect(parsed.guess).toEqual(full(c.guess));
    if (c.search !== undefined) expect(parsed.searchText).toBe(c.search);
  });

  it("covers all four languages and names, and says which queries are gaps", () => {
    expect(cases.length).toBeGreaterThanOrEqual(80);
    expect(cases.filter((c) => c.gap).every((c) => c.intent === null)).toBe(true);
  });
});

describe("parseQuery: the category words of the search (were matchCategory)", () => {
  const category = (q: string) => parseQuery(q).intent?.categories[0];
  it("understands category words in English, German, Dutch and French", () => {
    expect(category("Apotheke")).toBe("pharmacy");
    expect(category("laadpaal")).toBe("charging");
    expect(category("Ladesäule")).toBe("charging");
    expect(category("gas station")).toBe("fuel");
    expect(category("Cafés in der Nähe")).toBe("cafe");
    expect(category("parkeergarage")).toBe("parking");
    expect(category("pinautomaat")).toBe("atm");
    expect(category("Geldautomat")).toBe("atm");
    expect(category("toiletten")).toBe("toilets");
    expect(category("postkantoor")).toBe("post");
    expect(category("pharmacie")).toBe("pharmacy");
    expect(category("Borne de recharge")).toBe("charging");
    expect(category("station-service")).toBe("fuel");
    expect(category("distributeur à proximité")).toBe("atm");
    expect(category("chambre d'hôte")).toBe("hotel");
    expect(category("bureau de poste")).toBe("post");
  });

  it("understands the names of trades (without chips of their own)", () => {
    expect(category("Metzger")).toBe("butcher");
    expect(category("Fleischerei")).toBe("butcher");
    expect(category("slagerij")).toBe("butcher");
    expect(category("Bäckerei")).toBe("bakery");
    expect(category("boulangerie")).toBe("bakery");
    expect(category("Friseur in der Nähe")).toBe("hairdresser");
    expect(category("Arzt")).toBe("doctors");
    expect(category("huisarts")).toBe("doctors");
    expect(category("Bank")).toBe("bank");
    expect(category("kapsalon")).toBe("hairdresser");
  });

  it("understands things to do and museums", () => {
    expect(category("Sehenswürdigkeiten")).toBe("sights");
    expect(category("things to do")).toBe("sights");
    expect(category("bezienswaardigheden")).toBe("sights");
    expect(category("que faire")).toBe("sights");
    expect(category("Museum")).toBe("museum");
    expect(category("musées")).toBe("museum");
    // a museum's name is a name
    expect(category("Museum Ludwig")).toBeUndefined();
  });

  it("matches while typing, but not names or short input", () => {
    expect(category("tanks")).toBe("fuel");
    expect(category("gas sta")).toBe("fuel");
    expect(category("Hotel Adlon")).toBeUndefined();
    expect(category("Köln")).toBeUndefined();
    // a town, though "metzger" begins with it
    expect(category("Metz")).toBeUndefined();
    expect(category("Sparkasse")).toBeUndefined();
    expect(category("ca")).toBeUndefined();
    expect(category("")).toBeUndefined();
  });
});

describe("parseQuery while typing", () => {
  it("takes a begun modifier at the end as the whole one", () => {
    expect(parseQuery("pizza near m").intent).toMatchObject({ nearMe: true, cuisine: "pizza" });
    expect(parseQuery("Café geöf").intent?.filters).toEqual(["open"]);
    expect(parseQuery("Apotheke in der N").intent?.nearMe).toBe(true);
  });

  it("does not guess from one or two letters", () => {
    expect(parseQuery("pizza n").intent).toBeUndefined();
    expect(parseQuery("pizza in").intent).toMatchObject({ cuisine: "pizza" });
    expect(parseQuery("pizza in").intent?.location).toBeUndefined();
  });
});

describe("filters", () => {
  const pizza = { cuisine: "pizza" as const, filters: [] as FilterId[] };
  it("passes places by their cuisine tag or a word of their name", () => {
    expect(matchesIntent({ name: "Slice it!", tags: { cuisine: "italian;pizza" } }, pizza)).toBe(
      true,
    );
    expect(matchesIntent({ name: "Pizzeria Bürgerhof" }, pizza)).toBe(true);
    // a related cuisine tag doesn't hide the name; umlauts kept; a three-letter word whole
    expect(matchesIntent({ name: "Pizza Licata", tags: { cuisine: "italian" } }, pizza)).toBe(true);
    const burger = { cuisine: "burger" as const, filters: [] as FilterId[] };
    expect(matchesIntent({ name: "Bürgerhof", tags: { cuisine: "german" } }, burger)).toBe(false);
    expect(matchesIntent({ name: "Bürgerstuben" }, burger)).toBe(false);
    expect(matchesIntent({ name: "Burgerladen" }, burger)).toBe(true);
    const fish = { cuisine: "seafood" as const, filters: [] as FilterId[] };
    expect(matchesIntent({ name: "Visconti" }, fish)).toBe(false);
    expect(matchesIntent({ name: "Gasthaus Fischer", tags: { cuisine: "german" } }, fish)).toBe(
      false,
    );
    expect(matchesIntent({ name: "Fischerhütte" }, fish)).toBe(true);
    expect(matchesIntent({ name: "Vis & Meer" }, fish)).toBe(true);
    expect(matchesIntent({ name: "Döner Palast" }, { ...pizza, cuisine: "kebab" })).toBe(true);
    expect(matchesIntent({ name: "Gaffel am Dom", tags: { cuisine: "regional" } }, pizza)).toBe(
      false,
    );
  });

  it("checks the OSM tags of each filter", () => {
    const allDay = { filters: ["allDay"] as FilterId[] };
    expect(matchesIntent({ name: "x", tags: { opening_hours: "24/7" } }, allDay)).toBe(true);
    expect(matchesIntent({ name: "x", tags: { opening_hours: "24/7; Dec 25 off" } }, allDay)).toBe(
      false,
    );
    const vegan = { filters: ["vegan"] as FilterId[] };
    expect(matchesIntent({ name: "x", tags: { "diet:vegan": "only" } }, vegan)).toBe(true);
    expect(matchesIntent({ name: "x", tags: { "diet:vegan": "no" } }, vegan)).toBe(false);
    expect(matchesIntent({ name: "x", tags: { cuisine: "vegan" } }, vegan)).toBe(true);
    const terrace = { filters: ["outdoor", "wheelchair"] as FilterId[] };
    expect(
      matchesIntent({ name: "x", tags: { outdoor_seating: "yes", wheelchair: "yes" } }, terrace),
    ).toBe(true);
    expect(
      matchesIntent(
        { name: "x", tags: { outdoor_seating: "yes", wheelchair: "limited" } },
        terrace,
      ),
    ).toBe(false);
    // "open" needs the clock: the panel checks it
    expect(matchesIntent({ name: "x" }, { filters: ["open"] })).toBe(true);
    expect(
      matchesIntent({ name: "x", tags: { opening_hours: "24/7" } }, { filters: ["allDay"] }),
    ).toBe(true);
  });

  it("asks the geocoder for the same (osm_extra)", () => {
    expect(extraParams({ cuisine: "pizza", filters: ["open", "vegan"] })).toEqual([
      "cuisine:pizza",
      "diet:vegan:yes,only|cuisine:vegan",
    ]);
    expect(extraParams({ filters: ["open"] })).toEqual([]);
  });
});
