import { afterEach, describe, expect, it, vi } from "vitest";
import { nearbyStep } from "../search/photon.ts";
import {
  byRelevance,
  creditable,
  emptiedBy,
  type FilterKey,
  filterOptions,
  furtherExtra,
  hasMediaTags,
  hidesUnknown,
  matchesFilters,
  mediaQuery,
  notability,
  notListed,
  photoCredit,
  relevance,
  widenUntil,
} from "./nearbyRank.ts";

// Tags as the geocoder returns them (Mehringdamm, Berlin, 2026-12-06), trimmed
const CURRY36 = {
  brand: "Curry 36",
  cuisine: "sausage",
  "diet:vegan": "yes",
  "diet:vegetarian": "yes",
  opening_hours: "Mo-Su,PH 09:00-05:00",
  outdoor_seating: "sidewalk",
  takeaway: "yes",
  wheelchair: "yes",
  wikidata: "Q1144909",
  wikimedia_commons: "Category:Curry 36",
  wikipedia: "de:Curry 36",
};
const PRIMO = { cuisine: "pizza", outdoor_seating: "no", takeaway: "only" };
const FALAFEL = {
  "diet:vegan": "yes",
  "diet:vegetarian": "yes",
  outdoor_seating: "yes",
  wheelchair: "limited",
};
const BURGER = { cuisine: "burger;american", "diet:vegetarian": "yes", outdoor_seating: "yes" };

describe("notability", () => {
  it("counts a Wikidata item and an article most, details a little", () => {
    expect(notability(undefined)).toBe(0);
    expect(notability({})).toBe(0);
    expect(notability({ wikidata: "Q1" })).toBe(1);
    expect(notability({ wikidata: "Q1", wikipedia: "de:X" })).toBe(1.5);
    // article, Commons category, six of the detail tags
    expect(notability(CURRY36)).toBeCloseTo(1.5 + 0.25 + 0.3);
    expect(notability(PRIMO)).toBeCloseTo(0.1);
  });

  it("doesn't count a brand's Wikidata item on a branch", () => {
    expect(notability({ brand: "McDonald's", wikidata: "Q38076" })).toBe(0);
    // … unless the branch has an article of its own
    expect(notability({ brand: "Curry 36", wikidata: "Q1", wikipedia: "de:Curry 36" })).toBe(1.5);
  });

  it("counts hotel stars", () => {
    expect(notability({ stars: "4" })).toBeCloseTo(0.4);
    expect(notability({ stars: "3S" })).toBeCloseTo(0.3);
    expect(notability({ stars: "yes" })).toBe(0);
  });
});

describe("relevance order", () => {
  it("puts a notable place a little further before a plain one, not before one next door", () => {
    const museum = { tags: { wikidata: "Q1", wikipedia: "de:M" }, distance: 450 };
    expect(relevance(museum.tags, museum.distance)).toBeGreaterThan(relevance({}, 150));
    expect(relevance(museum.tags, museum.distance)).toBeLessThan(relevance({}, 50));
  });

  it("orders by relevance, equal ones nearest first, and leaves the input alone", () => {
    const list = [
      { id: "a", tags: {}, distance: 20 },
      { id: "b", tags: {}, distance: 10 },
      { id: "c", tags: CURRY36, distance: 300 },
      { id: "d", tags: {}, distance: 900 },
    ];
    expect(byRelevance(list).map((p) => p.id)).toEqual(["c", "b", "a", "d"]);
    expect(list[0]?.id).toBe("a");
  });
});

describe("filters", () => {
  const places = [
    { category: "amenity=fast_food", tags: CURRY36 },
    { category: "amenity=fast_food", tags: PRIMO },
    { category: "amenity=restaurant", tags: FALAFEL },
    { category: "amenity=restaurant", tags: BURGER },
    { category: "amenity=restaurant", tags: { cuisine: "pizza" } },
  ];
  const keys = (active: FilterKey[] = []) =>
    filterOptions(places, new Set(active)).map((o) => o.key);

  it("offers chips for what some of the places have, not all or none", () => {
    expect(keys()).toEqual([
      "kind:restaurant",
      "kind:fast_food",
      "attr:vegetarian",
      "attr:vegan",
      "attr:outdoor",
      "attr:wheelchair",
      "attr:takeaway",
      // a cuisine needs two places; burger, sausage and american have one
      "cuisine:pizza",
    ]);
  });

  it("keeps a chip that is on, though nothing has it any more", () => {
    expect(keys(["cuisine:thai", "attr:free"])).toEqual(
      expect.arrayContaining(["cuisine:thai", "attr:free"]),
    );
  });

  it("keeps a kind chip that is on, also where the list has only one kind left", () => {
    const parks = [{ category: "leisure=park" }, { category: "leisure=park" }];
    expect(filterOptions(parks, new Set<FilterKey>(["kind:museum"])).map((o) => o.key)).toEqual([
      "kind:museum",
    ]);
  });

  it("offers no chip that would empty the list, and counts it among the other chips' places", () => {
    const list: Array<{ tags: Record<string, string> }> = [
      { tags: { "diet:vegan": "yes" } },
      { tags: { outdoor_seating: "yes" } },
      { tags: { outdoor_seating: "yes", cuisine: "pizza" } },
      { tags: { cuisine: "pizza" } },
    ];
    const vegan = filterOptions(list, new Set<FilterKey>(["attr:vegan"])).map((o) => o.key);
    expect(vegan).not.toContain("attr:outdoor");
    expect(vegan).not.toContain("cuisine:pizza");
    const outdoor = filterOptions(list, new Set<FilterKey>(["attr:outdoor"]));
    expect(outdoor.find((o) => o.key === "attr:vegan")).toBeUndefined();
  });

  it("finds a place under each of its kinds", () => {
    const belfort = { category: "tourism=attraction", otherCategories: ["tourism=museum"] };
    expect(matchesFilters(belfort, new Set(["kind:museum"]))).toBe(true);
    expect(matchesFilters(belfort, new Set(["kind:attraction"]))).toBe(true);
  });

  it("leaves out values without a name in the user's language", () => {
    const options = filterOptions(places, new Set(), (group) => group !== "kind");
    expect(options.some((o) => o.group === "kind")).toBe(false);
  });

  it("reads outdoor seating with a place ('sidewalk') as yes, and vegan as vegetarian", () => {
    const outdoor = new Set<FilterKey>(["attr:outdoor"]);
    expect(matchesFilters({ tags: CURRY36 }, outdoor)).toBe(true);
    expect(matchesFilters({ tags: PRIMO }, outdoor)).toBe(false);
    expect(matchesFilters({ tags: { "diet:vegan": "only" } }, new Set(["attr:vegetarian"]))).toBe(
      true,
    );
    // "limited" is not wheelchair access
    expect(matchesFilters({ tags: FALAFEL }, new Set(["attr:wheelchair"]))).toBe(false);
  });

  it("combines one group's chips with or, groups with and", () => {
    const pizzaOrBurger = new Set<FilterKey>(["cuisine:pizza", "cuisine:burger"]);
    expect(places.filter((p) => matchesFilters(p, pizzaOrBurger))).toHaveLength(3);
    const andOutdoor = new Set<FilterKey>([...pizzaOrBurger, "attr:outdoor"]);
    expect(places.filter((p) => matchesFilters(p, andOutdoor))).toEqual([places[3]]);
    const veganAndOutdoor = new Set<FilterKey>(["attr:vegan", "attr:outdoor"]);
    expect(places.filter((p) => matchesFilters(p, veganAndOutdoor))).toHaveLength(2);
    expect(matchesFilters({ category: "tourism=museum" }, new Set(["kind:museum"]))).toBe(true);
    expect(matchesFilters({}, new Set())).toBe(true);
  });
});

describe("halal and kosher", () => {
  const diet = (value?: string): { tags: Record<string, string> } => ({
    tags: value ? { "diet:halal": value } : {},
  });
  const halal = new Set<FilterKey>(["attr:halal"]);

  it("takes yes and only, not limited or no", () => {
    const passing = ["yes", "only", "limited", "no"].filter((v) => matchesFilters(diet(v), halal));
    expect(passing).toEqual(["yes", "only"]);
  });

  it("offers the chip only where some places have it", () => {
    const keys = (...values: Array<string | undefined>) =>
      filterOptions(values.map(diet), new Set()).map((o) => o.key);
    expect(keys("yes", undefined)).toEqual(["attr:halal"]);
    expect(keys("no", "limited", undefined)).toEqual([]);
    expect(keys("yes", "only")).toEqual([]);
  });

  it("knows a place that doesn't say from one that says no", () => {
    expect(hidesUnknown([diet("yes"), diet()], halal)).toBe(true);
    expect(hidesUnknown([diet("yes"), diet("no"), diet("limited")], halal)).toBe(false);
    // nobody mapped whether it is halal, but the other filter rules it out
    const both = new Set<FilterKey>([...halal, "attr:wheelchair"]);
    expect(hidesUnknown([{ tags: { wheelchair: "no" } }], both)).toBe(false);
    expect(hidesUnknown([diet()], new Set())).toBe(false);
  });
});

describe("brands", () => {
  const fuel = (...brands: Array<string | undefined>) =>
    brands.map((brand) => ({
      category: "amenity=fuel",
      tags: (brand ? { brand } : {}) as Record<string, string>,
    }));
  const chips = (list: ReturnType<typeof fuel>, active: FilterKey[] = []) =>
    filterOptions(list, new Set(active), undefined, true).map(
      (o) => `${o.value} ${o.count}${o.more ? " more" : ""}`,
    );

  it("offers the most frequent first, and the rest behind 'more'", () => {
    const list = fuel("Jet", "Shell", "Aral", "Shell", "Aral", "Aral", "bft", "Esso", "Esso");
    expect(chips(list)).toEqual(["Aral 3", "Esso 2", "Shell 2", "bft 1 more", "Jet 1 more"]);
    // a single one needs no "more"
    expect(chips(list.slice(0, 6))).toEqual(["Aral 3", "Shell 2", "Jet 1"]);
  });

  it("offers none where each brand has one place, all are of one, or nobody asked", () => {
    expect(chips(fuel("Aral", "Shell", "Jet"))).toEqual([]);
    expect(chips(fuel("Aral", "ARAL"))).toEqual([]);
    expect(filterOptions(fuel("Aral", "Aral", "Jet"), new Set())).toEqual([]);
  });

  it("joins the ways a brand is written, and names it as most do", () => {
    const list = fuel("ARAL", "Aral", "Aral", "Aral AG", "BP FERMIN FERNANDEZ", "BP", undefined);
    expect(chips(list)).toEqual(["Aral 4", "BP 2"]);
    const accents = fuel("E.ON Drive", "E.ON", "EON", "Citroën", "CITROEN", "Ωmega");
    expect(chips(accents)).toEqual(["E.ON 3", "Citroën 2", "Ωmega 1"]);
    // the same beginning, but another word
    expect(chips(fuel("Total", "TotalEnergies", "TotalEnergies"))).toEqual([
      "TotalEnergies 2",
      "Total 1",
    ]);
    // the longer name alone keeps it
    expect(chips(fuel("Esso Express", "Esso Express", "Jet"))).toEqual(["Esso Express 2", "Jet 1"]);
  });

  it("keeps a brand that is on, also where the next area writes it otherwise or has none", () => {
    expect(chips(fuel("ARAL", "ARAL", "Jet"), ["brand:Aral"])).toEqual(["Aral 2", "Jet 1"]);
    expect(chips(fuel("Shell", "Jet"), ["brand:Aral"])).toEqual(["Aral 0"]);
  });

  it("asks a charging station for its operator first, and takes each of several", () => {
    const station = (tags: Record<string, string>) => ({
      category: "amenity=charging_station",
      tags,
    });
    const enbw = new Set<FilterKey>(["brand:EnBW"]);
    expect(matchesFilters(station({ operator: "EnBW", brand: "Mobility" }), enbw)).toBe(true);
    expect(matchesFilters(station({ operator: "Ionity", brand: "EnBW" }), enbw)).toBe(false);
    expect(matchesFilters(station({ brand: "ENBW" }), enbw)).toBe(true);
    expect(matchesFilters(station({ operator: "Mer; EnBW AG" }), enbw)).toBe(true);
    // who runs a filling station is not its brand
    const tenant = { category: "amenity=fuel", tags: { operator: "EnBW" } };
    expect(matchesFilters(tenant, enbw)).toBe(false);
    expect(hidesUnknown([tenant], enbw)).toBe(true);
  });

  it("combines: one of the brands, and the other filters", () => {
    const list = [
      { tags: { brand: "Aral", wheelchair: "yes" } },
      { tags: { brand: "Jet", wheelchair: "no" } },
      { tags: { brand: "Shell", wheelchair: "yes" } },
    ];
    const count = (...active: FilterKey[]) =>
      list.filter((p) => matchesFilters(p, new Set(active))).length;
    expect(count("brand:Aral", "brand:Jet")).toBe(2);
    expect(count("brand:Aral", "brand:Jet", "attr:wheelchair")).toBe(1);
  });
});

it("asks further away for what few places are, a brand as the list spells it", () => {
  const list = [
    { category: "amenity=fuel", tags: { brand: "ARAL" } },
    { category: "amenity=fuel", tags: { brand: "Aral AG" } },
    { category: "amenity=fuel", tags: { brand: "Aral: Nord, Süd" } },
    { category: "amenity=fuel", tags: { brand: "Jet" } },
  ];
  expect(furtherExtra(["brand:Aral"], list)).toEqual(["brand:aral,aral ag"]);
  expect(furtherExtra(["brand:Aral", "brand:Jet"], [])).toEqual(["brand:aral,jet"]);
  // a charging station is known by its operator
  const station = { category: "amenity=charging_station", tags: { operator: "EnBW AG" } };
  expect(furtherExtra(["brand:EnBW"], [station])).toEqual([
    "brand:enbw,enbw ag|operator:enbw,enbw ag",
  ]);
  expect(furtherExtra(["attr:halal", "attr:vegan", "attr:kosher"], list)).toEqual([
    "diet:halal:yes,only",
    "diet:kosher:yes,only",
  ]);
  // plenty of these nearby
  expect(furtherExtra(["cuisine:pizza", "attr:outdoor", "kind:cafe"], list)).toEqual([]);
});

it("adds no place twice, also when the list has it from a live feed", () => {
  const station = (id: string, north: number, operator: string) => ({
    id,
    lngLat: [7, 51 + north / 111_000] as [number, number],
    category: "amenity=charging_station",
    tags: { operator },
  });
  const listed = [
    station("N1", 0, "EnBW"),
    station("overture:1", 20, "EnBW"),
    station("charging:x:1", 1000, "EnBW AG"),
  ];
  const found = [
    station("N1", 0, "EnBW"),
    station("N2", 50, "EnBW"),
    station("N3", 1100, "EnBW"),
    station("N4", 1300, "EnBW"),
  ];
  const ids = (key: FilterKey) => notListed(found, listed, [key]).map((p) => p.id);
  expect(ids("brand:EnBW")).toEqual(["N2", "N4"]);
  // the feed's station is another one's
  expect(ids("brand:Ionity")).toEqual(["N2", "N3", "N4"]);
});

it("names the filters to blame for an empty list", () => {
  const filter = (name: string, ...passing: number[]) => ({
    name,
    test: (p: number) => passing.includes(p),
  });
  const names = (...filters: Array<ReturnType<typeof filter>>) =>
    emptiedBy([1, 2, 3], filters).map((f) => f.name);
  expect(names(filter("open", 1, 2), filter("Aral"))).toEqual(["Aral"]);
  // each has places, none has both
  expect(names(filter("open", 1), filter("Aral", 2))).toEqual(["open", "Aral"]);
});

it("knows which tags can give a thumbnail", () => {
  expect(hasMediaTags(CURRY36)).toBe(true);
  expect(hasMediaTags({ image: "File:x.jpg" })).toBe(true);
  expect(hasMediaTags(PRIMO)).toBe(false);
  expect(hasMediaTags(undefined)).toBe(false);
  // a branch tagged with its brand's item: the chain's photo would be of another branch
  expect(hasMediaTags({ brand: "McDonald's", wikidata: "Q38076" })).toBe(false);
  expect(hasMediaTags({ brand: "Curry 36", wikidata: "Q1", wikipedia: "de:Curry 36" })).toBe(true);
});

it("credits a photo's author and licence, without a © in the public domain", () => {
  expect(
    photoCredit({ author: "A. Author", license: "CC BY-SA 4.0", source: "Wikimedia Commons" }),
  ).toBe("© A. Author · CC BY-SA 4.0 · Wikimedia Commons");
  expect(photoCredit({ license: "Public domain", source: "Wikimedia Commons" })).toBe(
    "Public domain · Wikimedia Commons",
  );
  expect(photoCredit({ license: "CC0", source: "Wikimedia Commons" })).toBe(
    "CC0 · Wikimedia Commons",
  );
});

it("asks for a branch's media without its brand's item, and shows only creditable photos", () => {
  expect(mediaQuery({ brand: "McDonald's", wikidata: "Q38076", image: "File:x.jpg" })).toEqual({
    image: "File:x.jpg",
  });
  expect(mediaQuery({ wikidata: "Q1", wikimedia_commons: "Category:X" })).toEqual({
    wikidata: "Q1",
    commons: "Category:X",
  });
  expect(creditable({ author: "A", license: "CC BY-SA 3.0" })).toBe(true);
  expect(creditable({ license: "CC BY-SA 3.0" })).toBe(false);
  expect(creditable({ license: "Public domain" })).toBe(true);
  expect(creditable({ author: "A" })).toBe(false);
  expect(creditable({ license: " CC0" })).toBe(true);
  expect(creditable({ author: "A", license: "CC-BY-SA-4.0" })).toBe(true);
  // GFDL-only asks for the licence text, more than a row's credit gives
  expect(creditable({ author: "A", license: "GFDL" })).toBe(false);
  expect(creditable({ author: "A", license: "GFDL 1.2" })).toBe(false);
});

describe("widenUntil", () => {
  afterEach(() => vi.unstubAllGlobals());

  // what the lookup finds within each radius (nearest first), and whether each is open
  const within: Record<number, Array<{ id: string; open: boolean }>> = {
    1: Array.from({ length: 20 }, (_, i) => ({ id: `closed${i}`, open: false })),
    3: [
      ...Array.from({ length: 20 }, (_, i) => ({ id: `closed${i}`, open: false })),
      { id: "station", open: true },
    ],
    8: [
      ...Array.from({ length: 20 }, (_, i) => ({ id: `closed${i}`, open: false })),
      { id: "station", open: true },
      { id: "late", open: true },
    ],
  };
  const lookup = async (km: number) => ({ answer: within[km] ?? [], km });

  it("stops at the first radius with enough places", async () => {
    const { answer, km } = await widenUntil([1, 3, 8], lookup, (a) => a.length, 20);
    expect(km).toBe(1);
    expect(answer).toHaveLength(20);
  });

  // each test at a longitude of its own: answers are reused for five minutes
  const cafes = (lon: number) =>
    widenUntil(
      [1, 3, 8, 20],
      (radiusKm, steps) =>
        nearbyStep([lon, 50.94], ["amenity:cafe"], { radiusKm, widen: { steps, minimum: 2 } }),
      (places) => places.length,
      2,
    );

  it("retries the same radius on Photon and stays on its API for the rest of the list", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const params = new URL(url, "http://x").searchParams;
      const extended = params.has("radius_steps") || params.has("min_results");
      asked.push(`${params.get("radius")}${extended ? "+" : ""}`);
      return extended ? new Response(null, { status: 400 }) : Response.json({ features: [] });
    });
    expect((await cafes(6.951)).km).toBe(20);
    expect(asked).toEqual(["1+", "1", "3", "8", "20"]);
  });

  it("resumes after the server's radius when two hits are the same place", async () => {
    const asked: string[] = [];
    const cafe = (id: number) => ({
      geometry: { coordinates: [6.951, 50.94] },
      properties: { osm_type: "N", osm_id: id, name: `Café ${id}` },
    });
    vi.stubGlobal("fetch", async (url: string) => {
      const params = new URL(url, "http://x").searchParams;
      asked.push(`${params.get("radius")} → ${params.get("radius_steps")}`);
      expect(params.get("min_results")).toBe("2");
      return Response.json(
        asked.length === 1
          ? { radius_km: 3, features: [cafe(1), cafe(1)] }
          : { radius_km: 8, features: [cafe(1), cafe(2)] },
      );
    });
    const { answer, km } = await cafes(6.952);
    expect(asked).toEqual(["1 → 3,8,20", "8 → 20"]);
    expect(km).toBe(8);
    expect(answer).toHaveLength(2);
  });

  it("with open now, counts only the open ones (Sunday: all 20 nearest closed)", async () => {
    const asked: number[] = [];
    const { answer, km } = await widenUntil(
      [1, 3, 8],
      (k) => {
        asked.push(k);
        return lookup(k);
      },
      async (a) => a.filter((p) => p.open).length,
      1,
    );
    expect(km).toBe(3);
    expect(asked).toEqual([1, 3]);
    expect(answer.some((p) => p.id === "station")).toBe(true);
  });

  it("keeps the radius cap: the widest answer when never enough", async () => {
    const { answer, km } = await widenUntil(
      [1, 3, 8],
      lookup,
      (a) => a.filter((p) => p.open).length,
      20,
    );
    expect(km).toBe(8);
    expect(answer).toHaveLength(22);
  });
});
