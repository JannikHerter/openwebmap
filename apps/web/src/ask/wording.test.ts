import { type AskCheck, type AskPlace, type AskQuery, TRAITS } from "@openwebmap/shared/ask";
import { expect, test } from "vitest";
import {
  checkDetails,
  checkLabel,
  chipsOf,
  kindsLabel,
  likelyReason,
  pageUrl,
  placeOf,
  shortfall,
  sourceLabel,
  timeLabel,
  verdictOf,
  wishLabel,
} from "./wording.ts";

const metres = (m: number) => `${m} m`;

const QUERY: AskQuery = {
  stops: [
    {
      find: ["amenity=restaurant"],
      cuisine: ["italian"],
      dish: ["Käsespätzle", "Kässpätzle"],
      traits: [{ id: "quiet" }, { id: "vegan" }, { id: "view", optional: true }],
      price: { max: 15, of: "main" },
      time: { day: "su" },
      nearby: [{ find: ["leisure=playground"], traits: [{ id: "fenced" }], withinM: 300 }],
    },
  ],
  where: { kind: "me" },
  sort: "price",
  notUnderstood: ["romantic"],
};

test("a query as chips, in words", () => {
  const { stops, whole } = chipsOf(QUERY, metres, { currency: "EUR" });
  expect(stops.map((chips) => chips.map((chip) => chip.label))).toEqual([
    [
      "Restaurant",
      "Italian",
      "Offers: Käsespätzle / Kässpätzle",
      "Quiet",
      "Vegan",
      "If possible: With a view",
      "Mains up to €15",
      "Open Sunday",
      "Playground · Fenced within 300 m",
    ],
  ]);
  expect(whole.map((chip) => chip.label)).toEqual(["Near you", "Cheapest first"]);
});

test("each chip takes away its own wish and leaves the query as it was", () => {
  const before = structuredClone(QUERY);
  const { stops, whole } = chipsOf(QUERY, metres);
  const without = Object.fromEntries(
    [...(stops[0] ?? []), ...whole].map((c) => [c.key, c.without]),
  );
  expect(without.kind).toBeUndefined();
  expect(without["trait-vegan"]?.stops[0]?.traits.map((trait) => trait.id)).toEqual([
    "quiet",
    "view",
  ]);
  expect(without.price?.stops[0]).not.toHaveProperty("price");
  expect(without.time?.stops[0]).not.toHaveProperty("time");
  expect(without["nearby-0"]?.stops[0]?.nearby).toEqual([]);
  expect(without.where?.where).toEqual({ kind: "map" });
  expect(without.sort).not.toHaveProperty("sort");
  expect(QUERY).toEqual(before);
});

test("of several stops each can go", () => {
  const stop = (find: string) => ({ find: [find], traits: [], nearby: [] });
  const query: AskQuery = {
    stops: [stop("amenity=cafe"), stop("tourism=museum")],
    where: { kind: "map" },
    notUnderstood: [],
  };
  const { stops } = chipsOf(query, metres);
  expect(stops.map(([kind]) => kind?.without?.stops[0]?.find)).toEqual([
    ["tourism=museum"],
    ["amenity=cafe"],
  ]);
});

test("every trait has a word of its own", () => {
  const labels = TRAITS.map((id) => wishLabel({ type: "trait", id }, metres));
  expect(new Set(labels).size).toBe(TRAITS.length);
});

test("kinds without a word are left out", () => {
  expect(kindsLabel(["amenity=cafe", "amenity=restaurant"])).toBe("Café / Restaurant");
  expect(kindsLabel(["building=yes"])).toBe("Place");
});

test("times", () => {
  expect(timeLabel({ day: "today", at: "now" })).toBe("Open now");
  expect(timeLabel({ day: "today", at: "now", kitchen: true })).toBe("Kitchen open now");
  expect(timeLabel({ day: "weekend" })).toBe("Open at the weekend");
  expect(timeLabel({ day: "tu", until: "22:00" })).toMatch(
    /^Open Tuesday until (22:00|10:00\sPM)$/,
  );
});

const vegan: AskCheck = { wish: { type: "trait", id: "vegan" }, verdict: "yes" };

test("anything but a yes or a no is not known, and says nothing more", () => {
  const strange = { ...vegan, verdict: "probably" } as unknown as AskCheck;
  expect(verdictOf(strange)).toBe("unknown");
  const unknown: AskCheck = {
    wish: { type: "open", time: { day: "su" } },
    verdict: "unknown",
    detail: { hours: "10:00–18:00" },
  };
  expect(checkLabel(unknown, metres)).toBe("Open Sunday: not known");
  expect(checkDetails(unknown, metres)).toEqual([]);
  expect(checkLabel(vegan, metres)).toBe("Vegan: yes");
  expect(checkLabel({ ...vegan, verdict: "no" }, metres)).toBe("Vegan: no");
});

test("what nobody says is only probable, and says why", () => {
  const snack: AskCheck = {
    wish: { type: "kitchen", time: { day: "today", at: "now" } },
    verdict: "yes",
    likely: "kitchen",
    evidence: { source: "osm", quote: "opening_hours=11:00-23:00" },
  };
  expect(checkLabel(snack, metres)).toMatch(/: probably$/);
  expect(likelyReason(snack)).toMatch(/snack bar/);
  expect(likelyReason(vegan)).toBeUndefined();
});

test("a place's own word is never a yes where it can make people ill", () => {
  const claim = (id: "glutenFree" | "halal" | "vegan", source: "website" | "osm"): AskCheck => ({
    wish: { type: "trait", id },
    verdict: "yes",
    evidence: { source },
  });
  expect(checkLabel(claim("glutenFree", "website"), metres)).toBe("Gluten-free: not sure");
  expect(verdictOf(claim("halal", "website"))).toBe("unsure");
  expect(verdictOf(claim("halal", "osm"))).toBe("yes");
  expect(verdictOf(claim("vegan", "website"))).toBe("yes");
  expect(verdictOf({ ...claim("halal", "website"), verdict: "no" })).toBe("no");
});

test("details: hours, the dish with its price, the place close by", () => {
  expect(
    checkDetails(
      {
        wish: { type: "price", price: { max: 15, of: "main" } },
        verdict: "yes",
        detail: { dish: "Linsencurry", price: 12.5 },
      },
      metres,
      "EUR",
    ),
  ).toEqual(["Linsencurry €12.50"]);
  expect(
    checkDetails(
      {
        wish: { type: "nearby", nearby: { find: ["amenity=cafe"], traits: [], withinM: 300 } },
        verdict: "yes",
        detail: { place: { id: "n5", lat: 48, lon: 10, distanceM: 120 } },
      },
      metres,
    ),
  ).toEqual(["Café (120 m)"]);
});

test("where a fact comes from, and when it was read", () => {
  expect(sourceLabel({ source: "website", date: "2026-12-24" })).toMatch(
    /^Website, read (Dec 24, 2026|24 Dec 2026)$/,
  );
  expect(sourceLabel({ source: "website", date: "someday" })).toBe("Website");
  expect(sourceLabel({ source: "osm", date: "2026-03-10" })).toBe(
    "OpenStreetMap, checked Mar 2026",
  );
  expect(sourceLabel({ source: "osm" })).toBe("OpenStreetMap");
  expect(sourceLabel({ source: "overture", date: "2026-03-10" })).toBe("Overture");
});

test("only web pages become links", () => {
  expect(pageUrl("https://example.org/menu")).toBe("https://example.org/menu");
  for (const url of ["javascript:alert(1)", "data:text/html,x", "/menu", "", undefined])
    expect(pageUrl(url)).toBeUndefined();
});

test("what a place falls short of, without the wishes that were only 'if possible'", () => {
  const place: AskPlace = {
    ...{ id: "n1", kind: "amenity=cafe", lat: 48, lon: 10, distanceM: 5 },
    checks: [
      vegan,
      { wish: { type: "trait", id: "quiet" }, verdict: "unknown" },
      { wish: { type: "trait", id: "dogs" }, verdict: "no" },
      {
        ...{ wish: { type: "trait", id: "vegetarian" }, verdict: "unknown" },
        evidence: { source: "website" },
      },
      { wish: { type: "trait", id: "view", optional: true }, verdict: "no" },
    ],
  };
  expect(shortfall(place, metres)).toEqual({
    missed: ["Dogs allowed"],
    unsure: ["Vegetarian"],
    unknown: ["Quiet"],
  });
});

test("an answer has the ids the rest of the app uses", () => {
  const found = { kind: "amenity=cafe", lat: 48, lon: 10, distanceM: 5, checks: [] };
  expect(placeOf({ ...found, id: "w12", name: "Blau" })).toMatchObject({
    id: "W12",
    name: "Blau",
    osm: { type: "way", id: 12 },
  });
  const overture = placeOf({ ...found, id: "o08f1-22" });
  expect(overture).toMatchObject({ id: "overture:08f1-22", name: "Café" });
  expect(overture.osm).toBeUndefined();
});

test("what must not be, may be, and what an answer is compared with", () => {
  const query: AskQuery = {
    stops: [
      {
        find: ["leisure=swimming_pool"],
        not: { cuisine: ["pizza"] },
        traits: [{ id: "dogs", not: true }],
        price: { max: 10, of: "entry", optional: true },
        time: { day: "su", optional: true },
        nearby: [],
        where: { kind: "place", text: "Ulm" },
      },
    ],
    where: { kind: "reach", withinMin: 60, mode: "transit" },
    back: "19:00",
    than: "closer",
    notUnderstood: [],
  };
  const { stops, whole } = chipsOf(query, metres, { currency: "CHF", than: "Westbad" });
  const labels = stops[0]?.map((chip) => chip.label);
  expect(labels?.slice(1)).toEqual([
    "Not: Pizza",
    "Not: Dogs allowed",
    expect.stringMatching(/^If possible: .*CHF\s10$/),
    "If possible: Open Sunday",
    "Near Ulm",
  ]);
  expect(whole.map((chip) => chip.label)).toEqual([
    expect.stringMatching(/1 h|60 min/),
    expect.stringMatching(/19:00|7:00\sPM/),
    expect.stringContaining("Westbad"),
  ]);
  expect(stops[0]?.[1]?.without?.stops[0]?.not).toEqual({});
  // elsewhere there is no way home by seven
  expect(whole[0]?.without).toMatchObject({ where: { kind: "map" } });
  expect(whole[0]?.without?.back).toBeUndefined();
  // without an answer before there is nothing it could be closer than
  expect(chipsOf(query, metres).whole).toHaveLength(2);
});

test("a price is told in the money of the place, not of the map's middle", () => {
  const paid = (currency?: "CHF"): AskCheck => ({
    wish: { type: "price", price: { max: 20, of: "main" } },
    verdict: "yes",
    detail: { dish: "Rösti", price: 18, ...(currency ? { currency } : {}) },
  });
  expect(checkDetails(paid("CHF"), metres, "EUR")).toEqual([
    expect.stringMatching(/^Rösti CHF\s18$/),
  ]);
  expect(checkDetails(paid(), metres, "EUR")).toEqual([expect.stringMatching(/^Rösti €18$/)]);
});

test("a wish turned round is told as the fact itself", () => {
  const dogs = (verdict: AskCheck["verdict"]): AskCheck => ({
    wish: { type: "trait", id: "dogs", not: true },
    verdict,
  });
  // the wish "no dogs" is met: dogs are not welcome
  expect(checkLabel(dogs("yes"), metres)).toBe("Dogs allowed: no");
  expect(checkLabel(dogs("no"), metres)).toBe("Dogs allowed: yes");
  expect(checkLabel(dogs("unknown"), metres)).toBe("Dogs allowed: not known");
});

test("shows crowns in the money of the country asked about", () => {
  const label = (currency?: "SEK" | "EUR") => {
    const price = { max: 100, of: "entry", among: ["DKK", "SEK"] } as const;
    const query: AskQuery = {
      stops: [{ find: [], traits: [], nearby: [], price: { ...price, among: [...price.among] } }],
      where: { kind: "map" },
      notUnderstood: [],
    };
    return chipsOf(query, metres, { currency }).stops[0]?.at(-1)?.label;
  };
  expect(label("SEK")).toMatch(/SEK\s100$/);
  // (never euros: nobody said so)
  expect(label("EUR")).toMatch(/DKK\s100$/);
});
