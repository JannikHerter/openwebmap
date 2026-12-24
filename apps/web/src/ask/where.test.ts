import { ASK_ROUTE_MAX } from "@openwebmap/shared/ask";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import type { SavedPlace } from "../place/saved.ts";
import type { Bounds } from "../search/pivot.ts";
import { alongWay, aroundView } from "./around.ts";
import { isMeant, ownWords, pick, savedFor } from "./ownWords.ts";

const saved = (id: string, name: string, extra: Partial<SavedPlace> = {}): SavedPlace => ({
  id,
  name,
  lngLat: [10, 48],
  ...extra,
});

test.each([
  ["my mother", "mother"],
  ["zu meiner Mutter", "mutter"],
  ["my mother's", "mother"],
  ["Oma", "oma"],
  ["chez mamie", "mamie"],
  ["annem", "annem"],
  ["home", "home"],
  ["nach Hause", "hause"],
])("the user's own words for a place: %s", (text, words) => {
  expect(ownWords(text)).toEqual({ words, own: true });
});

test.each(["Ulm", "the Minster", "Hauptbahnhof", "Den Haag", "La Rochelle"])(
  "a place anyone can look up: %s",
  (text) => {
    expect(ownWords(text).own).toBe(false);
  },
);

test("home, work, a name, a list and a note are found among the saved places", () => {
  const home = saved("1", "Lindenweg 3", { label: "home" });
  const work = saved("2", "Turmstraße 9", { label: "work" });
  const mother = saved("3", "Mother", { list: "Family" });
  const aunt = saved("4", "Seeblick 1", { list: "Family", note: "my aunt Ida lives here" });
  const all = [home, work, mother, aunt];
  const ids = (text: string) => savedFor(text, all).among.map((p) => p.id);
  expect(ids("nach Hause")).toEqual(["1"]);
  expect(ids("my office")).toEqual(["2"]);
  expect(ids("my mother")).toEqual(["3"]);
  expect(ids("my aunt")).toEqual(["4"]);
  expect(ids("family")).toEqual(["3", "4"]);
  // a town, not the note that happens to say so
  expect(savedFor("Ulm", [saved("5", "Bakery", { note: "the best in Ulm" })]).among).toEqual([]);
  expect(ids("my dentist")).toEqual([]);
  // the user's name for it, or only a word in it, which they are asked about
  expect(savedFor("my mother", all).sure).toBe(true);
  expect(savedFor("mir nach Hause", all)).toEqual({ among: [home], sure: true });
  for (const [text, name] of [
    ["my house", "Opera House"],
    ["work", "Work of Bread"],
    ["my hotel", "Hotel Adler"],
  ] as const)
    expect(savedFor(text, [saved("6", name)]), text).toMatchObject({
      among: [{ id: "6" }],
      sure: false,
    });
});

const AREA: Bounds = [9.9, 48.3, 10.1, 48.5];
const view = (center: [number, number], bounds: Bounds) =>
  ({ center, bounds, zoom: 12 }) as Parameters<typeof aroundView>[0];

test("the map in view is looked at around its middle, no more exactly than needed", () => {
  const { around, radiusM } = aroundView(
    view([10.012345678, 48.401234567], [9.95, 48.36, 10.07, 48.44]),
    AREA,
    undefined,
  );
  expect(around).toEqual([10.0123, 48.4012]);
  expect(radiusM).toBeGreaterThan(5_000);
  expect(radiusM).toBeLessThan(8_000);
});

test("a view that only touches the area is looked at where there are facts", () => {
  const { around } = aroundView(view([10.3, 48.4], [10.0, 48.3, 10.6, 48.5]), AREA, undefined);
  expect(around).toEqual([10.05, 48.4]);
});

test("how far off a way still is on it depends on how long the way is", () => {
  const way = (km: number): [number, number][] => [
    [10, 48],
    [10, 48 + km / 111.2],
  ];
  expect(alongWay(way(1), "auto").withinM).toBe(300);
  expect(alongWay(way(8), "auto").withinM).toBeGreaterThan(700);
  expect(alongWay(way(8), "auto").withinM).toBeLessThan(900);
  expect(alongWay(way(300), "auto").withinM).toBe(1500);
  expect(alongWay(way(300), "pedestrian").withinM).toBe(400);
});

test("a long way is cut down to what the service reads, with both its ends", () => {
  const line = Array.from({ length: 20_000 }, (_, i): [number, number] => [
    7 + i / 3000,
    50 + Math.sin(i / 700) / 10,
  ]);
  const { polyline } = alongWay(line, "auto");
  expect(polyline.length).toBeLessThanOrEqual(ASK_ROUTE_MAX);
  const kept = decodePolyline(polyline, 6);
  expect(kept[0]).toEqual(line[0]);
  expect(kept.at(-1)?.[0]).toBeCloseTo(line.at(-1)?.[0] ?? 0, 5);
});

const FAR = { lngLat: [13, 52] as [number, number] };
test.each([
  // [asked for, what the search found, whether that is it]
  ["hamburg", { name: "Hamburg", kind: "city", ...FAR }, true],
  ["frankfurt", { name: "Frankfurt am Main", kind: "city", ...FAR }, true],
  // (whether München is Munich, the search knows)
  ["munich", { name: "München", kind: "city", ...FAR }, false],
  ["volonté", { name: "Hoonte", kind: "locality", category: "place=locality", ...FAR }, false],
  ["donau", { name: "Donauwörth", kind: "city", address: "Landkreis Donau-Ries", ...FAR }, false],
  ["main station", { name: "Ulm Hauptbahnhof", category: "railway=station" }, true],
  ["münster", { name: "Ulmer Münster", category: "amenity=place_of_worship" }, true],
  ["söflingen", { name: "Söflingen", kind: "district" }, true],
  ["lindenweg 3", { name: "Lindenweg 3", kind: "house", address: "89077 Ulm" }, true],
  ["krone", { name: "Krone", category: "amenity=restaurant" }, true],
  // what every town has: only the one in view
  ["hauptbahnhof", { name: "Hauptbahnhof", category: "railway=station", ...FAR }, false],
  ["hauptbahnhof", { name: "Ulm Hauptbahnhof", category: "railway=station" }, true],
  ["station", { name: "Berlin Central Station", category: "railway=station", ...FAR }, false],
  ["cathedral", { name: "Lübeck Cathedral", category: "building=cathedral", ...FAR }, false],
  ["old town", { name: "Old Town", kind: "district", category: "place=suburb", ...FAR }, false],
  ["altstadt", { name: "Altstadt", kind: "district", category: "place=suburb" }, true],
  ["universität", { name: "Leipzig, Universität", category: "railway=stop", ...FAR }, false],
  ["krone", { name: "Krone", category: "amenity=restaurant", ...FAR }, false],
  // but a sight has its name everywhere, and Münster is a town
  [
    "schloss neuschwanstein",
    { name: "Schloss Neuschwanstein", tags: { wikidata: "Q4152" }, ...FAR },
    true,
  ],
  ["kerzenschein", { name: "Kerzenschein", category: "tourism=chalet", ...FAR }, false],
  ["münster", { name: "Münster", kind: "city", category: "place=city", ...FAR }, true],
  ["altstadt", { name: "Altstadt", kind: "city", category: "place=village", ...FAR }, false],
  ["castle", { name: "Wooden Castle", category: "leisure=playground" }, false],
  // (a river is a point somewhere)
  ["donau", { name: "Donau", category: "waterway=river" }, false],
  ["fancy", { name: "Fancy Nails", category: "shop=beauty" }, false],
  ["weihnachtstag", { name: "Weihnachtsgasse", kind: "street" }, false],
  ["fußnähe", { name: "Fußbergweg", kind: "street" }, false],
] as const)("whether the search found what was meant: %s", (words, found, meant) => {
  expect(isMeant({ id: "1", lngLat: [10, 48], ...found }, words, [10, 48.1])).toBe(meant);
});

test("the place in view is meant before its namesake elsewhere, but a town wherever it is", async () => {
  const at = (id: string, name: string, category: string, km: number, more: object = {}) => ({
    ...{ id, name, category, lngLat: [10, 48 + km / 111] as [number, number] },
    ...more,
  });
  const known = { tags: { wikidata: "Q1" } };
  const meant = async (text: string, found: ReturnType<typeof at>[], abroad = false) =>
    (await pick(found, ownWords(text).words, [10, 48], async () => abroad))?.id;
  const bern = at("bern", "Münsterplatz", "place=square", 248, known);
  const ulm = at("ulm", "Münsterplatz", "highway=pedestrian", 0);
  expect(await meant("Münsterplatz", [bern, ulm])).toBe("ulm");
  expect(await meant("Münsterplatz", [bern])).toBe("bern");
  const town = at("town", "Münster", "place=city", 430, { kind: "city" });
  expect(await meant("Münster", [town, at("cafe", "Münster", "amenity=cafe", 1)])).toBe("town");
  // ... but the minster of the town in view, by whatever its whole name is
  const minster = at("minster", "Ulmer Münster", "amenity=place_of_worship", 0);
  expect(await meant("Münster", [town, minster])).toBe("minster");
  const bonn = at("bonn", "Bonner Münster", "amenity=place_of_worship", 24);
  expect(await meant("Münster", [town, bonn])).toBe("town");
  expect(await meant("Burg", [at("1", "Burg", "place=town", 450)])).toBeUndefined();
  // no shop, street or hamlet of the name before the town, the region or the sight
  for (const category of ["shop=gift", "highway=footway", "place=hamlet", "office=estate_agent"])
    for (const big of ["boundary=administrative", "place=state", "tourism=attraction"])
      expect(
        await meant("Utrecht", [
          at("big", "Utrecht", big, 80, known),
          at("near", "Utrecht", category, 2),
        ]),
      ).toBe("big");
  // the zoo here, not a village of that name elsewhere; and of three villages none
  expect(
    await meant("Tiergarten", [
      at("zoo", "Tiergarten Ulm", "tourism=zoo", 2, known),
      at("far", "Tiergarten", "place=village", 130, known),
    ]),
  ).toBe("zoo");
  const villages = [90, 210, 400].map((km) => at(`${km}`, "Lindau", "place=village", km, known));
  expect(await meant("Lindau", villages)).toBeUndefined();
  expect(await meant("Lindau", villages.slice(0, 1))).toBe("90");
  // the town near here by its short name, before one that is only called that far away
  const saale = at("saale", "Naumburg (Saale)", "place=town", 45);
  const hesse = at("hesse", "Naumburg", "place=town", 223);
  expect(await meant("Naumburg", [hesse, saale])).toBe("saale");
  expect(await meant("Naumburg", [hesse, { ...saale, lngLat: [10, 51] }])).toBe("hesse");
  // the quarter in view, before a town of its name far away, but not before a city
  const sea = at("sea", "Neustadt", "place=town", 393);
  const quarter = at("quarter", "Neustadt", "place=suburb", 3);
  expect(await meant("Neustadt", [sea, quarter])).toBe("quarter");
  expect(await meant("Neustadt", [{ ...sea, category: "place=city" }, quarter])).toBe("sea");
  const staufen = at("staufen", "Staufen im Breisgau", "place=suburb", 15);
  expect(await meant("Staufen", [at("ch", "Staufen", "place=village", 90), staufen])).toBe(
    "staufen",
  );
  const main = at("main", "Frankfurt am Main", "place=city", 30);
  expect(await meant("Frankfurt", [main])).toBe("main");
  const canton = at("canton", "Freiburg", "place=state", 474);
  const breisgau = at("breisgau", "Freiburg im Breisgau", "place=city", 330);
  expect(await meant("Freiburg", [canton, breisgau])).toBeUndefined();
  // and the village near here, before a municipality of its name
  expect(
    await meant("Brunnen", [
      at("bavaria", "Brunnen", "boundary=administrative", 287, known),
      at("lake", "Brunnen", "place=village", 23, known),
    ]),
  ).toBe("lake");
  // folded words, and names with dots
  expect(await meant("Barfüßer", [at("1", "Barfüßer", "amenity=restaurant", 1)])).toBe("1");
  expect(await meant("Kornhäusle", [at("1", "Kornhäusle", "amenity=restaurant", 1)])).toBe("1");
  // no airfield, but the airport if it is asked for
  const field = at("field", "Göppingen", "aeroway=aerodrome", 40, known);
  const place = at("place", "Göppingen", "place=town", 42);
  expect(await meant("Göppingen", [field, place])).toBe("place");
  expect(
    await meant("Flughafen Bern", [at("1", "Flughafen Bern", "aeroway=aerodrome", 90, known)]),
  ).toBe("1");
  // the lake, not a village of its name farther away
  const lake = at("lake", "Bodensee", "water=lake", 96, known);
  expect(await meant("Bodensee", [at("v", "Bodensee", "place=village", 356), lake])).toBe("lake");
  // the castle, not its bus stop
  const stop = at("stop", "Schloss", "highway=bus_stop", 1);
  expect(
    await meant("Schloss", [stop, at("castle", "Heidelberger Schloss", "historic=castle", 1)]),
  ).toBe("castle");
  // names a town has besides, and what is only like one
  const pressburg = at("bratislava", "Bratislava", "place=city", 80, { kind: "city" });
  expect(await meant("Pressburg", [pressburg, at("1", "Pressburg", "building=yes", 200)])).toBe(
    "bratislava",
  );
  const bosch = at("bosch", "'s-Hertogenbosch", "place=city", 80, { kind: "city" });
  expect(
    await meant("Den Bosch", [at("uyt", "Uyt den Bosch", "building=commercial", 17), bosch]),
  ).toBeUndefined();
  expect(await meant("Munich", [at("1", "München", "place=city", 120)], true)).toBe("1");
  expect(await meant("fancy", [at("1", "Nancy", "place=city", 300)])).toBeUndefined();
  expect(await meant("Donau", [at("1", "Donauwörth", "place=town", 68)])).toBeUndefined();
  // a canal is an address, a river isn't
  expect(await meant("Prinsengracht", [at("1", "Prinsengracht", "waterway=canal", 1)])).toBe("1");
  const river = at("river", "Donau", "waterway=river", 9);
  expect(
    await meant("Donau", [river, at("1", "Donau-Lounge", "amenity=restaurant", 1)]),
  ).toBeUndefined();
  expect(await meant("Donau", [river, at("1", "Donau", "amenity=fast_food", 1)])).toBeUndefined();
});
