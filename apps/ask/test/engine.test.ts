import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AskAnswerRequest,
  AskPrice,
  AskQuery,
  AskReach,
  AskStop,
} from "@openwebmap/shared/ask";
import { RateLimiter } from "@openwebmap/shared/limits";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type Clock, corridor, Engine, Lookups, reachOf } from "../src/engine.ts";
import type { Dish, Fact } from "../src/facts.ts";
import { Reader } from "../src/model/reader.ts";
import { parseRules } from "../src/parse/rules.ts";
import { brandsOf, markNamesakes } from "../src/places.ts";
import { readAnswerRequest } from "../src/query.ts";
import { createApp } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { spansOf } from "../src/time.ts";

// (hundreds of questions take their time on a busy machine)
vi.setConfig({ testTimeout: 60_000 });

/** A Tuesday. */
const now = new Date(2027, 0, 12, 15, 0);
const clock: Clock = { now, holidays: () => ({ country: "de", state: "DE-BW" }) };
const seen = "2027-01-02";
const url = "https://linde.example/karte";

const dish = (name: string, price: number, more: Partial<Dish> = {}): Dish => ({
  name,
  text: "",
  price,
  course: "main",
  vegan: false,
  vegetarian: false,
  url,
  quote: `${name} ${price} €`,
  seen,
  ...more,
});
const trait = (
  id: "vegan" | "quiet" | "glutenFree" | "wifi" | "breakfast" | "lunchMenu",
  value = true,
  quote = `«${id}»`,
): Fact => ({
  type: "trait",
  trait: id,
  value,
  url,
  quote,
  seen,
});

const store = new Store(":memory:", true);
store.setMeta("area", "[9.9,48.3,10.1,48.5]");
let n = 0;
/** `m` metres north of the middle. */
function add(
  name: string,
  m: number,
  tags: Record<string, string>,
  facts: Fact[] = [],
  dishes: Dish[] = [],
) {
  const id = `n${++n}`;
  store.add({ id, lon: 10, lat: 48.4 + m / 111_000, tags: { name, ...tags } }, facts, dishes);
  return id;
}
add(
  "Linde",
  100,
  {
    amenity: "restaurant",
    opening_hours: "Tu-Su 11:00-22:00",
    "opening_hours:kitchen": "Tu-Su 11:00-21:00",
  },
  [trait("vegan"), trait("quiet"), trait("glutenFree")],
  [dish("Linsencurry", 13.5, { vegan: true, vegetarian: true }), dish("Rostbraten", 24)],
);
add("Krone", 200, { amenity: "restaurant", opening_hours: "Mo-Su 17:00+" }, [
  { type: "hours", value: "Mo-Sa 17:00-23:00", url, quote: "Mo–Sa 17–23 Uhr", seen },
]);
add("Alt", 300, { amenity: "restaurant" }, [
  { type: "hours", value: "Mo-Su 10:00-24:00", url, quote: "täglich", seen: "2026-05-01" },
]);
add("Stumm", 400, { amenity: "restaurant" });
add("مطعم دمشق", 1700, { amenity: "restaurant" });
const restaurants = 5;
add("Schloss Nah", 300, { historic: "manor" });
add("Schloss Fern", 900, { historic: "manor", tourism: "attraction", wikipedia: "de:Fern" });
add("Atelier", 420, { shop: "art", opening_hours: 'Mo-Fr 10:00-18:00 "nach Vereinbarung"' });
add("Parkplatz", 410, { amenity: "parking" });
add("Café Rad", 500, { amenity: "cafe", changing_table: "yes" });
add("Café Zu", 1450, { amenity: "cafe", opening_hours: "Mo-Fr 08:00-16:00" });
add("Imbiss", 600, { amenity: "fast_food", opening_hours: "Mo-Su 11:00-23:00" });
add("Spielplatz", 450, { leisure: "playground" });
add("Spielplatz weit", 1500, { leisure: "playground" });
afterAll(() => store.close());

const engine = new Engine(store);
function ask(
  stop: Partial<AskStop>,
  more: Partial<AskAnswerRequest> = {},
  notUnderstood: string[] = [],
) {
  const query: AskQuery = {
    stops: [{ find: ["amenity=restaurant"], traits: [], nearby: [], ...stop }],
    where: { kind: "map" },
    notUnderstood,
  };
  const { stops, ...rest } = engine.answer(
    { query, around: [10, 48.4], radiusM: 2000, ...more },
    clock,
  );
  const [first] = stops;
  if (!first) throw new Error("no answer");
  const names = (places: typeof first.fits) => places.map((p) => p.name);
  const checksOf = (name: string) =>
    [...first.fits, ...first.closest].find((p) => p.name === name)?.checks ?? [];
  return {
    ...rest,
    looked: first.looked,
    fits: names(first.fits),
    closest: names(first.closest),
    checksOf,
  };
}

/** What is said of one place. */
function check(
  tags: Record<string, string>,
  dishes: Dish[],
  stop: Partial<AskStop>,
  facts: Fact[] = [],
) {
  const own = new Store(":memory:", true);
  own.setMeta("area", "[9.9,48.3,10.1,48.5]");
  own.add({ id: "n1", lon: 10, lat: 48.4, tags: { name: "Eins", ...tags } }, facts, dishes);
  const query: AskQuery = {
    stops: [{ find: ["amenity=restaurant"], traits: [], nearby: [], ...stop }],
    where: { kind: "map" },
    notUnderstood: [],
  };
  const answer = new Engine(own).answer({ query, around: [10, 48.4], radiusM: 2000 }, clock);
  const [first] = answer.stops;
  own.close();
  return Object.fromEntries(
    [...(first?.fits ?? []), ...(first?.closest ?? [])].flatMap((p) =>
      p.checks.map((c) => [c.wish.type, c]),
    ),
  );
}

describe("what is asked for", () => {
  it("has breakfast on Saturday only where it is open before the evening", () => {
    const open = (hours: string, id: "breakfast" | "wifi", time: AskStop["time"]) =>
      check({ amenity: "restaurant", [id]: "yes", opening_hours: hours }, [], {
        traits: [{ id }],
        ...(time ? { time } : {}),
      }).open?.verdict;
    const club = "We-Sa 17:00-24:00; Su 09:00-14:00";
    expect(open(club, "breakfast", { day: "sa" })).toBe("unknown");
    expect(open(club, "breakfast", { day: "mo" })).toBe("no");
    expect(open(club, "breakfast", { day: "su" })).toBe("yes");
    expect(open(club, "breakfast", { day: "weekend" })).toBe("yes");
    expect(open(club, "wifi", { day: "sa" })).toBe("yes");
    expect(open("Mo-Su 10:00-18:00", "breakfast", { day: "sa" })).toBe("yes");
    expect(open("24/7", "breakfast", { day: "sa" })).toBe("yes");
    // (it is three in the afternoon, and a Tuesday)
    expect(open("Mo-Su 09:00-18:00", "breakfast", { day: "today" })).toBe("yes");
    expect(open("Mo-Su 17:00-22:00", "breakfast", { day: "today" })).toBe("unknown");
    expect(open("Mo-Su 09:00-14:00", "breakfast", { day: "today" })).toBe("no");
  });

  it("knows no hours for breakfast where the website and OSM contradict each other", () => {
    const open = (site: string) =>
      check(
        { amenity: "cafe", breakfast: "yes", opening_hours: "Mo-Su 10:00-17:00" },
        [],
        { find: ["amenity=cafe"], traits: [{ id: "breakfast" }], time: { day: "su" } },
        [{ type: "hours", value: site, url, quote: site, seen }],
      ).open?.verdict;
    expect(open("Mo-Su 10:00-18:00")).toBe("yes");
    expect(open("Su 15:00-19:00")).toBe("unknown");
    expect(open("Su off")).toBe("unknown");
  });

  it("takes no steak of vegetables for a steak", () => {
    const menu = [
      dish("Rumpsteak", 31.8),
      dish("Blumenkohl Steak", 17.4, { vegetarian: true }),
      dish("Sellerieschnitzel", 13),
    ];
    const price: AskPrice = { max: 18, of: "main" };
    const says = (stop: Partial<AskStop>, dishes = menu) => {
      const { dish: d, price: p } = check({ amenity: "restaurant" }, dishes, stop);
      return [d?.verdict, d?.detail?.dish, p?.verdict];
    };
    expect(says({ dish: ["steak"], price })).toEqual(["yes", "Rumpsteak", "no"]);
    expect(says({ dish: ["schnitzel"], price })).toEqual(["unknown", undefined, "unknown"]);
    expect(says({ dish: ["sellerieschnitzel"], price })[2]).toBe("yes");
    expect(says({ dish: ["steak"], price, traits: [{ id: "vegetarian" }] }).slice(1)).toEqual([
      "Blumenkohl Steak",
      "yes",
    ]);
  });
});

describe("answers come from stored facts only", () => {
  it("shows the fact behind every yes, with its source, words and day", () => {
    const { fits, closest, looked, checksOf } = ask({
      traits: [{ id: "quiet" }, { id: "vegan" }],
      price: { max: 15, of: "main" },
      time: { day: "su" },
    });
    expect(fits).toEqual(["Linde"]);
    expect(closest).not.toContain("Linde");
    expect(looked).toBe(restaurants);
    expect(checksOf("Linde")).toMatchObject([
      { verdict: "yes", evidence: { source: "website", url, quote: "«quiet»", date: seen } },
      { verdict: "yes", detail: { dish: "Linsencurry", price: 13.5 } },
      { verdict: "yes", detail: { dish: "Linsencurry", price: 13.5 } },
      { verdict: "yes", evidence: { source: "osm" }, detail: { hours: "11:00–22:00" } },
    ]);
  });

  it("never takes silence for a yes or a no", () => {
    const { fits, checksOf } = ask({ traits: [{ id: "wifi" }] });
    expect(fits).toEqual([]);
    expect(checksOf("Stumm")).toEqual([
      { wish: { type: "trait", id: "wifi" }, verdict: "unknown" },
    ]);
  });

  it("isn't sure when a mapper and the website disagree", () => {
    const { fits, checksOf } = ask({ time: { day: "su", at: "18:00" } });
    expect(fits).toEqual(["Linde"]);
    expect(checksOf("Krone")).toMatchObject([
      { verdict: "unknown", evidence: { source: "website", quote: "Mo–Sa 17–23 Uhr" } },
    ]);
  });

  it("forgets hours that nobody has read again for months", () => {
    expect(ask({ time: { day: "mo", at: "12:00" } }).checksOf("Alt")).toMatchObject([
      { verdict: "unknown" },
    ]);
  });

  it("leaves a health question to the place itself", () => {
    const { fits, checksOf } = ask({ traits: [{ id: "glutenFree" }] });
    expect(fits).toEqual([]);
    expect(checksOf("Linde")).toMatchObject([
      { verdict: "unknown", evidence: { quote: "«glutenFree»" } },
    ]);
  });

  it("tells an open door from an open kitchen", () => {
    const at = (time: string, kitchen: boolean) =>
      ask({ time: { day: "we", at: time, ...(kitchen ? { kitchen } : {}) } }).fits;
    expect(at("21:30", false)).toContain("Linde");
    expect(at("21:30", true)).not.toContain("Linde");
    expect(at("20:30", true)).toContain("Linde");
  });

  it("says where it only assumes something", () => {
    const snack = ask({
      find: ["amenity=fast_food"],
      time: { day: "we", at: "22:00", kitchen: true },
    });
    expect(snack.checksOf("Imbiss").at(-1)).toMatchObject({ verdict: "yes", likely: "kitchen" });
    const playground = ask({ find: ["leisure=playground"], time: { day: "we", at: "22:00" } });
    expect(playground.checksOf("Spielplatz")).toMatchObject([{ verdict: "yes", likely: "always" }]);
    const free = ask({ find: ["leisure=playground"], price: { max: 5, of: "entry" } });
    expect(free.checksOf("Spielplatz")).toMatchObject([{ verdict: "yes", likely: "free" }]);
    expect(free.checksOf("Spielplatz")[0]).not.toHaveProperty("detail");
    // … and it stays an assumption when the place is only close to the one asked for
    const near = ask({
      find: ["amenity=cafe"],
      nearby: [
        {
          find: ["amenity=fast_food"],
          traits: [],
          withinM: 200,
          time: { day: "we", at: "22:00", kitchen: true },
        },
      ],
    });
    expect(near.checksOf("Café Rad")).toMatchObject([{ verdict: "yes", likely: "kitchen" }]);
    // hours that a source states are no assumption
    expect(ask({ time: { day: "we", at: "20:30" } }).checksOf("Linde")[0]).not.toHaveProperty(
      "likely",
    );
  });

  it("takes somebody's car park, a short menu or a remark for no proof", () => {
    expect(ask({ traits: [{ id: "parking" }] }).checksOf("Stumm")[0]?.verdict).toBe("unknown");
    expect(ask({ dish: ["Maultaschen"] }).checksOf("Linde")[0]?.verdict).toBe("unknown");
    const visit = ask({ find: ["shop=art"], time: { day: "we", at: "11:00" } });
    expect(visit.checksOf("Atelier")[0]?.verdict).toBe("unknown");
  });

  it("knows a name in any letters", () => {
    expect(ask({ name: "حلب" }).looked).toBe(0);
    expect(ask({ name: "دمشق" }).fits).toEqual(["مطعم دمشق"]);
    expect(ask({ name: "?!" }).looked).toBe(0);
  });

  it("looks at each neighbour once, and gives up when there are too many", () => {
    let looked = 0;
    const count = new Proxy(store, {
      get: (s, key) => {
        if (key === "known") looked++;
        const value = Reflect.get(s, key, s);
        return typeof value === "function" ? value.bind(s) : value;
      },
    });
    const crowd = new Engine(count);
    const wish = {
      find: ["amenity=restaurant"],
      traits: [{ id: "vegan" as const }],
      withinM: 2000,
    };
    const stop: AskStop = { find: ["amenity=restaurant"], traits: [], nearby: [wish] };
    const query: AskQuery = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
    crowd.answer({ query, around: [10, 48.4] }, clock);
    expect(looked).toBe(restaurants);
    const place = store.byRef("n1");
    if (!place) throw new Error("no place");
    expect(crowd.checks(place, stop, clock, new Lookups(count, { measured: 1 }))[0]?.verdict).toBe(
      "unknown",
    );
  });

  it("finds no place that surely fits a wish nobody understood", () => {
    const { fits, closest } = ask({ traits: [{ id: "vegan" }] }, {}, ["kosher"]);
    expect(fits).toEqual([]);
    expect(closest[0]).toBe("Linde");
  });

  it("finds two things close to each other", () => {
    const { fits, checksOf } = ask({
      find: ["leisure=playground"],
      nearby: [{ find: ["amenity=cafe"], traits: [{ id: "changingTable" }], withinM: 300 }],
    });
    expect(fits).toEqual(["Spielplatz"]);
    expect(checksOf("Spielplatz")[0]?.detail?.place).toMatchObject({ name: "Café Rad" });
  });

  it("doesn't count a place close by that is closed then", () => {
    const beside = (time: AskStop["time"], optional = false) =>
      ask({
        find: ["leisure=playground"],
        ...(time ? { time } : {}),
        nearby: [
          { find: ["amenity=cafe"], traits: [], withinM: 100, ...(optional ? { optional } : {}) },
        ],
      }).fits;
    // the hours of Café Rad aren't known: that is no reason to leave it out
    expect(beside({ day: "we", at: "11:00" })).toEqual(["Spielplatz", "Spielplatz weit"]);
    expect(beside({ day: "su", at: "11:00" })).toEqual(["Spielplatz"]);
    expect(beside({ day: "su", at: "11:00" }, true)).toEqual(["Spielplatz", "Spielplatz weit"]);
  });

  it("looks along a way, and says how far off it a place is", () => {
    const line: [number, number][] = [
      [9.95, 48.4],
      [10.05, 48.4],
    ];
    const { fits } = ask({}, { route: { polyline: encodePolyline(line, 6), withinM: 250 } });
    expect(fits).toEqual(["Linde", "Krone"]);
  });

  it("measures a way with thousands of bends only in the area, and only so many", () => {
    const zigzag = Array.from({ length: 20_000 }, (_, i): [number, number] => [
      9.95 + (i % 2) / 10,
      48.4,
    ]);
    const far = zigzag.map(([x, y]): [number, number] => [x + 5, y]);
    const where = corridor([...far, ...zigzag], 300, [9.9, 48.3, 10.1, 48.5]);
    expect(where.bends).toBe(1500);
    expect(where.distance(10, 48.402)).toBeCloseTo(222, 0);
  });

  it("reads a long way and far stops in pieces that leave nothing out", () => {
    const covered = ({ boxes, distance }: ReturnType<typeof corridor>) => {
      const size = boxes.reduce((sum, [w, s, e, n]) => sum + (e - w) * (n - s), 0);
      let near = 0;
      for (let x = 9; x <= 11; x += 0.0137)
        for (let y = 48; y <= 53; y += 0.0171) {
          if (distance(x, y) === undefined) continue;
          near++;
          expect(boxes.some(([w, s, e, n]) => x >= w && x <= e && y >= s && y <= n)).toBe(true);
        }
      expect(near).toBeGreaterThan(20);
      return size / (2 * 5);
    };
    // Munich to Hamburg, as the crow flies
    const line = Array.from({ length: 5000 }, (_, i): [number, number] => [
      11 - i / 2500 + Math.sin(i / 50) / 100,
      48 + i / 1000,
    ]);
    expect(covered(corridor(line, 2000, [5, 45, 15, 55]))).toBeLessThan(0.1);
    const stops = line.filter((_, i) => i % 100 === 0).map(([x, y]) => [x, y, 1500] as const);
    expect(covered(reachOf({ stops: stops.map((s) => [...s]) }, [11, 48]))).toBeLessThan(0.02);
  });

  it("counts a wish that isn't a must only for the order", () => {
    const price = { max: 15, of: "main" as const };
    expect(ask({ price }).fits).toEqual([]);
    expect(ask({ price: { ...price, optional: true } }).fits).toHaveLength(restaurants);
    expect(ask({ time: { day: "mo", at: "12:00", optional: true } }).fits).toContain("Linde");
  });

  it("proves a dish, a cuisine and a price by nothing that only looks like it", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const at = (id: string, tags: Record<string, string>, dishes: Dish[] = []) =>
      db.add({ id, lon: 10, lat: 48.4, tags: { amenity: "restaurant", ...tags } }, [], dishes);
    at("n1", { name: "Bürgerstüble" });
    at("n2", { name: "Freiburger Hof" });
    at("n3", { name: "Burgerei" });
    at("n4", { name: "Tacos", cuisine: "french_tacos" });
    at("n5", { name: "Bistro", cuisine: "french" });
    at("n6", { name: "Sacramento" });
    const plates = [dish("Schnitzel", 9), dish("Nudeln", 8), dish("Gulasch", 7)];
    at("n7", { name: "Dear" }, [...plates, dish("Frühstück groß", 18, { course: "breakfast" })]);
    const eggs = [6, 7, 8].map((p) => dish(`Frühstück ${p}`, p, { course: "breakfast" }));
    at("n8", { name: "Early" }, eggs);
    at("n9", { name: "Imbiss" }, [dish("Cheeseburger", 9)]);
    at("n10", { name: "Weinstube" }, [
      ...[dish("Meersburger Müller-Thurgau", 7), dish("Pizzabrot mit Käse", 9)],
      dish("Steak mit Mango-Curry-Dip", 20),
      dish("Currywurst", 8),
      // (the spice)
      ...[dish("Nuggets Sweet & Curry", 8), dish("Curry-Tomaten", 5)],
      dish("Tofu mit Ananas, Mandeln und Curry", 12),
      ...[dish("Pizza-Brot", 6), dish("Steakhouse Pommes", 6)],
    ]);
    const cups = (list: Array<[string, number]>) =>
      list.map(([name, p]) => dish(name, p, { course: "coffee" }));
    at(
      "n11",
      { name: "Dear cup" },
      cups([
        ["Tasse Kaffee", 3],
        ["Cappuccino", 5],
      ]),
    );
    at("n12", { name: "Cheap cup" }, cups([["Cappuccino", 3.5]]));
    at("n13", { name: "Plain cup" }, cups([["Kaffee", 3]]));
    const fits = (stop: Partial<AskStop>) => {
      const all = { find: ["amenity=restaurant"], traits: [], nearby: [], ...stop };
      const query = { stops: [all], where: { kind: "map" as const }, notUnderstood: [] };
      const [one] = new Engine(db).answer({ query, around: [10, 48.4] }, clock).stops;
      return one?.fits.map((p) => p.id);
    };
    expect(fits({ dish: ["Burger"] })).toEqual(["n3", "n9"]);
    expect(fits({ dish: ["Pizza"] })).toEqual([]);
    // (with rice or bread it is one)
    at("n14", { name: "Roti" }, [dish("Roti mit Curry", 9)]);
    at("n15", { name: "Rice" }, [dish("Chicken with rice and curry", 9)]);
    expect(fits({ dish: ["Curry"] })).toEqual(["n14", "n15"]);
    expect(fits({ dish: ["Currywurst"] })).toEqual(["n10"]);
    expect(fits({ cuisine: ["burger"] })).toEqual(["n3"]);
    expect(fits({ cuisine: ["french"] })).toEqual(["n5"]);
    expect(fits({ cuisine: ["japanese"] })).toEqual([]);
    const price: AskPrice = { max: 10, of: "main" };
    expect(fits({ price })).toEqual(["n7", "n10"]);
    // a plain coffee's price says nothing about the cappuccino
    const cup: AskPrice = { max: 4, of: "coffee" };
    expect(fits({ price: { max: 10, of: "main" }, dish: ["Steak"] })).toEqual([]);
    expect(fits({ price: cup, dish: ["Cappuccino"] })).toEqual(["n12"]);
    expect(fits({ price: cup })).toEqual(["n11", "n12", "n13"]);
    // (whether there is breakfast is on the menu, too)
    const breakfast = fits({ price, traits: [{ id: "breakfast" }] });
    expect(breakfast).not.toContain("n7");
    db.close();
  });

  it("proves a price by a line that names the dish, and reads no more menus than it can", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const menus: Array<[string, Dish[]]> = [
      // (the line behind it is the next dish)
      ["n1", [dish("Kleiner Salat", 7, { text: "Kleiner Salat Suppe des Tages" })]],
      ["n2", [dish("Tagessuppe", 6), dish("Burger mit Salat, Tomate", 8)]],
      ["n3", [dish("Käsespätzle als Beilage", 4), dish("Käsespätzle", 14)]],
    ];
    const add = (id: string, dishes: Dish[], lon = 10) =>
      db.add({ id, lon, lat: 48.4, tags: { amenity: "restaurant", name: id } }, [], dishes);
    for (const [id, dishes] of menus) add(id, dishes);
    const stop = { find: ["amenity=restaurant"], traits: [], nearby: [] };
    const answer = (dish: string[], max: number) => {
      const stops = [{ ...stop, dish, price: { max, of: "main" as const } }];
      const query = { stops, where: { kind: "map" as const }, notUnderstood: [] };
      return new Engine(db).answer({ query, around: [10, 48.4] }, clock).stops[0];
    };
    const fits = (word: string, max: number) => answer([word], max)?.fits.map((p) => p.id);
    expect(fits("Suppe", 9)).toEqual(["n2"]);
    expect(fits("Salat", 9)).toEqual(["n1"]);
    expect(fits("Käsespätzle", 10)).toEqual([]);
    expect(fits("Käsespätzle", 15)).toEqual(["n3"]);
    // 160 menus of 1,000 lines against eight dishes are too much for one request
    const long = Array.from({ length: 1000 }, (_, i) => dish(`Gericht ${i}`, 9));
    for (let i = 0; i < 160; i++) add(`w${i}`, long, 10.01);
    const all = Array.from({ length: 8 }, (_, i) => `Speise ${i}`);
    expect(answer(all, 9)?.looked).toBeLessThan(160);
    expect(answer(["Speise"], 9)?.looked).toBe(163);
    db.close();
    // (160,000 lines take their time on a busy machine)
  }, 60_000);

  it("proves a dish by no other whose name ends the same, nor by what comes with it", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    for (const [id, name, price] of [
      ["n1", "Kleiner Salat", 7],
      ["n2", "Gebackenes Seelachsfilet", 17],
      ["n3", "Lachsfilet", 19],
      ["n4", "Gemüse-Patty / Salat / Tomaten", 6],
      ["n5", "Pizza Mumbai mit Putenstreifen und Curry", 11],
      ["n6", "Gemüse-Curry", 12],
      ["n7", "Maultaschen mit Kartoffelsalat", 14],
      ["n8", "Kartoffelsalat", 5],
      ["n9", "25 - Saigon's Red Curry", 14],
      ["n10", "Extra Soße — Thai-Curry, Erdnuss", 3],
      ["n11", "Extra scharfes Curry", 13],
      ["n12", "Extra Cheese Burger", 13],
    ] as const) {
      const tags = { amenity: "restaurant", name: id };
      db.add({ id, lon: 10, lat: 48.4, tags }, [], [dish(name, price)]);
    }
    const fits = (dish: string, max: number) => {
      const price = { max, of: "main" as const };
      const stop = { find: ["amenity=restaurant"], traits: [], nearby: [], dish: [dish], price };
      const query = { stops: [stop], where: { kind: "map" as const }, notUnderstood: [] };
      const { stops } = new Engine(db).answer({ query, around: [10, 48.4] }, clock);
      return stops[0]?.fits.map((p) => p.id);
    };
    expect(fits("Lachs", 25)).toEqual(["n3"]);
    expect(fits("Seelachs", 25)).toEqual(["n2"]);
    // (a potato salad is a salad)
    expect(fits("Salat", 9)).toEqual(["n1", "n8"]);
    expect(fits("Kartoffelsalat", 15)).toEqual(["n8"]);
    expect(fits("Curry", 15)).toEqual(["n6", "n9", "n11"]);
    expect(fits("Burger", 15)).toEqual(["n12"]);
    db.close();
  });

  it("proves a cake's price by a cake, and a latte's by no tea", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const add = (id: string, dishes: Dish[]) =>
      db.add(
        { id, lon: 10, lat: 48.4, tags: { amenity: "cafe", cuisine: "cake", name: id } },
        [],
        dishes,
      );
    const cakes = (...prices: number[]) => prices.map((p, i) => dish(`Kuchen ${i}`, p));
    const savoury = ["Flammkuchen Elsässer Art", "Pfannkuchen", "Pancakes", "Tortellini"];
    add("n1", [...savoury.map((name) => dish(name, 6)), ...cakes(8, 8.5, 9)]);
    add("n2", [...cakes(4, 4.2), dish("Schwarzwälder Kirschtorte", 4.5)]);
    const cups = (list: Array<[string, number]>) =>
      list.map(([name, price]) => dish(name, price, { course: "coffee" }));
    add(
      "n3",
      cups([
        ["Matcha Latte", 3],
        ["Latte Macchiato", 4.6],
      ]),
    );
    add("n4", cups([["Caffè Latte", 3.5]]));
    const fits = (question: string) => {
      const isDish = (w: string) => w === "latte";
      const { query, left } = parseRules(question, undefined, { isDish });
      expect(left, question).toEqual([]);
      const { stops } = new Engine(db).answer(
        { query: query as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits.map((p) => p.id);
    };
    expect(fits("Café mit Kuchen unter 7 €")).toEqual(["n2"]);
    expect(fits("Kuchen unter 10 €")).toEqual(["n1", "n2"]);
    expect(fits("latte under €4")).toEqual(["n4"]);
    db.close();
  });

  it("proves a vegan breakfast by a breakfast that is vegan, and no burger beside it", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const says = (id: "vegan" | "breakfast" | "lunchMenu", quote: string) => trait(id, true, quote);
    const breakfast = says("breakfast", "Frühstück ab 9 Uhr");
    const add = (id: string, facts: Fact[], dishes: Dish[], tags = {}) =>
      db.add(
        { id, lon: 10, lat: 48.4, tags: { amenity: "cafe", name: id, ...tags } },
        facts,
        dishes,
      );
    const vegan = { vegan: true, vegetarian: true };
    add("n1", [breakfast, says("vegan", "Vegane Burger")], [dish("Burger", 9, vegan)]);
    add("n2", [breakfast], [dish("Porridge", 7, { ...vegan, course: "breakfast" })]);
    add("n3", [says("breakfast", "Unser Frühstück ist auch vegan"), says("vegan", "vegan")], []);
    add("n4", [breakfast], [], { "diet:vegan": "only" });
    const fits = (question: string) => {
      const { query, left } = parseRules(question);
      expect(left, question).toEqual([]);
      const { stops } = new Engine(db).answer(
        { query: query as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits.map((p) => p.id).sort();
    };
    expect(fits("veganes Frühstück")).toEqual(["n2", "n3", "n4"]);
    expect(fits("vegan breakfast")).toEqual(["n2", "n3", "n4"]);
    // (two wishes)
    expect(fits("Café mit Frühstück und veganen Gerichten")).toEqual(["n1", "n3", "n4"]);
    // (where the sources disagree, and what is only a side)
    add("n5", [breakfast], [dish("Porridge", 7, { ...vegan, course: "breakfast" })], {
      "diet:vegan": "no",
    });
    add("n6", [breakfast], [dish("Portion Aufstrich", 3, { ...vegan, course: "breakfast" })]);
    expect(fits("veganes Frühstück")).toEqual(["n2", "n3", "n4"]);
    // (a spread or a drink is no breakfast, a plate that comes with one is)
    for (const [i, [name, is]] of [
      ["Vegane Butter", false],
      ["Marmelade vegan", false],
      ["Hafermilch vegan", false],
      ["Latte vegan", false],
      ["Oat Milk vegan", false],
      ["Large Oat Latte vegan", false],
      ["Pfefferminztee vegan", false],
      ["Latte Macchiato vegan", false],
      ["Ingwer Shot vegan", false],
      ["Frühstücks-Smoothie vegan", false],
      ["Joghurtdrink Mango vegan", false],
      ["Brötchen vegan", false],
      ["Tofu Scramble, Avocado, Orangensaft vegan", true],
      ["Brot mit Avocado vegan", true],
      ["Veganes Brötchen mit Aufstrich", true],
      ["Bread with hummus, vegan", true],
      ["Hafermilch, Kaffee vegan", false],
      ["Hafer- oder Sojamilch, Kaffee vegan", false],
      ["Butter & Kaffee vegan", false],
      [" mit Tofu vegan", true],
      ["Smoothie Mango, Banane, Spinat vegan", false],
      ["Heiße Schokolade vegan", false],
      ["Orangensaft frisch gepresst vegan", false],
      ["Frühstückstee vegan", false],
      ["Chia Pudding Kokosmilch vegan", true],
      ["Granola Joghurt Honig vegan", true],
      ["Vegan Oat Cappuccino", false],
      ["Vegane Frühstücksplatte", true],
      ["Große Käseplatte vegan", true],
      ["Toast Marmelade vegan", true],
      ["Frühstücksteller vegan mit Aufstrichen", true],
      ["Avocadobrot mit veganem Dip", true],
    ].entries() as IterableIterator<[number, [string, boolean]]>) {
      add(`s${i}`, [breakfast], [dish(name, 7, { ...vegan, course: "breakfast" })]);
      expect(fits("veganes Frühstück")?.includes(`s${i}`), name).toBe(is);
    }
    // (the tag says yes, the website no)
    const no = trait("vegan", false, "keine veganen Gerichte");
    add("sx", [breakfast, no], [dish("Porridge", 7, { ...vegan, course: "breakfast" })], {
      "diet:vegan": "yes",
    });
    expect(fits("veganes Frühstück")).not.toContain("sx");
    // (of gluten-free food a website's word is no proof)
    add("n7", [breakfast], [dish("Porridge glutenfrei", 7, { course: "breakfast" })]);
    expect(fits("glutenfreies Frühstück")).toEqual([]);
    // one sentence says both, of the same meal
    for (const [i, [said, is]] of [
      ["Unser Mittagstisch bietet frisch zubereitete, vegane und vegetarische Gerichte", true],
      ["Zum Mittagstisch gibt es bei uns auch vegane Optionen", true],
      ["Vegane Gerichte zum Mittagstisch", true],
      ["Neben Mittagstisch gibt es auch vegane Burger", false],
      ["Mittagstisch, Kaffee, vegane Burger", false],
      ["Mittagstisch mit Käse, vegane Burger", false],
      ["Mittagstisch und vegane Gerichte", false],
      ["Unser Mittagstisch ist nicht vegan", false],
      ["Unser Frühstück bietet vegane Gerichte", false],
      ["Mittagstisch mit frischen, regionalen veganen Speisen", true],
      ["Unser Mittagstisch mit veganer Butter", false],
      ["Vegane Butter zum Mittagstisch", false],
      ["Mittagstisch gibt es immer, vegane Küche erst abends", false],
      ["Unser Mittagstisch ist selten vegan", false],
      ["Nach dem Mittagstisch gibt es vegane Burger", false],
    ].entries() as IterableIterator<[number, [string, boolean]]>) {
      const id = `n${10 + i}`;
      add(id, [says("lunchMenu", "Mittagstisch"), says("vegan", said)], []);
      expect(fits("veganer Mittagstisch")?.includes(id), said).toBe(is);
    }
    db.close();
  });

  it("proves a vegan döner by one line, and matcha by a matcha latte", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const add = (id: string, dishes: Dish[], tags = {}) =>
      db.add(
        { id, lon: 10, lat: 48.4, tags: { amenity: "restaurant", name: id, ...tags } },
        [],
        dishes,
      );
    const vegan = (name: string) => dish(name, 9, { vegan: true });
    add("n1", [dish("Döner", 7), vegan("Bowl"), dish("Matcha Latte", 4, { course: "coffee" })]);
    add("n2", [dish("Döner", 7), vegan("Döner mit Seitan"), dish("Apfelkuchen", 4)]);
    add("n3", [dish("Döner", 7), dish("Käsekuchen", 4)], { "diet:vegan": "only" });
    add("n4", [dish("Apfelkuchen", 4), vegan("Schokokuchen")], { "diet:vegan": "yes" });
    const found = (traits: string[], food?: string) => {
      const stop = {
        ...{ find: ["amenity=restaurant"], nearby: [], ...(food ? { dish: [food] } : {}) },
        traits: traits.map((id) => ({ id })),
      };
      const query = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits ?? [];
    };
    const fits = (traits: string[], food?: string) =>
      found(traits, food)
        .map((p) => p.id)
        .sort();
    expect(fits(["vegan"], "döner")).toEqual(["n2", "n3"]);
    // (and the döner with meat is no proof)
    const [first] = found(["vegan"], "döner").filter((p) => p.id === "n2");
    const seitan = "Döner mit Seitan";
    expect(first?.checks.map((c) => c.detail?.dish)).toEqual([seitan, seitan]);
    expect(fits(["vegan"])).toEqual(["n1", "n2", "n3", "n4"]);
    expect(fits([], "matcha")).toEqual(["n1"]);
    // (nor is a latte in these)
    add("n5", [dish("Fischplatte", 20), dish("Salatteller", 8), dish("Rucolablätter", 5)]);
    expect(fits([], "latte")).toEqual([]);
    for (const food of ["fisch", "salat", "fischplatte"]) expect(fits([], food)).toEqual(["n5"]);
    // called that, and not only served with it or named in the small print
    add("n6", [
      dish("Müsli", 8, { vegan: true, text: "Müsli mit Obstsalat, auch vegan" }),
      dish("Bowl mit Salat", 9, { vegan: true }),
      dish("Salat", 7),
    ]);
    add("n7", [dish("Salat", 7), dish("Linsensalat", 8, { vegan: true })]);
    expect(fits(["vegan"], "salat")).toEqual(["n7"]);
    db.close();
  });

  it("proves no price by another day's, and nothing Bavarian by 'german'", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const tags = { amenity: "restaurant", name: "Hof", cuisine: "french;german" };
    db.add(
      { id: "hof", lon: 10, lat: 48.4, tags },
      [],
      [
        dish("DONNERSTAG . Schnitzel", 12.9),
        dish("Mittagsschnitzel", 8.5),
        dish("Schnitzel", 18.9),
      ],
    );
    const answer = (question: string) => {
      const { query, left } = parseRules(
        question,
        undefined,
        new Store(":memory:", true).lexicon(),
      );
      expect(left, question).toEqual([]);
      const { stops } = new Engine(db).answer(
        { query: query as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits.map((p) => p.id);
    };
    expect(answer("Restaurant unter 20 €")).toBeDefined();
    const priced = (max: number) => {
      const price = { max, of: "main", currency: "EUR" };
      const stop = {
        find: ["amenity=restaurant"],
        traits: [],
        nearby: [],
        dish: ["schnitzel"],
        price,
      };
      const query = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits.map((p) => p.id);
    };
    expect(priced(13)).toEqual([]);
    expect(priced(19)).toEqual(["hof"]);
    expect(answer("bayerisches Restaurant")).toEqual([]);
    expect(answer("Restaurant deutsche Küche")).toEqual(["hof"]);
    db.close();
  });

  it("says neither yes nor no by a price for lunch or for one day", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const dear = [dish("Rostbraten", 24), dish("Schnitzel", 18), dish("Gulasch", 17)];
    for (const [id, dishes] of [
      ["dear", dear],
      ["lunch", [...dear, ...[1, 2, 3].map((i) => dish(`Mittagsmenü ${i}`, 9.5))]],
      ["monday", [...dear, dish("Schnitzel mit Salat", 8.5, { course: "special" })]],
      ["side", [...dear, dish("Kässpätzle", 3, { course: "side" })]],
      [
        "noon",
        [...dear, ...["Korma", "Masala", "Curry"].map((w) => dish(w, 9, { course: "lunch" }))],
      ],
      // (what lunch costs says no starter, and no garlic bread)
      ["snacks", [...dear, dish("Bruschetta", 6.5, { course: "lunch" })]],
      // (and what the evening's menu costs is no price for noon)
      [
        "dinner",
        ["Rostbraten", "Rouladen", "Gulasch"].map((w) => dish(w, 9.8, { course: "dinner" })),
      ],
      // (nor is it a no, when there are pizzas in another part of the menu)
      ["pizzas", [...dear, dish("Pizza Salami", 9.5, { course: "other" })]],
    ] as Array<[string, Dish[]]>)
      db.add(
        {
          ...{ id, lon: 10, lat: 48.4 },
          tags: { amenity: "restaurant", name: id, opening_hours: "10:00-23:00" },
        },
        [],
        dishes,
      );
    const says = (more: object, when = clock) => {
      const price = { max: 10, of: "main", currency: "EUR" };
      const stop = { find: ["amenity=restaurant"], traits: [], nearby: [], price, ...more };
      const query = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        when,
      );
      const unknown = stops[0]?.closest.filter((p) =>
        p.checks.some((c) => c.wish.type === "price" && c.verdict === "unknown"),
      );
      return [stops[0]?.fits, unknown].map((list) => list?.map((p) => p.id).sort());
    };
    expect(says({ traits: [{ id: "lunchMenu", optional: true }] })[0]).toEqual(["lunch", "noon"]);
    expect(says({ time: { day: "we", at: "12:30" } })[0]).toEqual(["lunch", "noon"]);
    expect(says({ time: { day: "we", at: "19:00" }, dish: ["curry"] })[0]).toEqual([]);
    expect(says({ time: { day: "we", at: "19:00" } })[0]).toEqual(["dinner"]);
    expect(says({})).toEqual([["dinner"], ["lunch", "monday", "noon", "pizzas", "snacks"]]);
    expect(says({ dish: ["schnitzel"] })).toEqual([[], ["dinner", "monday"]]);
    expect(says({ dish: ["kässpätzle"] })[0]).toEqual([]);
    const rouladen = { dish: ["rouladen"], price: undefined };
    expect(says({ ...rouladen, time: { day: "sa", at: "19:00" } })[0]).toEqual(["dinner"]);
    expect(says({ ...rouladen, time: { day: "sa", at: "12:30" } })[0]).toEqual([]);
    // (what is for lunch on workdays, nobody gets on a Saturday or a holiday, nor the dish itself)
    for (const day of ["sa", "su"])
      expect(says({ time: { day, at: "12:30" } })[0], day).toEqual([]);
    const epiphany = { ...clock, now: new Date(2027, 0, 6, 10) };
    const lunch = { traits: [{ id: "lunchMenu", optional: true }] };
    expect(says({ ...lunch, time: { day: "today" } }, epiphany)[0]).toEqual([]);
    expect(says({ ...lunch, time: { day: "tomorrow" } }, epiphany)[0]).toEqual(["lunch", "noon"]);
    const masala = { dish: ["masala"], price: undefined };
    expect(says(masala)[0]).toEqual(["noon"]);
    expect(says({ ...masala, time: { day: "we", at: "12:30" } })[0]).toEqual(["noon"]);
    expect(says({ ...masala, time: { day: "we", at: "19:00" } })[0]).toEqual([]);
    expect(says({ ...masala, time: { day: "sa" } })[0]).toEqual([]);
    // (the dish of one day proves nothing about another, and we don't know whose day it is)
    const salad = { dish: ["schnitzel mit salat"], price: undefined };
    expect(says(salad)[0]).toEqual(["monday"]);
    expect(says({ ...salad, time: { day: "we", at: "12:30" } })[0]).toEqual([]);
    db.close();
  });

  it("wants one dish of that time to be vegan, and the gluten-free one to say so", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const veggie = { vegan: true, vegetarian: true };
    for (const [id, tags, dishes] of [
      [
        "monday",
        { "diet:vegan": "yes" },
        [
          dish("Classic Burger", 12),
          dish("Veganer Burger", 11.9, { ...veggie, course: "special" }),
        ],
      ],
      [
        "noon",
        { "diet:vegan": "yes" },
        [dish("Classic Burger", 12), dish("Veganer Burger", 9.9, { ...veggie, course: "lunch" })],
      ],
      ["always", {}, [dish("Classic Burger", 12), dish("Veganer Burger", 13, veggie)]],
      ["pizzeria", { cuisine: "pizza", "diet:gluten_free": "yes" }, []],
      ["free", { "diet:gluten_free": "yes" }, [dish("Pizza glutenfrei", 13)]],
      ["base", { "diet:gluten_free": "yes" }, [dish("Pizza mit glutenfreiem Boden", 13)]],
      ["no", { "diet:gluten_free": "yes" }, [dish("Pizza Diavolo (nicht glutenfrei)", 12)]],
      ["both", { "diet:gluten_free": "yes" }, [dish("Pizza Verdura (vegan und glutenfrei)", 12)]],
      ["rice", { "diet:gluten_free": "yes" }, [dish("Pizza mit Reis glutenfrei", 12)]],
      ["sauce", { "diet:gluten_free": "yes" }, [dish("Pizza mit Rahmsoße glutenfrei", 12)]],
      ["cannot", { "diet:gluten_free": "yes" }, [dish("Pizza cannot be made gluten-free", 12)]],
      ["never", { "diet:gluten_free": "yes" }, [dish("Pizza glutenfrei? Leider nein", 12)]],
      ["can", { "diet:gluten_free": "yes" }, [dish("Pizza vegan & glutenfrei möglich", 12)]],
      [
        "cant",
        { "diet:gluten_free": "yes" },
        [dish("Pizza glutenfrei auf Anfrage nicht möglich", 12)],
      ],
      ["ale", { "diet:gluten_free": "yes" }, [dish("Pizza mit Bier glutenfrei", 12)]],
      ["dough", { "diet:gluten_free": "yes" }, [dish("Pizza avec pâte sans gluten", 12)]],
      ["milk", { "diet:gluten_free": "yes" }, [dish("Pizza ohne Milch, glutenfrei", 12)]],
      ["plus", { "diet:gluten_free": "yes" }, [dish("Pizza & glutenfreies Dessert", 12)]],
      ["beer", { "diet:gluten_free": "yes" }, [dish("Pizza Tonno mit glutenfreiem Bier", 12)]],
    ] as Array<[string, Record<string, string>, Dish[]]>)
      db.add(
        {
          ...{ id, lon: 10, lat: 48.4 },
          tags: { amenity: "restaurant", name: id, opening_hours: "10:00-23:00", ...tags },
        },
        [],
        dishes,
      );
    const fits = (dish: string, id: string, time?: object) => {
      const stop = { find: ["amenity=restaurant"], traits: [{ id }], nearby: [], dish: [dish] };
      const query = { stops: [{ ...stop, time }], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits.map((p) => p.id).sort();
    };
    expect(fits("burger", "vegan")).toEqual(["always", "monday", "noon"]);
    expect(fits("burger", "vegan", { day: "su", at: "19:00" })).toEqual(["always"]);
    expect(fits("pizza", "glutenFree")).toEqual([
      "base",
      "both",
      "can",
      "dough",
      "free",
      "milk",
      "rice",
      "sauce",
    ]);
    db.close();
  });

  it("doesn't take a dish on a page that changes every day for that of a day", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    for (const [id, page] of [
      ["weekly", "https://weekly.example/mittagstisch/"],
      ["always", "https://mittagstisch.example/speisekarte/"],
      ["card", "https://card.example/wp-content/uploads/2026/10/lunchkarte.pdf"],
      ["week", "https://week.example/Mittagskarte_KW51.pdf"],
      ["dated", "https://dated.example/lunchkarte-12.01.-16.01.pdf"],
    ] as Array<[string, string]>)
      db.add(
        {
          ...{ id, lon: 10, lat: 48.4 },
          tags: { amenity: "restaurant", name: id, opening_hours: "10:00-23:00" },
        },
        [{ type: "mention", value: "maultaschen", quote: "Maultaschen", url: page, seen }],
      );
    const fits = (time?: object) => {
      const stop = { find: ["amenity=restaurant"], traits: [], nearby: [], dish: ["maultaschen"] };
      const query = { stops: [{ ...stop, time }], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      return stops[0]?.fits.map((p) => p.id).sort();
    };
    expect(fits()).toEqual(["always", "card", "dated", "week", "weekly"]);
    expect(fits({ day: "we", at: "12:30" })).toEqual(["always"]);
    expect(fits({ day: "we", at: "19:00" })).toEqual(["always"]);
    db.close();
  });

  it("takes no word for a dish that only stands in another one's name", () => {
    const proves = (name: string, wanted: string) => {
      const db = new Store(":memory:", true);
      db.setMeta("area", "[9.9,48.3,10.1,48.5]");
      const tags = { amenity: "restaurant", name: "Gasthof" };
      db.add({ id: "x", lon: 10, lat: 48.4, tags }, [], [dish(name, 9)]);
      const stop = { find: ["amenity=restaurant"], traits: [], nearby: [], dish: [wanted] };
      const query = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      db.close();
      return stops[0]?.fits.length === 1;
    };
    for (const [name, wanted] of [
      ...[
        ["Caramen", "ramen"],
        ["Hara Bhara Kebab", "döner"],
        ["Flädlesuppe | Kräuterpfannkuchen", "pfannkuchen"],
      ],
      ...[
        ["Broth with crêpe strips", "crêpe"],
        ["Curry Style Pommes", "curry"],
        ["Taco Style Pizza", "taco"],
      ],
    ] as Array<[string, string]>)
      expect(proves(name, wanted), name).toBe(false);
    for (const [name, wanted] of [
      ...[
        ["Misoramen", "ramen"],
        ["Käsespätzle", "spätzle"],
        ["Vegane Poké Style Bowl", "poke"],
      ],
      ...[
        ["Pfannkuchen mit Apfelmus", "pfannkuchen"],
        ["Crêpes et soupe du jour", "crêpes"],
        ["Pancakes and soup of the day", "pancakes"],
        ["Döner Kebab", "döner"],
      ],
    ] as Array<[string, string]>)
      expect(proves(name, wanted), name).toBe(true);
  });

  it("doesn't say on which day there is live music", () => {
    for (const quote of ["Live-Musik, Quiz und Karaoke", "Live music every night"]) {
      const db = new Store(":memory:", true);
      db.setMeta("area", "[9.9,48.3,10.1,48.5]");
      const fact = { type: "trait", trait: "liveMusic", value: true, quote } as const;
      db.add({ id: "bar", lon: 10, lat: 48.4, tags: { amenity: "bar", name: "Bar" } }, [
        { ...fact, url: "https://bar.example/", seen: "2026-12-20" },
      ]);
      db.add({ id: "inn", lon: 10, lat: 48.4, tags: { amenity: "restaurant", name: "Inn" } }, []);
      const says = (stop: object, wish: string, time?: object) => {
        const all = { traits: [], nearby: [], ...(time ? { time } : {}), ...stop };
        const query = { stops: [all], where: { kind: "map" }, notUnderstood: [] };
        const { stops } = new Engine(db).answer(
          { query: query as unknown as AskQuery, around: [10, 48.4] },
          clock,
        );
        const shown = [...(stops[0]?.fits ?? []), ...(stops[0]?.closest ?? [])];
        return shown.some((p) => p.checks.some((c) => c.wish.type === wish && c.verdict === "yes"));
      };
      const traits = [{ id: "liveMusic" }];
      const bar = { find: ["amenity=bar"], traits };
      const near = { find: ["amenity=restaurant"], nearby: [{ ...bar, withinM: 300 }] };
      for (const [stop, wish] of [
        [bar, "trait"],
        [near, "nearby"],
      ] as Array<[object, string]>) {
        expect(says(stop, wish), quote).toBe(true);
        for (const time of [{ day: "fr" }, { day: "today", at: "20:00" }])
          expect(says(stop, wish, time), quote).toBe(false);
      }
      db.close();
    }
  });

  it("takes nobody's name and no quarter for a dish", () => {
    const proves = (tags: Record<string, string>, wanted: string) => {
      const db = new Store(":memory:", true);
      db.setMeta("area", "[9.9,48.3,10.1,48.5]");
      db.add({ id: "x", lon: 10, lat: 48.4, tags: { amenity: "restaurant", ...tags } }, [], []);
      const stop = { find: ["amenity=restaurant"], traits: [], nearby: [], dish: [wanted] };
      const query = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      db.close();
      return stops[0]?.fits.length === 1;
    };
    const no = {
      "Gasthaus Fischer": "fisch",
      "Gasthof Wurster": "wurst",
      "Zur Forelle": "forelle",
    };
    for (const [name, wanted] of Object.entries({
      ...no,
      "Gasthaus Linsenmayer": "linsen",
      "Restaurant am Fischmarkt": "fisch",
      "Zum alten Fisch": "fisch",
      "Gasthof Walfisch": "fisch",
      "Restaurant Forelle": "forelle",
      "Landgasthof Lamm": "lamm",
      "Hamburger Hof": "burger",
      "Goldener Lachs": "lachs",
      "Hamburger Kaffeerösterei": "burger",
    }))
      expect(proves({ name }, wanted), name).toBe(false);
    const yes = { "Fischhaus am See": "fisch", Pizzarausch: "pizza", "Haus des Döners": "döner" };
    for (const [name, wanted] of Object.entries({
      ...yes,
      Burgerei: "burger",
      "Crêperie Bretonne": "crêpe",
      Suppenbar: "suppe",
      "Pizzeria Roma": "pizza",
      "Peking Ente": "ente",
      "Hamburger Union": "burger",
      "Golden Curry": "curry",
      Pannenkoekenhuis: "pannenkoeken",
    }))
      expect(proves({ name }, wanted), name).toBe(true);
    for (const [description, wanted] of [
      ["Italienisches Restaurant im Fischerviertel", "fisch"],
      ["Traditionsgasthaus Lamm", "lamm"],
      ["Burgerrestaurant. Kein Döner", "döner"],
      ["Imbiss neben der Pizza Bude", "pizza"],
      ["Closed. Was a burger place", "burger"],
    ] as Array<[string, string]>)
      expect(proves({ description }, wanted), description).toBe(false);
    expect(proves({ description: "Burgerrestaurant. Kein Döner" }, "burger")).toBe(true);
    for (const [description, wanted] of [
      ["Döner, Pizza - kein Alkohol", "döner"],
      ["Alles, was das Herz begehrt: Pizza, Pasta", "pizza"],
    ] as Array<[string, string]>)
      expect(proves({ description }, wanted), description).toBe(true);
    expect(proves({ cuisine: "kebab" }, "döner")).toBe(true);
    expect(proves({ cuisine: "soup;crepe" }, "crepe")).toBe(true);
  });

  it("proves a vegetarian burger by its own words, and by no list it stands in", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const verdict = (quote: string, id: "vegan" | "vegetarian", food: string) => {
      db.add(
        { id: quote, lon: 10, lat: 48.4, tags: { amenity: "restaurant", name: quote } },
        [{ ...trait("vegan"), trait: id, quote } as Fact],
        [],
      );
      const traits = [{ id }];
      const stop = { find: ["amenity=restaurant"], nearby: [], dish: [food], traits };
      const query = { stops: [stop], where: { kind: "map" }, notUnderstood: [] };
      const { stops } = new Engine(db).answer(
        { query: query as unknown as AskQuery, around: [10, 48.4] },
        clock,
      );
      const all = [...(stops[0]?.fits ?? []), ...(stops[0]?.closest ?? [])];
      const checks = all.find((p) => p.id === quote)?.checks ?? [];
      return checks.find((c) => c.wish.type === "trait")?.verdict;
    };
    for (const [quote, id, food] of [
      ["Pizza - Pasta - Vegetarisch - Burger", "vegetarian", "burger"],
      ["Salate vegetarisch - Burger mit Rind", "vegetarian", "burger"],
      ["Burger – Vegetarisch – Salate", "vegetarian", "burger"],
      ["Pizza, Pasta (vegan)", "vegan", "pizza"],
      ["Pizza-Pasta-Vegan-Burger", "vegan", "burger"],
      ["Burger (vegane Mayo)", "vegan", "burger"],
      ["Döner (vegane Soße möglich)", "vegan", "döner"],
      ["Steak (vegetarische Beilage)", "vegetarian", "steak"],
      ["Burger – vegane Soße", "vegan", "burger"],
    ] as const)
      expect(verdict(quote, id, food), quote).toBe("unknown");
    for (const [quote, id, food] of [
      ["Blumenkohl Steak – vegan", "vegan", "steak"],
      ["Pizza (vegan möglich)", "vegan", "pizza"],
      ["Burger auch vegetarisch", "vegetarian", "burger"],
      ["Burger – auch vegan", "vegan", "burger"],
      ["Burger - vegan möglich", "vegan", "burger"],
      ["Pizza (vegan auf Wunsch)", "vegan", "pizza"],
      ["Burger (vegane Variante möglich)", "vegan", "burger"],
      ["Pizza (vegan options available)", "vegan", "pizza"],
      ["Pizza (vegan, scharf)", "vegan", "pizza"],
      ["Pizza – vegan und glutenfrei", "vegan", "pizza"],
      ["Unsere Burger – vegan, vegetarisch oder klassisch", "vegan", "burger"],
      ["Wir haben vegane Burger - und Salate", "vegan", "burger"],
    ] as const)
      expect(verdict(quote, id, food), quote).toBe("yes");
    db.close();
  });

  it("looks at everything in reach of a day out by train, the nearest first", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[5,50,8,52]");
    db.transaction(() => {
      for (let i = 0; i < 1500; i++)
        db.add({
          ...{ id: `n${i}`, lon: 5 + ((i * 37) % 300) / 100, lat: 50 + ((i * 61) % 200) / 100 },
          tags: { tourism: "museum", name: `Museum ${i}` },
        });
    });
    // two thousand stops all over it, and the nine kinds of a trip
    const stops = Array.from({ length: 2000 }, (_, i): [number, number, number] => [
      ...([5.1 + ((i * 53) % 280) / 100, 50.1 + ((i * 97) % 180) / 100] as const),
      900,
    ]);
    const find = parseRules("Ausflug").query?.stops[0]?.find ?? [];
    const spots = (work: { spots: number }) => {
      const { boxes, from } = reachOf({ stops }, [6.5, 51]);
      return db.spots(find, boxes, { work, ...(from ? { from } : {}) });
    };
    const all = spots({ spots: Infinity });
    expect(all.length).toBeGreaterThan(500);
    expect(spots({ spots: 200_000 })).toHaveLength(all.length);
    db.close();
  });

  it("looks no further than it has to, and once more for what is only wished", () => {
    const db = new Store(":memory:", true);
    const at = (id: string, m: number, tags: Record<string, string>) =>
      db.add({ id, lon: 10, lat: 48.4 + m / 111_000, tags });
    at("n1", 3000, { amenity: "library", name: "Near" });
    at("n2", 9000, { amenity: "library", name: "Next town" });
    for (const [i, m] of [100, 200, 300].entries()) at(`n1${i}`, m, { amenity: "toilets" });
    at("n20", 3000, { amenity: "toilets", wheelchair: "yes" });
    at("n30", 100, { historic: "citywalls" });
    at("n31", 900, { historic: "castle", name: "Burg" });
    const names = (find: string[], traits: AskStop["traits"] = []) => {
      const query: AskQuery = {
        stops: [{ find, traits, nearby: [] }],
        where: { kind: "map" },
        notUnderstood: [],
      };
      return new Engine(db).answer({ query, around: [10, 48.4] }, clock).stops[0]?.fits;
    };
    expect(names(["amenity=library"])?.map((p) => p.name)).toEqual(["Near"]);
    const toilets = names(["amenity=toilets"], [{ id: "wheelchair", optional: true }]);
    expect(toilets?.map((p) => p.id)).toEqual(["n20", "n10", "n11", "n12"]);
    expect(names(["amenity=toilets"])).toHaveLength(3);
    // a sight with a name before a piece of a wall
    const sights = names(["historic=citywalls", "historic=castle"]);
    expect(sights?.map((p) => p.id)).toEqual(["n31", "n30"]);
    db.close();
  });

  it("takes a playground for the place's own only right beside it", () => {
    const db = new Store(":memory:", true);
    const at = (id: string, m: number, tags: Record<string, string>) =>
      db.add({ id, lon: 10, lat: 48.4 + m / 111_000, tags });
    at("n1", 0, { amenity: "cafe" });
    at("n2", 20, { leisure: "playground" });
    at("n3", 500, { amenity: "cafe" });
    at("n4", 550, { leisure: "playground" });
    at("n5", 1000, { amenity: "biergarten" });
    at("n6", 1050, { leisure: "playground" });
    const stop: AskStop = { find: ["amenity=cafe"], traits: [{ id: "playArea" }], nearby: [] };
    const verdict = (id: string) => {
      const place = db.byRef(id);
      return place && new Engine(db).checks(place, stop, clock)[0]?.verdict;
    };
    expect([verdict("n1"), verdict("n3"), verdict("n5")]).toEqual(["yes", "unknown", "yes"]);
    db.close();
  });

  it("proves a no as well as a yes", () => {
    // a mapper says that the café has a changing table, of the others nobody says a word
    const cafes = ask({
      find: ["amenity=cafe"],
      traits: [{ id: "changingTable", not: true }],
    });
    expect(cafes.fits).toEqual([]);
    expect(cafes.checksOf("Café Rad")).toMatchObject([{ verdict: "no" }]);
    expect(cafes.checksOf("Café Zu")).toMatchObject([{ verdict: "unknown" }]);
    // what is usually so proves nothing
    const free = ask({ find: ["leisure=playground"], traits: [{ id: "free", not: true }] });
    expect(free.checksOf("Spielplatz")).toMatchObject([{ verdict: "unknown" }]);
  });

  it("leaves out kinds, cuisines and names nobody wants", () => {
    const find = ["amenity=restaurant", "amenity=cafe"];
    expect(ask({ find, not: { find: ["amenity=cafe"] } }).looked).toBe(restaurants);
    const named = ask({ not: { names: ["Linde"] } });
    expect([...named.fits, ...named.closest]).not.toContain("Linde");
    // nobody says what they cook, so nobody knows
    const { fits, checksOf } = ask({ not: { cuisine: ["pizza"] } });
    expect(fits).toEqual([]);
    expect(checksOf("Krone")).toEqual([
      { wish: { type: "cuisine", cuisine: ["pizza"], not: true }, verdict: "unknown" },
    ]);
  });

  it("doesn't take a wide word for a cuisine for a no", () => {
    const kitchens = new Store(":memory:", true);
    kitchens.setMeta("area", "[9.9,48.3,10.1,48.5]");
    for (const [i, cuisine] of ["asian", "international", "regional", "italian", "ramen"].entries())
      kitchens.add({
        ...{ id: `n${i}`, lon: 10, lat: 48.4 + i / 1000 },
        tags: { name: cuisine, amenity: "restaurant", cuisine },
      });
    const sureOf = (stop: Partial<AskStop>) => {
      const all = { find: ["amenity=restaurant"], traits: [], nearby: [], ...stop };
      const query = { stops: [all], where: { kind: "map" as const }, notUnderstood: [] };
      const [one] = new Engine(kitchens).answer({ query, around: [10, 48.4] }, clock).stops;
      return [one?.fits.map((p) => p.name), one?.closest.map((p) => p.name)];
    };
    const wide = ["asian", "international", "regional"];
    expect(sureOf({ not: { cuisine: ["chinese"] } })).toEqual([["italian", "ramen"], wide]);
    // many an Italian bakes pizza, and ramen is Asian
    expect(sureOf({ not: { cuisine: ["pizza"] } })[0]).toEqual(["asian", "ramen"]);
    expect(sureOf({ not: { cuisine: ["asian"] } })[0]).toEqual(["italian"]);
    expect(sureOf({ cuisine: ["asian"] })[0]).toEqual(["asian", "ramen"]);
    // … and for one who looks for it, it may be
    expect(sureOf({ cuisine: ["chinese"] })).toEqual([[], wide]);
    kitchens.close();
  });

  it("measures from the edge of something big, both ways, and isn't sure just out of reach", () => {
    const green = new Store(":memory:", true);
    green.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const north = (m: number) => 48.4 + m / 111_195;
    green.add({
      ...{ id: "w1", lon: 10, lat: north(0), tags: { name: "Park", leisure: "park" } },
      edge: [-400, 400].map((m) => [10, north(m)] as [number, number]),
    });
    const between = (m: number, find: string, near: string) => {
      const id = `n${m}`;
      green.add({ id, lon: 10, lat: north(m), tags: { name: id, amenity: "cafe" } });
      const stop = {
        ...{ find: [find], traits: [] },
        nearby: [{ find: [near], traits: [], withinM: 300 }],
      };
      const place = green.byRef(find === "leisure=park" ? "w1" : id);
      if (!place) throw new Error("no place");
      const [check] = new Engine(green).checks(place, stop, clock, new Lookups(green));
      return [check?.verdict, check?.detail?.place?.distanceM];
    };
    expect(between(900, "leisure=park", "amenity=cafe")).toEqual(["no", undefined]);
    expect(between(730, "leisure=park", "amenity=cafe")).toEqual(["unknown", undefined]);
    expect(between(600, "leisure=park", "amenity=cafe")).toEqual(["yes", 200]);
    expect(between(590, "amenity=cafe", "leisure=park")).toEqual(["yes", 190]);
    green.close();
  });

  it("reads each place once for a whole request, however many stops and looks it has", () => {
    let read = 0;
    const count = new Proxy(store, {
      get: (s, key) => {
        if (key === "read") read++;
        const value = Reflect.get(s, key, s);
        return typeof value === "function" ? value.bind(s) : value;
      },
    });
    const near = { find: ["amenity=restaurant"], traits: [], withinM: 2000 };
    const stop: AskStop = { find: ["amenity=restaurant"], traits: [], nearby: [near] };
    const looks = [0, 1, 2].map((i) => ({ around: [10, 48.4 + i / 1000] as [number, number] }));
    new Engine(count).answer(
      {
        query: { stops: [stop, stop, stop], where: { kind: "map" }, notUnderstood: [] },
        ...{ around: [10, 48.4], looks },
      },
      clock,
    );
    expect(read).toBe(restaurants);
  });

  it("calls a place no chain only as probable, and not if others share its name", () => {
    const shops = new Store(":memory:", true);
    shops.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const places = [
      ["Staib", {}],
      ["Staib", {}],
      ["Staib", {}],
      ["Brot & Zeit", {}],
      ["Kamps", { brand: "Kamps" }],
    ].map(([name, tags], i) => ({
      id: `n${i}`,
      lon: 10,
      lat: 48.4 + i / 1000,
      tags: { name, shop: "bakery", ...(tags as object) } as Record<string, string>,
    }));
    markNamesakes(places);
    for (const p of places) shops.add(p);
    const { stops } = new Engine(shops).answer(
      {
        query: {
          stops: [{ find: ["shop=bakery"], traits: [{ id: "independent" }], nearby: [] }],
          where: { kind: "map" },
          notUnderstood: [],
        },
        around: [10, 48.4],
      },
      clock,
    );
    expect(stops[0]?.fits.map((p) => [p.name, p.checks[0]?.likely])).toEqual([
      ["Brot & Zeit", "noBrand"],
    ]);
    expect(stops[0]?.closest.map((p) => p.checks[0]?.verdict).sort()).toEqual([
      "no",
      "unknown",
      "unknown",
      "unknown",
    ]);
    shops.close();
  });

  it("looks for each stop where it was asked for, and only nearer if somebody wants that", () => {
    const stop = { find: ["leisure=playground"], traits: [], nearby: [] };
    const answer = engine.answer(
      {
        query: { stops: [stop, stop], where: { kind: "map" }, notUnderstood: [] },
        around: [10, 48.4],
        radiusM: 600,
        looks: [null, { around: [10, 48.4 + 1500 / 111_000], radiusM: 600 }],
      },
      clock,
    );
    expect(answer.stops.map((s) => s.fits.map((p) => p.name))).toEqual([
      ["Spielplatz"],
      ["Spielplatz weit"],
    ]);
    const find = ["leisure=playground"];
    expect(ask({ find }).fits).toEqual(["Spielplatz", "Spielplatz weit"]);
    expect(ask({ find }, { nearerThanM: 452 }).fits).toEqual(["Spielplatz"]);
    expect(ask({ find }, { nearerThanM: 450 }).fits).toEqual([]);
    // the place itself isn't closer than itself, nor cheaper
    const [near] = answer.stops[0]?.fits ?? [];
    expect(ask({ find }, { nearerThanM: near?.distanceM }).fits).toEqual([]);
    expect(ask({ find }, { except: [near?.id ?? ""] }).fits).toEqual(["Spielplatz weit"]);
    const far = store.byRef(`n${n}`);
    expect(far?.tags.name).toBe("Spielplatz weit");
    expect(ask({ find }, { except: [near?.id ?? "", far?.id ?? ""] }).fits).toEqual([]);
    // "something closer" is about the last stop only
    const both = engine.answer(
      {
        query: { stops: [stop, stop], where: { kind: "map" }, notUnderstood: [] },
        ...{ around: [10, 48.4], radiusM: 2000, nearerThanM: 452 },
      },
      clock,
    );
    expect(both.stops.map((s) => s.fits.length)).toEqual([2, 1]);
    // the client says that some words mean nothing, and keeps them
    expect(ask({ find }, { unsure: true }).fits).toEqual([]);
  });

  it("says apart what fits further away than asked", () => {
    const find = ["leisure=playground"];
    const query: AskQuery = {
      stops: [{ find, traits: [], nearby: [] }],
      where: { kind: "map" },
      notUnderstood: [],
    };
    const within = (radiusM: number, more: Partial<AskAnswerRequest> = {}) => {
      const [one] = engine.answer({ query, around: [10, 48.4], radiusM, ...more }, clock).stops;
      return [one?.fits, one?.further].map((l) => l?.map((p) => p.name));
    };
    expect(within(600)).toEqual([["Spielplatz"], undefined]);
    expect(within(200)).toEqual([[], ["Spielplatz"]]);
    expect(within(100)).toEqual([[], undefined]);
    // "something closer" is nothing further
    expect(within(200, { nearerThanM: 200 })).toEqual([[], undefined]);
  });

  it("keeps to the kind of place that was named, whatever the dish", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const curry = [dish("Curry", 9)];
    db.add({ id: "n1", lon: 10, lat: 48.4, tags: { name: "Bar", amenity: "bar" } }, [], curry);
    db.add({ id: "n2", lon: 10, lat: 48.4, tags: { name: "R", amenity: "restaurant" } }, [], curry);
    const fits = (question: string) => {
      const { query } = parseRules(question);
      if (!query) throw new Error(question);
      const { stops } = new Engine(db).answer({ query, around: [10, 48.4] }, clock);
      return stops[0]?.fits.map((p) => p.id).sort();
    };
    expect(fits("Restaurant mit Curry unter 10 Euro")).toEqual(["n2"]);
    expect(fits("Wo gibt es Curry unter 10 Euro?")).toEqual(["n1", "n2"]);
    const cup = [dish("Kaffee", 3, { course: "coffee" })];
    db.add({ id: "n3", lon: 10, lat: 48.4, tags: { name: "B", amenity: "bar" } }, [], cup);
    db.add({ id: "n4", lon: 10, lat: 48.4, tags: { name: "C", amenity: "cafe" } }, [], cup);
    expect(fits("Kaffee unter 4 Euro")).toEqual(["n3", "n4"]);
    expect(fits("coffee under 4 euros in a café")).toEqual(["n4"]);
    db.close();
  });

  it("asks for a halal dish, not for a dish and something halal", () => {
    const traits = [{ id: "halal" as const }];
    const halal = (tag: string, stop: Partial<AskStop>) =>
      check({ amenity: "restaurant", "diet:halal": tag }, [dish("Burger", 9)], stop).trait?.verdict;
    expect(halal("yes", { traits, dish: ["Burger"] })).toBe("unknown");
    expect(halal("only", { traits, dish: ["Burger"] })).toBe("yes");
    expect(halal("yes", { traits })).toBe("yes");
  });

  it("asks for one dish that is all of it: the food, each diet and the price", () => {
    const free = (name: string, price: number, more: Partial<Dish> = {}) =>
      dish(name, price, { quote: `${name} glutenfrei ${price} €`, ...more });
    const menu = [
      free("Pizza Margherita", 17),
      dish("Pizza Verdura", 14, { vegan: true, vegetarian: true }),
      dish("Pizza Salami", 8),
    ];
    const tags = { amenity: "restaurant", "diet:gluten_free": "yes", "diet:vegan": "yes" };
    const said = (list: Dish[], ids: Array<"vegan" | "glutenFree">, max?: number) => {
      const stop: Partial<AskStop> = { dish: ["Pizza"], traits: ids.map((id) => ({ id })) };
      if (max) stop.price = { max, of: "main", currency: "EUR" };
      const found = check(tags, list, stop);
      return [found.trait?.verdict, found.price?.verdict];
    };
    // (the cheap one is the salami's)
    expect(said(menu, ["glutenFree"], 10)).toEqual(["yes", "no"]);
    expect(said(menu, ["glutenFree"], 20)).toEqual(["yes", "yes"]);
    // (one is vegan, the other gluten-free)
    expect(said(menu, ["vegan", "glutenFree"])).toEqual(["unknown", undefined]);
    const both = free("Pizza Verde", 12, { vegan: true, vegetarian: true });
    expect(said([...menu, both], ["vegan", "glutenFree"], 13)).toEqual(["yes", "yes"]);
    const halal = check({ amenity: "restaurant", "diet:halal": "yes" }, menu, {
      ...{ dish: ["Pizza"], traits: [{ id: "halal" }] },
      price: { max: 20, of: "main", currency: "EUR" },
    });
    expect([halal.trait?.verdict, halal.price?.verdict]).toEqual(["unknown", "unknown"]);
    // (what is known is said)
    expect(halal.trait?.evidence?.quote).toBe("diet:halal=yes");
    // no dish named: still one that is both, not a falafel and a pizza
    const any = (list: Dish[]) =>
      check(tags, list, { traits: [{ id: "vegan" }, { id: "glutenFree" }] }).trait?.verdict;
    expect(any([...menu, dish("Falafel", 9, { vegan: true, vegetarian: true })])).toBe("unknown");
    expect(any([both])).toBe("yes");
    // a language model may call the burger a cuisine
    const place = { amenity: "restaurant", cuisine: "burger", "diet:halal": "yes" };
    const burger = (diet: string) =>
      check({ ...place, "diet:halal": diet }, [dish("Bacon Burger", 9)], {
        ...{ cuisine: ["burger"], traits: [{ id: "halal" }] },
      }).trait?.verdict;
    expect([burger("yes"), burger("only")]).toEqual(["unknown", "yes"]);
    // ("vegan Italian" isn't only about pizza)
    const italian = { amenity: "restaurant", cuisine: "italian", "diet:vegan": "yes" };
    expect(
      check(italian, [], { cuisine: ["italian", "pizza"], traits: [{ id: "vegan" }] }).trait
        ?.verdict,
    ).toBe("yes");
  });

  it("is open until the next morning, when it is late already", () => {
    const night = { ...clock, now: new Date(2027, 0, 12, 22, 0) };
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const add = (id: string, hours: string) =>
      db.add(
        { id, lon: 10, lat: 48.4, tags: { name: id, amenity: "bar", opening_hours: hours } },
        [],
        [],
      );
    add("n1", "Mo-Su 18:00-24:00");
    add("n2", "Mo-Su 18:00-06:00");
    for (const question of ["Bars jetzt geöffnet bis 5 Uhr", "Bar heute geöffnet bis 5 Uhr"]) {
      const query = parseRules(question).query as AskQuery;
      const [one] = new Engine(db).answer({ query, around: [10, 48.4] }, night).stops;
      expect(
        one?.fits.map((p) => p.id),
        question,
      ).toEqual(["n2"]);
    }
    db.close();
  });

  it("is no use if it opens when one has to be home", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const add = (id: string, hours: string) =>
      db.add(
        { id, lon: 10, lat: 48.4, tags: { name: id, tourism: "museum", opening_hours: hours } },
        [],
        [],
      );
    add("n1", "Mo-Su 10:00-17:00");
    add("n2", "Mo-Su 20:00-23:00");
    const stop: AskStop = {
      ...{ find: ["tourism=museum"], traits: [], nearby: [] },
      time: { day: "sa" },
    };
    const fits = (more: Partial<AskQuery>) => {
      const query: AskQuery = {
        ...{ stops: [stop], where: { kind: "map" }, notUnderstood: [] },
        ...more,
      };
      const [one] = new Engine(db).answer({ query, around: [10, 48.4] }, clock).stops;
      return one?.fits.map((p) => p.id);
    };
    expect(fits({ back: "19:00" })).toEqual(["n1"]);
    // (the app asks for the day by itself, as a wish)
    const wished = { ...stop, time: { day: "sa" as const, optional: true } };
    expect(fits({ back: "19:00", stops: [wished] })).toEqual(["n1"]);
    expect(fits({})).toEqual(["n1", "n2"]);
    db.close();
  });

  it("puts the cheapest first, whoever knows of it", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const at = (id: string, m: number, price: number) =>
      db.add(
        { id, lon: 10, lat: 48.4 + m / 111_000, tags: { name: id, amenity: "restaurant" } },
        [],
        [dish("Pizza", price)],
      );
    at("n1", 100, 8.5);
    at("n2", 200, 9);
    at("o3", 300, 6.5);
    at("n4", 1900, 8.99);
    const query = parseRules("Cheapest pizza under €10").query as AskQuery;
    const [one] = new Engine(db).answer({ query, around: [10, 48.4] }, clock).stops;
    expect(one?.fits.map((p) => p.id)).toEqual(["o3", "n1", "n4", "n2"]);
    db.close();
  });

  it("is open from now until then, not only then", () => {
    const time = parseRules("Restaurant jetzt geöffnet bis 18 Uhr").query?.stops[0]?.time;
    expect(time).toEqual({ day: "today", at: "now", until: "18:00" });
    const open = (hours: string) =>
      check({ amenity: "restaurant", opening_hours: hours }, [], time ? { time } : {}).open
        ?.verdict;
    // (it is three)
    expect(open("Mo-Su 10:00-18:00")).toBe("yes");
    expect(open("Mo-Su 16:00-22:00")).toBe("no");
    expect(open("Mo-Su 10:00-17:00")).toBe("no");
  });

  it("is only probably open when nobody says when it closes", () => {
    const open = (hours: string, at: string) =>
      check({ amenity: "restaurant", opening_hours: hours }, [], { time: { day: "today", at } })
        .open;
    expect(open("Mo-Su 17:00+", "18:00")).toMatchObject({ verdict: "yes", likely: "openEnd" });
    expect(open("Mo-Su 17:00+", "17:00")?.likely).toBeUndefined();
    expect(open("Mo-Su 17:00+", "22:00")?.verdict).toBe("unknown");
    expect(open("Mo-Su 17:00-22:00", "18:00")?.likely).toBeUndefined();
  });

  it("shows the cheapest that fits when the cheapest is asked for", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    const at = (id: string, prices: number[]) =>
      db.add(
        { id, lon: 10, lat: 48.4, tags: { name: id, amenity: "restaurant" } },
        [],
        prices.map((p) => dish("Pizza", p)),
      );
    at("n1", [6, 14]);
    at("n2", [8, 9]);
    const stop: AskStop = {
      ...{ find: ["amenity=restaurant"], traits: [], nearby: [] },
      ...{ dish: ["Pizza"], price: { max: 15, of: "main" } },
    };
    const priced = (more: Partial<AskQuery>) => {
      const query: AskQuery = {
        ...{ stops: [stop], where: { kind: "map" }, notUnderstood: [] },
        ...more,
      };
      const [one] = new Engine(db).answer({ query, around: [10, 48.4] }, clock).stops;
      return one?.fits.map((p) => [
        p.id,
        p.checks.find((c) => c.wish.type === "price")?.detail?.price,
      ]);
    };
    expect(priced({ sort: "price" })).toEqual([
      ["n1", 6],
      ["n2", 8],
    ]);
    expect(priced({})).toContainEqual(["n1", 14]);
    db.close();
  });

  it("knows nothing of what lies behind the edge of its area", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[9.9,48.3,10.1,48.5]");
    for (const lat of [48.4, 48.499])
      db.add({ id: `n${lat}`, lon: 10, lat, tags: { amenity: "restaurant" } }, [], []);
    const near = { find: ["leisure=playground"], traits: [], withinM: 300 };
    const verdict = (lat: number) => {
      const query: AskQuery = {
        stops: [{ find: ["amenity=restaurant"], traits: [], nearby: [near] }],
        where: { kind: "map" },
        notUnderstood: [],
      };
      const [one] = new Engine(db).answer({ query, around: [10, lat], radiusM: 200 }, clock).stops;
      return one?.closest[0]?.checks[0]?.verdict;
    };
    expect(verdict(48.4)).toBe("no");
    expect(verdict(48.499)).toBe("unknown");
    db.close();
  });

  it("looks in what one gets to in time: an area with a hole, or walks from stops", () => {
    const find = ["leisure=playground"];
    const north = (m: number) => 48.4 + m / 111_000;
    const square = (m1: number, m2: number): string =>
      encodePolyline(
        [
          [9.99, north(m1)],
          [10.01, north(m1)],
          [10.01, north(m2)],
          [9.99, north(m2)],
          [9.99, north(m1)],
        ],
        6,
      );
    const names = (reach: AskReach) => ask({ find }, { reach }).fits;
    // (450 m and 1500 m north)
    expect(names({ rings: [square(0, 2000)] })).toEqual(["Spielplatz", "Spielplatz weit"]);
    expect(names({ rings: [square(0, 2000), square(400, 500)] })).toEqual(["Spielplatz weit"]);
    expect(names({ stops: [[10, north(1400), 150]] })).toEqual(["Spielplatz weit"]);
    expect(names({ stops: [[10, north(1300), 150]] })).toEqual([]);
    // of what a train gets one to, the known ones first, and not the nearest
    const sights = { find: ["historic=manor"] };
    const all = { stops: [[10, 48.4, 3000]] } satisfies AskReach;
    expect(ask(sights, { reach: all }).fits).toEqual(["Schloss Fern", "Schloss Nah"]);
    expect(ask(sights, {}).fits).toEqual(["Schloss Nah", "Schloss Fern"]);
    // the train doesn't get anywhere: nothing is in reach, rather than everything around
    expect(names({ stops: [] })).toEqual([]);
  });

  it("reads no more for an odd outline than for a real one", () => {
    const query = { stops: [{ find: ["leisure=playground"] }], where: { kind: "map" } };
    const request = (ring: Array<[number, number]>) =>
      readAnswerRequest({ query, around: [10, 48.4], reach: { rings: [encodePolyline(ring, 6)] } });
    const wide = (x: number, y: number): Array<[number, number]> => [
      [-x, -y],
      [x, -y],
      [x, y],
      [-x, y],
    ];
    // a box around the planet has no end
    expect(request(wide(100_000, 100_000))).toBeUndefined();
    expect(request(wide(181, 80))).toBeUndefined();
    const planet = request(wide(170, 80)) as AskAnswerRequest;
    expect(engine.answer(planet, clock).stops[0]?.fits).toHaveLength(2);
    // thousands of corners, and twenty times the same
    const zigzag = Array.from({ length: 5000 }, (_, i): [number, number] => [
      i % 2 ? 9 : 11,
      47 + i / 2500,
    ]);
    const ring = encodePolyline(zigzag, 6);
    const where = reachOf({ rings: Array.from({ length: 20 }, () => ring) }, [10, 48.4]);
    expect(where.bends).toBeLessThanOrEqual(1500);
    expect(where.boxes.length).toBeLessThanOrEqual(1);
  });

  it("holds prices only against prices in the same money", () => {
    const db = new Store(":memory:", true);
    db.setMeta("area", "[-10,35,35,71]");
    const museum = (id: string, lon: number, lat: number, charge: string) =>
      db.add({ id, lon, lat, tags: { tourism: "museum", name: id, charge } });
    museum("n1", 14.42, 50.087, "5 EUR"); // Prague
    museum("n2", 14.42, 50.088, "100 CZK");
    museum("n3", 9.175, 47.66, "8 EUR"); // Konstanz
    museum("n4", 9.17, 47.64, "8"); // Kreuzlingen, in francs
    const fits = (around: [number, number], price: Omit<AskPrice, "of">) => {
      const stop = { find: ["tourism=museum"], traits: [], nearby: [] };
      const query: AskQuery = {
        stops: [{ ...stop, price: { of: "entry", ...price } }],
        where: { kind: "map" },
        notUnderstood: [],
      };
      const answer = new Engine(db).answer({ query, around, radiusM: 5000 }, clock);
      return answer.stops[0]?.fits.map((p) => p.id);
    };
    museum("n5", -0.12, 51.5, "12 GBP"); // London
    museum("n6", 18.07, 59.33, "90"); // Stockholm, in kronor
    museum("n7", 19.04, 47.5, "3.000 HUF"); // Budapest: three, or three thousand?
    museum("n8", 32.85, 39.93, "10"); // Ankara: no money we know
    const kr = { max: 100, among: ["DKK", "SEK"] satisfies AskPrice["among"] };
    expect(fits([-0.12, 51.5], { max: 15, currency: "EUR" })).toEqual([]);
    expect(fits([-0.12, 51.5], { max: 15 })).toEqual(["n5"]);
    expect(fits([18.07, 59.33], { max: 100, currency: "EUR" })).toEqual([]);
    expect(fits([18.07, 59.33], kr)).toEqual(["n6"]);
    expect(fits([9.175, 47.66], kr)).toEqual([]);
    expect(fits([19.04, 47.5], { max: 10 })).toEqual([]);
    expect(fits([32.85, 39.93], { max: 15 })).toEqual([]);
    expect(fits([14.42, 50.087], { max: 150 })).toEqual(["n2"]);
    expect(fits([14.42, 50.087], { max: 15, currency: "EUR" })).toEqual(["n1"]);
    expect(fits([9.175, 47.66], { max: 15 })).toEqual(["n3"]);
    expect(fits([9.175, 47.66], { max: 15, currency: "CHF" })).toEqual(["n4"]);
    // and each stop's prices are told in the money of where it is, not of the first one's
    const entry = {
      ...{ find: ["tourism=museum"], traits: [], nearby: [] },
      price: { of: "entry" as const, max: 200 },
    };
    const query: AskQuery = { stops: [entry, entry], where: { kind: "map" }, notUnderstood: [] };
    const around: [number, number] = [9.175, 47.66];
    const looks = [
      { around, radiusM: 1000 },
      { around: [9.17, 47.64] as const, radiusM: 1000 },
    ];
    const { currency, stops } = new Engine(db).answer(
      { query, around, radiusM: 1000, looks: looks as AskAnswerRequest["looks"] },
      clock,
    );
    expect(currency).toBe("EUR");
    expect(stops.map((s) => s.fits.map((p) => [p.id, p.checks[0]?.detail]))).toEqual([
      [["n3", { price: 8, currency: "EUR" }]],
      [["n4", { price: 8, currency: "CHF" }]],
    ]);
    db.close();
  });

  it("isn't confused by a kitchen that is called like something of JavaScript's", () => {
    for (const cuisine of ["constructor", "__proto__", "toString"])
      expect(ask({ cuisine: [cuisine] }).fits, cuisine).toEqual([]);
  });

  it("finds a short name only as a word of its own", () => {
    expect(ask({ name: "Alt" }).fits).toEqual(["Alt"]);
    expect(ask({ name: "Inde" }).fits).toEqual([]);
  });

  it("says when it has no facts for a place at all", () => {
    expect(ask({}, { around: [13.4, 52.5] }).outside).toBe(true);
    expect(ask({}).outside).toBeUndefined();
    // a trip that starts just outside gets there
    const reach: AskReach = { stops: [[10, 48.4, 900]] };
    expect(ask({}, { around: [10.2, 48.4], reach }).outside).toBeUndefined();
    // no train at all from here: that isn't the facts' fault
    expect(ask({}, { reach: { stops: [] } }).outside).toBeUndefined();
    expect(ask({}, { around: [13.4, 52.5], reach: { stops: [[13.4, 52.5, 900]] } }).outside).toBe(
      true,
    );
  });
});

it("learns what the chains are called", () => {
  const shops = (brand: string, n: number, name = brand, shop = "supermarket") =>
    Array.from({ length: n }, (_, i) => ({
      id: `n${i}`,
      lon: 10,
      lat: 48,
      tags: { brand, name, shop },
    }));
  expect(
    brandsOf([
      ...shops("Aldi Süd", 4),
      ...shops("REWE", 3, "REWE City"),
      ...shops("Seldom", 2),
      ...shops("dm", 5, "dm", "chemist"),
    ]),
  ).toEqual([
    { words: "aldi sud", name: "Aldi Süd", find: ["shop=supermarket"] },
    { words: "aldi", name: "Aldi", find: ["shop=supermarket"] },
    { words: "rewe", name: "REWE", find: ["shop=supermarket"] },
    { words: "rewe city", name: "REWE City", find: ["shop=supermarket"] },
    { words: "dm", name: "dm", find: ["shop=chemist"] },
  ]);
});

describe("when a question means", () => {
  const day = (d: Date) => [d.getMonth() + 1, d.getDate(), d.getHours()];
  it("the coming Sunday, and an evening that ends in the small hours", () => {
    expect(day(spansOf({ day: "su", at: "11:00" }, now)[0]?.from as Date)).toEqual([1, 17, 11]);
    // through the night: it ends the next morning
    const club = spansOf({ day: "sa", at: "22:00", until: "06:00" }, now)[0];
    expect([club?.from, club?.to].map((d) => d?.getHours())).toEqual([22, 6]);
    expect(Number(club?.to) - Number(club?.from)).toBe(8 * 3_600_000);
    expect(day(spansOf({ day: "fr", at: "01:00" }, now)[0]?.from as Date)).toEqual([1, 16, 1]);
    const night = new Date(2027, 0, 12, 1, 30);
    expect(day(spansOf({ day: "today", at: "23:00" }, night)[0]?.from as Date)).toEqual([
      1, 11, 23,
    ]);
  });
});

it("is still open after the stop before, if that has an hour", () => {
  const evening = new Store(":memory:", true);
  evening.setMeta("area", "[9.9,48.3,10.1,48.5]");
  const place = (id: string, tags: Record<string, string>) =>
    evening.add({ id, lon: 10, lat: 48.4, tags: { name: id, ...tags } }, [], []);
  place("n1", { amenity: "cinema", opening_hours: "Mo-Su 14:00-24:00" });
  place("n2", { amenity: "bar", opening_hours: "Mo-Su 10:00-20:00" });
  place("n3", { amenity: "bar", opening_hours: "Mo-Su 21:00-03:00" });
  place("n4", { amenity: "bar", opening_hours: "Mo-Su 12:00-20:30" });
  const fits = (question: string) => {
    const { query, left } = parseRules(question);
    expect(left, question).toEqual([]);
    const { stops } = new Engine(evening).answer(
      { query: query as AskQuery, around: [10, 48.4], radiusM: 1000 },
      clock,
    );
    return stops
      .at(-1)
      ?.fits.map((p) => p.name)
      .sort();
  };
  expect(fits("Kino heute um 20 Uhr, danach eine Bar")).toEqual(["n3"]);
  expect(fits("Kino heute Abend, danach eine Bar")).toEqual(["n3", "n4"]);
  expect(fits("Kino heute, danach eine Bar")).toEqual(["n2", "n3", "n4"]);
  // (an end that somebody gives is the end, without an hour on top)
  expect(fits("Kino heute von 17:00 bis 20:00, danach eine Bar")).toEqual(["n3", "n4"]);
  expect(fits("Kino heute von 19:00 bis 20:30, danach eine Bar")).toEqual(["n3"]);
  expect(fits("Kino heute von 14:00 bis 19:30, danach eine Bar")).toEqual(["n2", "n3", "n4"]);
  // (another day has nothing to do with it)
  const other: AskQuery = {
    stops: [
      { find: ["amenity=cinema"], traits: [], nearby: [], time: { day: "today", at: "20:00" } },
      { find: ["amenity=bar"], traits: [], nearby: [], time: { day: "sa" } },
    ],
    where: { kind: "map" },
    notUnderstood: [],
  };
  const { stops } = new Engine(evening).answer(
    { query: other, around: [10, 48.4], radiusM: 1000 },
    clock,
  );
  expect(stops[1]?.fits).toHaveLength(3);
});

describe("the service", () => {
  const limit = () => new RateLimiter(3, 0.001, true);
  const app = (limits = { parse: limit(), answer: limit() }) =>
    createApp({
      ask: {
        area: store.area,
        engine,
        reader: new Reader({ lexicon: { isDish: () => false } }),
      },
      clock: () => clock,
      limits,
    });
  const post = (a: ReturnType<typeof app>, path: string, body: unknown) =>
    a.request(`/v1/${path}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("reads a question and answers its query", async () => {
    const a = app();
    expect(await (await a.request("/v1/status")).json()).toEqual({
      area: [9.9, 48.3, 10.1, 48.5],
      model: false,
    });
    const parsed = await post(a, "parse", { question: "quiet restaurant open on Sunday" });
    expect(parsed.headers.get("cache-control")).toBe("no-store");
    const { query } = (await parsed.json()) as { query: AskQuery };
    const answer = await post(a, "answer", { query, around: [10, 48.4], radiusM: 1000 });
    expect(await answer.json()).toMatchObject({ stops: [{ fits: [{ name: "Linde" }] }] });
  });

  it("refuses what isn't a question or a query, and too many of them", async () => {
    const a = app();
    expect((await post(a, "parse", "{")).status).toBe(400);
    expect((await post(a, "parse", { question: "x".repeat(301) })).status).toBe(400);
    expect((await post(a, "parse", { question: "y", previous: { stops: 1 } })).status).toBe(400);
    expect((await post(a, "parse", { question: "restaurant" })).status).toBe(429);
    expect((await post(a, "answer", { query: {}, around: [10, 48] })).status).toBe(400);
    expect((await post(a, "answer", "x".repeat(250_000))).status).toBe(413);
  });

  it("counts an outing's stops as so many questions", async () => {
    const stop = { find: ["amenity=restaurant"], traits: [] };
    const outing = (stops: number) => ({
      query: { stops: Array(stops).fill(stop), where: { kind: "map" }, notUnderstood: [] },
      around: [10, 48.4],
    });
    expect((await post(app(), "answer", outing(3))).status).toBe(200);
    expect((await post(app(), "answer", outing(4))).status).toBe(429);
  });

  it("names the kinds of places in the reader's language", async () => {
    const names = await app().request("/v1/kinds/de");
    expect(names.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(await names.json()).toMatchObject({
      "shop=florist": "Blumenhändler",
      "religion=muslim": "Moschee",
      "rental=ski": "Skiverleih",
    });
    for (const no of ["xx", "constructor"])
      expect((await app().request(`/v1/kinds/${no}`)).status).toBe(404);
  });

  it("says that it has no facts", async () => {
    const a = createApp({ clock: () => clock, limits: { parse: limit(), answer: limit() } });
    expect((await a.request("/v1/status")).status).toBe(503);
    expect((await a.request("/health")).status).toBe(200);
  });
});

it("starts without a file it can read", () => {
  const file = (content: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "ask-store-")), "ask.sqlite");
    writeFileSync(path, content);
    return path;
  };
  expect(Store.readable(file(""))).toBe(false);
  expect(
    Store.readable(file("no database at all, but long enough to look at its first page")),
  ).toBe(false);
  const good = file("");
  const made = new Store(good, true);
  made.setMeta("area", "[9.9,48.3,10.1,48.5]");
  made.close();
  expect(Store.readable(good)).toBe(true);
});
