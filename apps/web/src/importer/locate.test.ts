import { describe, expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import type { ImportItem } from "./item.ts";
import { canLocate, houseAt, locate, placeNamed } from "./locate.ts";

const HINT: LngLat = [6.5, 50.5];
/** A place so many metres north of the hint. */
const at = (metres: number, name: string, more: Partial<Place> = {}): Place => ({
  id: `${name}${metres}`,
  name,
  lngLat: [6.5, 50.5 + metres / 111_195],
  category: "amenity=cafe",
  ...more,
});

describe("the place of a name near a Google link's cell", () => {
  it("is the only one of that name nearby, however its words are ordered", () => {
    const cafe = at(800, "Café Beispiel");
    expect(placeNamed("Cafe Beispiel", HINT, [at(10, "Beispielhaus"), cafe])).toBe(cafe);
    expect(placeNamed("Beispiel Café", HINT, [cafe])).toBe(cafe);
    expect(placeNamed("Beispiel", HINT, [cafe])).toBeUndefined();
    expect(placeNamed("Café Beispiel Zwei", HINT, [cafe])).toBeUndefined();
    const inTown = at(100, "Volksgarten", { address: "50001 Beispielstadt, Germany" });
    expect(placeNamed("Volksgarten Beispielstadt", HINT, [inTown])).toBe(inTown);
    const translated = at(100, "Example Castle", { localName: "Schloss Muster" });
    expect(placeNamed("Schloss Muster", HINT, [translated])).toBe(translated);
  });

  it("is far away only if it is a well-known one, or a town around the hint", () => {
    const wikidata = { tags: { wikidata: "Q1" } };
    expect(placeNamed("Tower", HINT, [at(3400, "Tower")])).toBeUndefined();
    const tower = at(3400, "Tower", wikidata);
    expect(placeNamed("Tower", HINT, [tower])).toBe(tower);
    expect(placeNamed("Tower", HINT, [at(6000, "Tower", wikidata)])).toBeUndefined();
    const town = at(9000, "Beispielstadt", { bbox: [6, 50, 7, 51] });
    expect(placeNamed("Beispielstadt", HINT, [town])).toBe(town);
    const branch = { tags: { brand: "Muster" } };
    expect(placeNamed("Muster", HINT, [at(500, "Muster", branch)])).toBeUndefined();
  });

  it("isn't guessed among several branches", () => {
    const near = at(50, "Bäcker Muster");
    expect(placeNamed("Bäcker Muster", HINT, [at(700, "Bäcker Muster"), near])).toBe(near);
    const close = at(250, "Bäcker Muster");
    expect(placeNamed("Bäcker Muster", HINT, [close, at(700, "Bäcker Muster")])).toBeUndefined();
    // the hint can be kilometres off, so one further away may just as well be meant
    const branches = [at(800, "Bäcker Muster"), at(2500, "Bäcker Muster")];
    expect(placeNamed("Bäcker Muster", HINT, branches)).toBeUndefined();
    expect(placeNamed("Bäcker Muster", HINT, branches.slice(0, 1))).toBe(branches[0]);
    const famous = at(900, "Bäcker Muster", { tags: { wikidata: "Q1" } });
    expect(placeNamed("Bäcker Muster", HINT, [famous, ...branches.slice(1)])).toBe(famous);
    const hotel = at(-700, "Central", { category: "tourism=hotel" });
    expect(placeNamed("Central", HINT, [at(600, "Central"), hotel])).toBeUndefined();
  });

  it("is the sight itself, not the stop, street or kiosk called after it", () => {
    const park = at(500, "Volksgarten", { category: "leisure=park" });
    const stop = at(100, "Volksgarten", { category: "highway=bus_stop" });
    const street = at(90, "Volksgarten", { category: "highway=residential" });
    const kiosk = at(400, "Volksgarten", { category: "shop=kiosk" });
    expect(placeNamed("Volksgarten", HINT, [street, stop, park, kiosk])).toBe(park);
    expect(placeNamed("Volksgarten", HINT, [stop])).toBe(stop);
  });

  it("keeps a short title uncertain when a landmark outranks an exact namesake", () => {
    const basilica = at(1200, "Basilica of the Holy Family", {
      localName: "Basílica de la Sagrada Família",
      category: "amenity=place_of_worship",
      tags: { wikidata: "Q1" },
    });
    const name = "Sagrada Família";
    const stop = at(1150, name, { category: "railway=station", tags: { wikidata: "Q2" } });
    const device = at(1151, name, {
      category: "emergency=defibrillator",
      tags: { wikidata: "Q2" },
    });
    expect(placeNamed(name, HINT, [basilica, stop, device])).toBeUndefined();

    const museum = at(200, "Louvre Museum", {
      category: "tourism=museum",
      tags: { wikidata: "Q3" },
    });
    const taxi = at(50, "Louvre", { category: "amenity=taxi" });
    expect(placeNamed("Louvre", HINT, [museum, taxi])).toBeUndefined();
    expect(placeNamed("Louvre", HINT, [taxi, museum])).toBe(taxi);
    expect(placeNamed("Louvre", HINT, [basilica, taxi])).toBe(taxi);
  });

  it("isn't guessed between a quarter and what it is called after", () => {
    const wikidata = { tags: { wikidata: "Q1" } };
    const quarter = at(100, "Volksgarten", { category: "place=quarter", ...wikidata });
    const stop = at(100, "Volksgarten", { category: "highway=bus_stop" });
    expect(placeNamed("Volksgarten", HINT, [quarter])).toBeUndefined();
    const area = at(100, "Volksgarten", { category: "boundary=statistical" });
    expect(placeNamed("Volksgarten", HINT, [area])).toBeUndefined();
    expect(placeNamed("Volksgarten", HINT, [quarter, stop])).toBeUndefined();
    const park = at(500, "Volksgarten", { category: "leisure=park", ...wikidata });
    expect(placeNamed("Volksgarten", HINT, [quarter, park])).toBeUndefined();
  });
});

it("finds a house only with its street, number and town", () => {
  const addr = {
    street: "Musterstraße",
    housenumber: "4",
    postcode: "50001",
    city: "Beispielstadt",
  };
  const house = at(0, "Musterstraße 4", { addr });
  const elsewhere = at(9, "Musterstraße 4", {
    addr: { ...addr, postcode: "9", city: "Wiener Ort" },
  });
  const address = "Musterstraße 4, 50001 Beispielstadt, Germany";
  expect(houseAt(address, [elsewhere, house])).toBe(house);
  expect(houseAt("Musterstraße 40, 50001 Beispielstadt", [house])).toBeUndefined();
  expect(houseAt("Musterstraße 4", [house])).toBeUndefined();
  // two towns of one name: the postcode says which, and without one it isn't guessed
  const namesake = at(9000, "Musterstraße 4", { addr: { ...addr, postcode: "60001" } });
  expect(houseAt(address, [namesake])).toBeUndefined();
  expect(houseAt(address, [namesake, house])).toBe(house);
  expect(houseAt("Musterstraße 4, Beispielstadt", [house])).toBe(house);
  expect(houseAt("Musterstraße 4, Beispielstadt", [house, namesake])).toBeUndefined();
  const year = at(0, "8", { addr: { ...addr, street: "Avenue du 8 Mai 1945" } });
  expect(houseAt("4 Avenue du 8 Mai 1945, Beispielstadt", [year])).toBe(year);
});

describe("looking up", () => {
  const item = (name: string, more: Partial<ImportItem> = {}): ImportItem => ({
    name,
    lngLat: HINT,
    approximate: true,
    extra: {},
    ...more,
  });
  const answer = (...places: Array<[name: string, lngLat: LngLat, props?: object]>) =>
    Response.json({
      features: places.map(([name, coordinates, props]) => ({
        geometry: { coordinates },
        properties: { name, osm_type: "N", osm_id: 1, ...props },
      })),
    });
  const run = async (items: ImportItem[], fetch: (url: URL) => Response | Promise<Response>) => {
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const at = new URL(url, "http://localhost");
      asked.push(at);
      return fetch(at);
    });
    const result = [...items];
    const done = locate(items, (i, found) => (result[i] = found), new AbortController().signal);
    const error = await done.then(
      () => undefined,
      (e: Error) => e,
    );
    vi.unstubAllGlobals();
    return { asked, result, error };
  };

  it("sends names, addresses and hints of places without a position, and nothing else", async () => {
    const items = [
      item("Exact", { approximate: false }),
      item("Only a name", { lngLat: undefined, approximate: false } as Partial<ImportItem>),
      item("Café Beispiel", { extra: { note: "secret", list: "Private" } }),
      item("Café Beispiel", { extra: { list: "Other" } }),
    ];
    expect(items.map(canLocate)).toEqual([false, false, true, true]);
    const { asked, result } = await run(items, () => answer(["Café Beispiel", [6.501, 50.5]]));
    expect(asked).toHaveLength(1);
    expect(asked[0]?.searchParams.get("q")).toBe("Café Beispiel");
    expect(asked[0]?.href).not.toMatch(/secret|Private/);
    expect(result[2]).toMatchObject({ found: { id: "N1" }, extra: { list: "Private" } });
    expect(result[2]?.approximate).toBeUndefined();
    expect(result[3]).toMatchObject({ found: { id: "N1" }, extra: { list: "Other" } });
    expect(result[0]).toBe(items[0]);
  });

  it("goes to the address when the index doesn't know the name", async () => {
    const address = "Musterstraße 4, 50001 Beispielstadt";
    const items = [{ name: "New shop", extra: { address } }];
    const { result } = await run(items, (url) =>
      url.searchParams.get("q") === address
        ? answer(["", [6.6, 50.6], { street: "Musterstraße", housenumber: "4", postcode: "50001" }])
        : answer(["Old shop", [6.6, 50.6]]),
    );
    expect(result).toEqual([{ name: "New shop", lngLat: [6.6, 50.6], extra: { address } }]);
  });

  it("gives up when the search can't be reached, and keeps what it found", async () => {
    const items = Array.from({ length: 40 }, (_, i) => item(`Place ${i}`));
    const { asked, result, error } = await run(items, (url) =>
      url.searchParams.get("q") === "Place 0"
        ? answer(["Place 0", HINT])
        : new Response("", { status: 503 }),
    );
    expect(error).toBeDefined();
    expect(asked.length).toBeLessThan(10);
    expect(result[0]?.found).toBeDefined();
    expect(result.slice(1)).toEqual(items.slice(1));
  });
});
