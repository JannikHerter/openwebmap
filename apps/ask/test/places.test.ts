import type { AskTime } from "@openwebmap/shared/ask";
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine.ts";
import {
  kindsOf,
  markNamesakes,
  NAMESAKES,
  notInOsm,
  osmPlace,
  overturePlace,
} from "../src/places.ts";
import { Store } from "../src/store.ts";
import { isOutdoorPool, traitFromTags } from "../src/tags.ts";
import { closedForNow, openThen } from "../src/time.ts";

/** A Tuesday in January. */
const now = new Date(2027, 0, 12, 15, 0);
const HERE = { lon: 10, lat: 48.4 };
const DE = { country: "de", state: "DE-BW" };

describe("what a place is", () => {
  it("tells a lake from a river, and neither is a fountain's basin", () => {
    const water = (more: Record<string, string>) => kindsOf({ natural: "water", ...more });
    expect(water({ water: "lake" })).toEqual(["natural=water", "water=lake"]);
    expect(water({ name: "Lac d'Annecy" })).toEqual(["natural=water", "water=lake"]);
    expect(water({ name: "Blautopfsee" })).toContain("water=lake");
    expect(water({ name: "Altarm" })).toEqual(["natural=water"]);
    expect(water({ water: "river", name: "Kleiner See" })).toEqual([
      "natural=water",
      "water=river",
    ]);
    expect(water({ water: "basin" })).not.toContain("natural=water");
    expect(water({ water: "fountain", amenity: "fountain" })).not.toContain("natural=water");
    // the words that say more are no kinds of their own
    expect(kindsOf({ water: "lake", castle_type: "palace", recycling_type: "centre" })).toEqual([]);
  });

  it("knows an embassy in a castle, a staffed recycling centre and a real pump", () => {
    expect(kindsOf({ historic: "castle", office: "diplomatic" })).toEqual(["office=diplomatic"]);
    expect(kindsOf({ historic: "castle", castle_type: "palace" })).toEqual([
      "historic=castle",
      "castle_type=palace",
    ]);
    expect(kindsOf({ amenity: "recycling", recycling_type: "container" })).not.toContain(
      "recycling_type=centre",
    );
    const station = { amenity: "bicycle_repair_station" };
    expect(kindsOf({ ...station, "service:bicycle:pump": "yes" })).toContain(
      "amenity=compressed_air",
    );
    expect(kindsOf({ ...station, "service:bicycle:pump": "no" })).toHaveLength(1);
  });

  it("takes a roof at the bus stop for no shade, and a free first hour for no free place", () => {
    const shade = (more: Record<string, string>) => traitFromTags("shade", more)?.value;
    expect(shade({ amenity: "bench", covered: "yes" })).toBe(true);
    const bus = { amenity: "shelter", shelter_type: "public_transport", covered: "yes" };
    expect(shade(bus)).toBeUndefined();
    const free = (more: Record<string, string>) =>
      traitFromTags("free", { amenity: "parking", ...more })?.value;
    expect([free({ fee: "no" }), free({ fee: "yes" })]).toEqual([true, false]);
    expect(free({ fee: "yes", "fee:conditional": "no @ (stay < 1 day)" })).toBeUndefined();
  });

  it("tells a tower to go up from others, a cave from a tunnel, and what a shop rents", () => {
    const tower = (more: Record<string, string>) => kindsOf({ man_made: "tower", ...more });
    expect(tower({ "tower:type": "observation" })).toContain("tower:type=observation");
    expect(tower({ tourism: "viewpoint" })).toContain("tower:type=observation");
    expect(tower({ name: "Aussichtsturm Roßberg" })).toContain("tower:type=observation");
    const bells = { "tower:type": "bell_tower", tourism: "viewpoint" };
    expect(tower(bells)).not.toContain("tower:type=observation");
    expect(traitFromTags("free", { man_made: "tower", ...bells })).toBeUndefined();
    expect(kindsOf({ "tower:type": "observation" })).toEqual([]);
    expect(kindsOf({ natural: "cave_entrance", name: "Alter Bahntunnel" })).toEqual([]);
    expect(kindsOf({ natural: "cave_entrance", name: "Bärenhöhle" })).toHaveLength(1);
    expect(kindsOf({ shop: "sports", "ski:rental": "yes" })).toContain("rental=ski");
    expect(kindsOf({ shop: "ski", rental: "ski;snowboard" })).toContain("rental=snowboard");
    expect(kindsOf({ amenity: "boat_rental", kayak_rental: "yes" })).toContain("rental=boat");
    expect(kindsOf({ shop: "sports", "ski:rental": "no" })).toEqual(["shop=sports"]);
    // of roads and rivers only where one goes to
    expect(kindsOf({ waterway: "river", highway: "primary", landuse: "farmland" })).toEqual([]);
    expect(kindsOf({ waterway: "waterfall" })).toEqual(["waterway=waterfall"]);
  });

  it("leaves out what is only for customers, but not the shop itself", () => {
    const place = (properties: Record<string, string>) =>
      osmPlace({
        geometry: { type: "Point", coordinates: [10, 48] },
        properties: { "@type": "node", "@id": 1, access: "customers", ...properties },
      });
    for (const amenity of ["toilets", "parking", "drinking_water"])
      expect(place({ amenity }), amenity).toBeUndefined();
    expect(place({ amenity: "cafe" })).toBeDefined();
    expect(place({ amenity: "charging_station" })).toBeDefined();
  });

  it("doesn't take Overture's word for a sauna", () => {
    const place = (name: string) =>
      overturePlace({
        ...{ osm_key: "leisure", osm_value: "sauna", name: { name }, centroid: [10, 48] },
        extra: { "overture:id": "x" },
      });
    expect(place("Nail Art Lounge")).toBeUndefined();
    expect(place("Day Spa Kosmetik")).toBeUndefined();
    expect(place("Sauna am Park")).toBeDefined();
  });

  it("tells a restaurant from the bus stop with its name", () => {
    const place = (id: string, tags: Record<string, string>) => ({
      ...{ id, lon: 10, lat: 48.4 },
      tags: { name: "Hirsch", ...tags } as Record<string, string>,
    });
    const overture = [place("o1", { amenity: "restaurant" })];
    expect(notInOsm(overture, [place("n1", { highway: "bus_stop" })])).toHaveLength(1);
    expect(notInOsm(overture, [place("n2", { amenity: "restaurant" })])).toEqual([]);
  });

  it("finds a chain by names that begin alike", () => {
    const at = (name: string, i: number) => ({
      ...{ id: `n${i}`, lon: 10, lat: 48.4 + i / 200 },
      tags: { shop: "bakery", name } as Record<string, string>,
    });
    const places = [
      ...[
        "Bäckerei Staib",
        "Bäckerei Staib am Markt",
        "Staib Bäckerei",
        "Bäckerei Staib Söflingen",
      ],
      ...["Bäckerei Bayer", "Bäckerei", "Le Pain"],
    ].map(at);
    markNamesakes(places);
    expect(places.filter((p) => p.tags[NAMESAKES]).map((p) => p.tags.name)).toEqual([
      "Bäckerei Staib",
      "Bäckerei Staib am Markt",
      "Bäckerei Staib Söflingen",
    ]);
  });
});

describe("indoors and in season", () => {
  const says = (tags: Record<string, string>) => traitFromTags("indoor", tags)?.value;
  it("knows the museums and theatres that are outside", () => {
    expect(says({ amenity: "theatre" })).toBe(true);
    expect(says({ amenity: "theatre", "theatre:type": "open_air" })).toBe(false);
    expect(says({ tourism: "museum", name: "Freilichtmuseum Beuren" })).toBe(false);
    expect(says({ tourism: "museum", museum: "open_air", indoor: "yes" })).toBe(true);
    expect(traitFromTags("outdoor", { leisure: "water_park", water_park: "outdoor" })?.value).toBe(
      true,
    );
    expect(isOutdoorPool({ leisure: "water_park", name: "Freibad Ost" })).toBe(true);
    // the name says it of an indoor pool, too, and a shop for swimmers is none
    expect(says({ leisure: "sports_centre", sport: "swimming", name: "Hallenbad West" })).toBe(
      true,
    );
    expect(says({ leisure: "swimming_pool", name: "Freibad Ost" })).toBe(false);
    expect(says({ leisure: "swimming_pool", name: "Westbad" })).toBeUndefined();
    expect(kindsOf({ shop: "sports", sport: "swimming" })).toEqual(["shop=sports"]);
    expect(isOutdoorPool({ leisure: "water_park", name: "Hallen- und Freibad" })).toBe(false);
  });

  it("knows what is closed until spring", () => {
    const closed = (hours: string, at = now) => closedForNow(hours, at, HERE, DE);
    expect(closed("May-Sep: Mo-Su 09:00-20:00")).toBe(true);
    expect(closed("May-Sep: Mo-Su 09:00-20:00", new Date(2027, 5, 1))).toBe(false);
    expect(closed("Mo-Fr 09:00-20:00")).toBe(false);
    expect(closed("closed")).toBe(true);
    expect(closed("Mo-Su 09:00-20:00; Jan 1-20 off")).toBe(false);
    // no mapper meant this to be read: nobody knows
    expect(closed("sometimes in winter")).toBe(false);
  });

  it("reads the hours behind a comment as those of the same days", () => {
    const hours = 'Mo 07:00-07:30 "blood tests", 07:30-10:00 open; We 13:00-16:00';
    const open = (day: "mo" | "we" | "fr", at: string) =>
      openThen(hours, { day, at }, now, HERE, DE).verdict;
    expect([open("mo", "08:00"), open("we", "14:00")]).toEqual(["yes", "yes"]);
    expect([open("we", "08:00"), open("fr", "08:00")]).toEqual(["no", "no"]);
  });

  it("counts no brunch on a day whose morning is over, if there is another day", () => {
    const saturday = new Date(2027, 0, 16, 16, 0);
    const brunch = (hours: string, morning?: "open" | "day") =>
      openThen(hours, { day: "weekend" }, saturday, HERE, DE, undefined, morning).verdict;
    const cafe = "Sa 09:00-18:00; Su off";
    expect([brunch(cafe), brunch(cafe, "day"), brunch(cafe, "open")]).toEqual(["yes", "no", "no"]);
    const bar = "Sa 09:00-18:00; Su 17:00-22:00";
    expect([brunch(bar, "day"), brunch(bar, "open")]).toEqual(["yes", "no"]);
    expect(brunch("Sa-Su 09:00-18:00", "open")).toBe("yes");
  });

  it("says that round the clock is round the clock", () => {
    expect(openThen("24/7", { day: "today" }, now, HERE, DE)).toEqual({
      verdict: "yes",
      hours: "00:00–24:00",
    });
    expect(openThen("Mo-Su 18:00-02:00", { day: "today" }, now, HERE, DE).hours).toBe(
      "18:00–02:00",
    );
  });

  it("gives the night to the day it begins on, whatever the next day's rule says", () => {
    const at = (hours: string, day: "mo" | "tu" | "th" | "fr", time: Partial<AskTime>) =>
      openThen(hours, { day, ...time }, now, HERE, DE);
    const bar = "Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00";
    expect(at(bar, "th", { until: "01:00" })).toEqual({ verdict: "yes", hours: "18:00–01:00" });
    expect(at(bar, "th", { until: "02:00" }).verdict).toBe("no");
    expect(at("Fr 17:00-02:00; Sa 17:00-24:00", "fr", {}).hours).toBe("17:00–02:00");
    expect(at("Mo-Su 18:00-02:00; Tu off", "mo", { until: "02:00" }).verdict).toBe("yes");
    // Tuesday's night there wasn't: nobody is there on Wednesday at one
    expect(at("Mo-Su 18:00-02:00; Tu off", "tu", {}).verdict).toBe("no");
    expect(at("Mo-Su 18:00-05:00; Fr 18:00-22:00", "fr", { until: "01:00" }).verdict).toBe("no");
    expect(at("Mo-Th 00:00-24:00; Fr 00:00-20:00", "th", { until: "02:00" }).verdict).toBe("yes");
  });

  it("shows no hours for a remark, and says when nobody knows the end", () => {
    const today = (hours: string) => openThen(hours, { day: "today" }, now, HERE, DE);
    expect(today('"nach Vereinbarung"')).toEqual({ verdict: "unknown" });
    expect(today('Mo-Su "by appointment"')).toEqual({ verdict: "unknown" });
    // (the one pharmacy on duty is open, and nobody says that it is this one)
    expect(today('Mo-Su open "Notdienst"').verdict).toBe("unknown");
    expect(today('Mo-Su 09:00-17:00 "sur rendez-vous"').verdict).toBe("unknown");
    expect(today('Mo-Su 06:30-24:00 open "warme Küche bis 22:00"').verdict).toBe("yes");
    expect(today("Mo-Su 08:30-24:00+").hours).toBe("08:30–00:00+");
    expect(today("Mo-Su 18:00+").hours).toBe("18:00+");
  });

  it("knows that the sun sets at another time elsewhere", () => {
    const at = (lon: number, lat: number) =>
      openThen("sunrise-sunset", { day: "today" }, now, { lon, lat }, DE).hours;
    expect(at(6, 47)).not.toBe(at(14, 54));
  });
});

describe("what is worth showing", () => {
  const store = new Store(":memory:", true);
  store.setMeta("area", "[9.9,48.3,10.1,48.5]");
  const north = (m: number) => 48.4 + m / 111_000;
  const add = (id: string, m: number, tags: Record<string, string>) =>
    store.add({ id, lon: 10, lat: north(m), tags });
  add("n1", 100, { amenity: "bench" });
  add("n2", 120, { amenity: "bench" });
  add("n3", 400, { amenity: "bench" });
  add("w4", 200, { leisure: "swimming_pool", name: "Freibad" });
  add("w5", 300, { leisure: "swimming_pool", name: "Bad", opening_hours: "Jun-Aug: 10:00-19:00" });
  add("w6", 1500, { leisure: "swimming_pool", name: "Westbad" });
  add("r6", 1520, { leisure: "swimming_pool", name: "Westbad" });
  // a lake two kilometres long, with a café on its shore
  const shore = (m: number): [number, number] => [10.02, north(m)];
  const lake = osmPlace({
    geometry: {
      type: "Polygon",
      coordinates: [[shore(0), shore(2000), [10.04, north(2000)], [10.04, north(0)], shore(0)]],
    },
    properties: { "@type": "way", "@id": 7, natural: "water", water: "lake", name: "Langsee" },
  });
  if (lake) store.add(lake);
  store.add({
    id: "n8",
    lon: 10.0195,
    lat: north(300),
    tags: { amenity: "cafe", name: "Seeblick" },
  });
  const engine = new Engine(store);
  const ask = (find: string[], nearby: string[] = []) =>
    engine.answer(
      {
        query: {
          stops: [
            {
              find,
              traits: [],
              nearby: nearby.map((k) => ({ find: [k], traits: [], withinM: 100 })),
            },
          ],
          where: { kind: "map" },
          notUnderstood: [],
        },
        around: [10, 48.4],
        radiusM: 3000,
      },
      { now, holidays: () => DE },
    ).stops[0];

  it("shows a bench beside a bench once, and no pool that is closed in winter", () => {
    expect(ask(["amenity=bench"])?.fits.map((p) => p.id)).toEqual(["n1", "n3"]);
    expect(ask(["leisure=swimming_pool"])?.fits.map((p) => p.id)).toEqual(["w6"]);
  });

  it("measures to a lake's shore, not to its middle", () => {
    const [cafe] = ask(["amenity=cafe"], ["water=lake"])?.fits ?? [];
    expect(cafe?.name).toBe("Seeblick");
    const place = cafe?.checks[0]?.detail?.place;
    expect(place).toMatchObject({ id: "w7", name: "Langsee" });
    expect(place?.distanceM).toBeLessThan(70);
  });

  it("knows that what is in a big park is at the park", () => {
    const park = (m1: number, m2: number): [number, number][] => [
      [10.05, north(m1)],
      [10.07, north(m1)],
      [10.07, north(m2)],
      [10.05, north(m2)],
      [10.05, north(m1)],
    ];
    const properties = { "@type": "way", "@id": 9, leisure: "park" };
    const whole = osmPlace({
      geometry: { type: "Polygon", coordinates: [park(0, 1400)] },
      properties,
    });
    const [m1, m2] = [north(500), north(900)];
    const inner = whole?.inner ?? [];
    expect(inner.length).toBeGreaterThan(30);
    expect(inner.some(([, y]) => y > m1 && y < m2)).toBe(true);
    // (not in a hole)
    const holed = osmPlace({
      geometry: { type: "Polygon", coordinates: [park(0, 1400), park(500, 900)] },
      properties,
    });
    expect(holed?.inner?.some(([, y]) => y > m1 && y < m2)).toBe(false);
    expect(lake).not.toHaveProperty("inner");
    // a small one is its middle, a camp site beside a road has an edge too
    const site = (m: number) =>
      osmPlace({
        geometry: { type: "Polygon", coordinates: [park(0, m)] },
        properties: { "@type": "way", "@id": 10, tourism: "camp_site" },
      });
    expect(site(280)?.edge?.length).toBeGreaterThan(5);
  });
});
