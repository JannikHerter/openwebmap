import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FuelResponse } from "@openwebmap/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateComplaint } from "../src/fuel/complaints.ts";
import {
  type FeedStation,
  FUEL_FEEDS,
  type FuelFeed,
  parseFrance,
  parseItaly,
  parsePortugal,
  parseSpain,
} from "../src/fuel/feeds.ts";
import { joinStations, parseFuelPrices, parsePetrolStations } from "../src/fuel/mtsk.ts";
import { localDay, parseStatbel, parseStatec, statbelDay } from "../src/fuel/official.ts";
import { PackedStations } from "../src/fuel/packed.ts";
import { FuelStore } from "../src/fuel/store.ts";
import { NoteLimiter } from "../src/notes.ts";
import { createApp } from "../src/server.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const read = (name: string) => readFileSync(join(fixtures, name), "utf8");
// trimmed real answers: Statbel's daily rates (CC BY 4.0), STATEC's LUSTAT tables (CC0)
const statbel = JSON.parse(read("statbel-fuel.json"));
const statec = ["statec-fuel-e5301.csv", "statec-fuel-e5302.csv", "statec-fuel-e5305.csv"].map(
  read,
);

describe("official maximum prices", () => {
  it("reads Statbel's days", () => {
    expect(statbelDay("05DEC26")).toBe("2026-12-05");
    expect(statbelDay("31JAN27")).toBe("2027-01-31");
    expect(statbelDay("5DEC26")).toBeUndefined();
  });

  it("takes Belgium's caps that apply today (FPS list 2026/234 from 5 Dec)", () => {
    expect(parseStatbel(statbel, "2026-12-06")).toEqual({
      country: "be",
      validFrom: "2026-12-05",
      source: "statbel",
      prices: { e5: 1.84, e10: 1.825, super98: 1.878, diesel: 2.223, lpg: 1.003 },
    });
  });

  it("doesn't show tomorrow's Belgian caps today", () => {
    expect(parseStatbel(statbel, "2026-12-04")?.prices.e10).toBe(1.782);
    expect(parseStatbel(statbel, "2026-12-03")).toBeUndefined();
  });

  it("takes each Luxembourg fuel's newest cap (Guichet.lu: from 4 Dec 2026)", () => {
    expect(parseStatec(statec, "2026-12-06")).toEqual({
      country: "lu",
      validFrom: "2026-12-04",
      source: "statec",
      prices: { super98: 1.698, e10: 1.604, diesel: 1.831, lpg: 0.877 },
    });
    // the day before, the earlier caps
    expect(parseStatec(statec, "2026-12-03")?.prices).toMatchObject({ e10: 1.559, lpg: 0.877 });
  });

  it("ignores answers that aren't SDMX CSV", () => {
    expect(parseStatec(["<html>maintenance</html>"], "2026-12-06")).toBeUndefined();
  });

  it("knows the day in Brussels", () => {
    expect(localDay(new Date("2026-12-05T23:30:00Z"))).toBe("2026-12-06");
    expect(localDay(new Date("2026-12-05T22:30:00Z"))).toBe("2026-12-05");
  });
});

describe("MTS-K", () => {
  const stations = parsePetrolStations(read("mtsk-stations.xml"));
  const prices = parseFuelPrices(read("mtsk-prices.xml"));

  it("reads stations with a position", () => {
    expect(stations).toHaveLength(4);
    expect(stations[0]).toEqual({
      id: "0e2a1c3b-0000-4000-8000-000000000001",
      name: "Esso Gneisenaustraße",
      brand: "ESSO",
      address: "Gneisenaustraße 106, 10961 Berlin",
      lngLat: [13.39012, 52.49287],
    });
    expect(stations[3]).not.toHaveProperty("brand");
  });

  it("reads prices unchanged, with the newest time of change", () => {
    expect(prices[0]).toEqual({
      id: "0e2a1c3b-0000-4000-8000-000000000001",
      prices: { e5: 1.789, e10: 1.729, diesel: 1.659 },
      updated: "2026-12-06T07:41:00.000Z",
    });
    // dateOfPrice is optional
    expect(prices[1]).not.toHaveProperty("updated");
    // a station that sells only diesel
    expect(prices[3]?.prices).toEqual({ diesel: 1.599 });
  });

  it("reads the data model's own example", () => {
    const xml = `<d2LogicalModel xmlns="http://mtskInformation/schema/01-01-00"><payloadPublication>
      <petrolStationInformation>
        <petrolStationReference targetClass="PetrolStation" id="69C7386C-F20D-4872-96A6-B30DE28C852D" version="5"/>
        <fuelPriceE5><price>1.609</price></fuelPriceE5>
      </petrolStationInformation></payloadPublication></d2LogicalModel>`;
    expect(parseFuelPrices(xml)).toEqual([
      { id: "69c7386c-f20d-4872-96a6-b30de28c852d", prices: { e5: 1.609 } },
    ]);
  });

  it("joins prices to master data, dropping prices of unknown stations", () => {
    const joined = joinStations(stations, prices, "example");
    expect(joined.map((s) => s.id)).toEqual([
      "mtsk:0e2a1c3b-0000-4000-8000-000000000001",
      "mtsk:0e2a1c3b-0000-4000-8000-000000000002",
      "mtsk:0e2a1c3b-0000-4000-8000-000000000003",
      "mtsk:0e2a1c3b-0000-4000-8000-000000000004",
    ]);
    expect(joined[2]).toMatchObject({
      name: "Aral Tankstelle",
      brand: "ARAL",
      address: "Dudenstraße 19-21, 10965 Berlin",
      prices: { e5: 1.819, e10: 1.759, diesel: 1.689 },
      source: "example",
    });
  });
});

describe("FuelStore and /v1/fuel", () => {
  const answers: Record<string, string> = {
    bestat: JSON.stringify(statbel),
    DF_E5301: statec[0] as string,
    DF_E5302: statec[1] as string,
    DF_E5305: statec[2] as string,
  };
  const fakeFetch = (async (url: string) => {
    const key = Object.keys(answers).find((k) => url.includes(k));
    return key ? new Response(answers[key]) : new Response("", { status: 404 });
  }) as unknown as typeof fetch;

  it("answers stations in the box and both countries' caps", async () => {
    const store = new FuelStore("test", fakeFetch);
    await store.refreshBelgium();
    await store.refreshLuxembourg();
    expect(store.loadExample(fixtures)).toBe(4);
    const res = store.inBbox(13.385, 52.49, 13.395, 52.495);
    expect(res.stations.map((s) => s.name)).toEqual(["Esso Gneisenaustraße"]);
    // run on any day: the fixtures' newest caps are from December 2026
    expect(store.maxPrices("2026-12-06").map((m) => [m.country, m.validFrom])).toEqual([
      ["be", "2026-12-05"],
      ["lu", "2026-12-04"],
    ]);
  });

  it("keeps the last caps when a refresh fails", async () => {
    const store = new FuelStore("test", fakeFetch);
    await store.refreshBelgium();
    answers.bestat = "{}";
    await expect(store.refreshBelgium()).rejects.toThrow(/no pump prices/);
    expect(store.maxPrices("2026-12-06")[0]?.prices.e10).toBe(1.825);
    answers.bestat = JSON.stringify(statbel);
  });

  it("asks LUSTAT in a language: it answers Node's default with HTTP 500", async () => {
    const asked: unknown[] = [];
    const store = new FuelStore("test", (async (url: string, init: RequestInit) => {
      asked.push(new Headers(init.headers).get("accept-language"));
      return fakeFetch(url);
    }) as typeof fetch);
    await store.refreshLuxembourg();
    expect(asked).toEqual(["en", "en", "en"]);
  });

  it("keeps a Luxembourg table's last answer when it fails (LUSTAT's HTTP 500)", async () => {
    const store = new FuelStore("test", fakeFetch);
    await store.refreshLuxembourg();
    const lpg = answers.DF_E5305 as string;
    answers.DF_E5305 = "";
    await expect(store.refreshLuxembourg()).rejects.toThrow(/DF_E5305/);
    expect(store.maxPrices("2026-12-06")[0]?.prices).toMatchObject({ e10: 1.604, lpg: 0.877 });
    answers.DF_E5305 = lpg;
  });

  it("checks the bbox", async () => {
    const app = createApp({
      images: {} as never,
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fuel: { inBbox: () => ({ stations: [], max: [] }), sourceOf: () => undefined },
    } as never);
    expect((await app.request("/v1/fuel")).status).toBe(400);
    expect((await app.request("/v1/fuel?bbox=5,50,7,52")).status).toBe(400);
    const ok = await app.request("/v1/fuel?bbox=13.38,52.48,13.40,52.50");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ stations: [], max: [] });
  });
});

// trimmed real files of 22, 23 and 25 December 2026 (Licence Ouverte 2.0, IODL 2.0, DGEG's terms,
// Spain's CC BY 4.0)
describe("open station prices", () => {
  const france = readFileSync(join(fixtures, "fuel-fr.xml"), "latin1");
  const italy = [read("fuel-it-stations.csv"), read("fuel-it-prices.csv")] as const;
  const portugal = JSON.parse(read("fuel-pt.json"));
  const at = (iso: string) => Date.parse(`${iso}:00Z`);

  it("reads France's stations: no names, each fuel with its own time", () => {
    const stations = [...parseFrance(france)];
    expect(stations).toHaveLength(4);
    expect(stations[0]).toEqual({
      id: "89100001",
      name: "",
      address: "84 ROUTE DE MAILLOT, 89100 SENS",
      lngLat: [3.304, 48.18763],
      prices: { diesel: 1.899, e85: 0.869, e10: 1.889, super98: 1.949 },
      times: {
        diesel: at("2026-12-18T10:08"),
        e85: at("2026-11-10T09:49"),
        e10: at("2026-12-17T09:34"),
        super98: at("2026-12-17T09:34"),
      },
    });
    // a position with decimals, accents in ISO-8859-1
    expect(stations[1]).toMatchObject({
      address: "75 Avenue Forêt de Bord, 27340 Les Damps",
      lngLat: [1.165554, 49.301637],
    });
    // a station that reports no prices
    expect(stations[2]?.prices).toEqual({});
    expect(stations[3]?.prices).toMatchObject({ e5: 1.921, lpg: 1.034 });
  });

  it("reads Italy's plain fuels, self-service before the price with service", () => {
    const stations = [...parseItaly(...italy)];
    expect(stations[0]).toEqual({
      id: "43147",
      name: "Agip Eni",
      brand: "Agip Eni",
      address: "VIA CARLO MARX S.N.C. 92020, PALMA DI MONTECHIARO (AG)",
      lngLat: [13.753343224525452, 37.192659795712224],
      prices: { e5: 1.87, diesel: 2.13, lpg: 0.807 },
      times: {
        e5: at("2026-12-20T07:22"),
        diesel: at("2026-12-20T07:22"),
        lpg: at("2026-12-20T07:22"),
      },
      served: ["lpg"],
    });
    // a "|" in the name, and no brand ("Pompe Bianche")
    expect(stations[1]).toMatchObject({
      name: "STOIL SIMPLE",
      address: "STR. PROV.LE 82 SPINETTA SALE 15122, ALESSANDRIA (AL)",
      lngLat: [8.701209425926208, 44.91646597782148],
      prices: { lpg: 0.799 },
    });
    expect(stations[1]).not.toHaveProperty("brand");
    expect(stations[2]?.served).toEqual(["e5", "diesel"]);
  });

  it("takes the self-service price whichever row comes first", () => {
    const [head = "", columns = "", ...rows] = italy[1].trim().split("\n");
    const turned = [head, columns, ...rows.reverse()].join("\n");
    expect([...parseItaly(italy[0], turned)][0]?.prices).toMatchObject({ e5: 1.87, diesel: 2.13 });
  });

  it("reads Portugal's rows into stations", () => {
    const stations = parsePortugal(portugal);
    expect(stations.map((s) => s.name)).toEqual(["COPREL", "Petrogravo", "Barreirinho - Sátão"]);
    expect(stations[1]).toEqual({
      id: "71804",
      name: "Petrogravo",
      brand: "REPSOL",
      address: "Paredes de Gravo, 3680-174 Paredes de Gravo",
      lngLat: [-8.245872, 40.7019],
      prices: { lpg: 1.119, e5: 1.899, diesel: 1.989, super98: 2.109 },
      times: {
        lpg: at("2026-12-21T18:10"),
        e5: at("2026-12-21T18:10"),
        diesel: at("2026-12-21T18:10"),
        super98: at("2026-12-21T18:10"),
      },
    });
    // "Genérico" is no brand
    expect(stations[2]).not.toHaveProperty("brand");
    expect(parsePortugal({})).toEqual([]);
  });

  it("reads Spain's rows, all with the time of the file", () => {
    const spain = JSON.parse(read("fuel-es.json"));
    const stations = [...parseSpain(spain)];
    // the one at 0, 0 is left out
    expect(stations.map((s) => s.name)).toEqual([
      "",
      "REPSOL",
      "",
      "SHELL AGAETE",
      "NATURGY ES GNV ALBACETE",
    ]);
    const time = at("2026-12-25T09:09");
    expect(stations[1]).toEqual({
      id: "11087",
      name: "REPSOL",
      brand: "REPSOL",
      address: "AUTOVIA A-31 KM. 69, 02007 ALBACETE",
      lngLat: [-1.891361, 39.031528],
      // not the dearer "Gasoleo Premium"
      prices: { e5: 1.499, super98: 1.629, diesel: 1.729, lpg: 1.165 },
      times: { e5: time, super98: time, diesel: time, lpg: time },
    });
    // "Nº 10.935" and "(SIN RÓTULO)" are no brands
    expect(stations[0]).not.toHaveProperty("brand");
    expect(stations[2]).not.toHaveProperty("brand");
    // natural gas only: nothing we show
    expect(stations[4]?.prices).toEqual({});
    expect([...parseSpain({})]).toEqual([]);
    expect([...parseSpain({ ...spain, Fecha: "" })]).toEqual([]);
  });

  it("answers from the packed form, with the station's clock", () => {
    const packed = new PackedStations(
      { id: "fr", country: "fr", timeZone: "Europe/Paris" },
      parseFrance(france),
    );
    // the one without prices is left out
    expect(packed.count).toBe(3);
    const now = Date.parse("2026-12-23T16:00:00Z");
    expect(packed.inBbox(3.3, 48.1, 3.4, 48.2, now)).toEqual([
      {
        id: "fuel:fr:89100001",
        name: "",
        address: "84 ROUTE DE MAILLOT, 89100 SENS",
        lngLat: [3.304, 48.18763],
        country: "fr",
        prices: { diesel: 1.899, e85: 0.869, e10: 1.889, super98: 1.949 },
        updated: "2026-12-18T10:08+01:00",
        times: {
          e85: "2026-11-10T09:49+01:00",
          e10: "2026-12-17T09:34+01:00",
          super98: "2026-12-17T09:34+01:00",
        },
        source: "fr",
      },
    ]);
    // a price older than 60 days isn't shown (Les Damps' E85, from 7 October)
    expect(packed.inBbox(1.1, 49.3, 1.2, 49.4, now)[0]?.prices).toEqual({
      diesel: 1.849,
      e10: 1.859,
      super98: 1.999,
    });
    // … and a station without a newer one not at all
    expect(packed.inBbox(1.1, 49.3, 1.2, 49.4, now + 100 * 86_400_000)).toEqual([]);
  });

  it("knows the offset right around a change of the clocks", () => {
    const station = (time: string): FeedStation => ({
      id: time,
      name: "x",
      lngLat: [0, 0],
      prices: { e5: 1.8 },
      times: { e5: at(time) },
    });
    const updated = (timeZone: string, time: string) =>
      new PackedStations({ id: "x", country: "x", timeZone }, [station(time)]).inBbox(
        -1,
        -1,
        1,
        1,
        at(time),
      )[0]?.updated;
    // summer time began at 2:00 on 29 March 2026 in Rome, at 1:00 in Lisbon
    expect(updated("Europe/Rome", "2026-03-29T01:30")).toBe("2026-03-29T01:30+01:00");
    expect(updated("Europe/Rome", "2026-03-29T03:30")).toBe("2026-03-29T03:30+02:00");
    expect(updated("Europe/Lisbon", "2026-03-29T00:30")).toBe("2026-03-29T00:30+00:00");
    expect(updated("Europe/Lisbon", "2026-03-29T02:30")).toBe("2026-03-29T02:30+01:00");
  });

  const feed: FuelFeed = {
    ...(FUEL_FEEDS.find((f) => f.id === "pt") as FuelFeed),
    urls: ["https://example.org/pt"],
  };
  const now = Date.parse("2026-12-23T16:00:00Z");
  const box = [-8.3, 40.7, -8.2, 40.8] as const;

  // old prices aren't shown: it stays the day of the files
  beforeEach(() => void vi.useFakeTimers({ now, toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("loads a country only while it is served, and asks no more often than its interval", async () => {
    let served: string[] = [];
    let asked = 0;
    let body = JSON.stringify(portugal);
    const log: string[] = [];
    const store = new FuelStore(
      "test",
      (async () => {
        asked++;
        return new Response(body);
      }) as unknown as typeof fetch,
      () => served,
      [feed],
    );
    const refresh = (after: number) => store.refreshFeeds((msg) => log.push(msg), now + after);
    await refresh(0);
    expect(asked).toBe(0);
    served = ["de", "pt"];
    await refresh(0);
    await refresh(feed.everyMs - 1);
    expect(asked).toBe(1);
    // an answer that isn't the data keeps the prices, and is asked again after ten minutes
    body = "<html>manutenção</html>";
    await refresh(feed.everyMs);
    body = "{}";
    await refresh(feed.everyMs + 10 * 60_000);
    expect(asked).toBe(3);
    expect(log.slice(-2).every((msg) => msg.startsWith("fuel pt failed"))).toBe(true);
    expect(store.inBbox(...box, true).stations).toHaveLength(1);
    served = ["de"];
    await refresh(feed.everyMs);
    expect(store.inBbox(...box, true)).toMatchObject({ stations: [], sources: {} });
  });

  it("sends them with their publisher, only to a client that credits it", async () => {
    const store = new FuelStore(
      "test",
      (async () => Response.json(portugal)) as unknown as typeof fetch,
      () => ["pt"],
      [feed],
    );
    await store.refreshFeeds(() => {}, now);
    const app = createApp({
      images: {} as never,
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fuel: store,
    } as never);
    const ask = async (query: string) =>
      (await (await app.request(`/v1/fuel?bbox=${box.join(",")}${query}`)).json()) as FuelResponse;
    // an app from before would credit MTS-K for them
    expect(await ask("")).toEqual({ stations: [], max: [] });
    const answer = await ask("&credits=1");
    expect(answer.stations.map((s) => s.id)).toEqual(["fuel:pt:71804"]);
    expect(answer.sources?.pt).toMatchObject({
      name: "Direção-Geral de Energia e Geologia (DGEG)",
      names: { diesel: "Gasóleo simples" },
    });
    // reports of wrong data are MTS-K's: not about these
    expect(store.sourceOf("fuel:pt:71804")).toBeUndefined();
  });
});

describe("wrong data reports", () => {
  const station = "mtsk:0e2a1c3b-0000-4000-8000-000000000001";
  const known = (id: string) => id === station;

  it("takes what MTS-K's complaint model carries, for stations we show", () => {
    expect(validateComplaint({ station, type: "wrongPriceE10", price: 1.7491 }, known)).toEqual({
      station,
      type: "wrongPriceE10",
      price: 1.749,
    });
    expect(
      validateComplaint(
        { station, type: "wrongPetrolStationName", text: "  Esso\n Mehringdamm " },
        known,
      ),
    ).toEqual({ station, type: "wrongPetrolStationName", text: "Esso Mehringdamm" });
    expect(
      validateComplaint({ station: "mtsk:other", type: "wrongPriceE5", price: 1.7 }, known),
    ).toBe("unknown station");
    expect(validateComplaint({ station, type: "wrongPriceE5", price: 17 }, known)).toMatch(/price/);
    expect(validateComplaint({ station, type: "wrongPriceE5", text: "1.70" }, known)).toMatch(
      /price/,
    );
    expect(
      validateComplaint({ station, type: "wrongPetrolStationPlace", text: " " }, known),
    ).toMatch(/text/);
    expect(validateComplaint({ station, type: "wrongStatusOpen" }, known)).toBe("unknown type");
  });

  it("keeps a report, from our own pages only", async () => {
    const added: unknown[] = [];
    const app = createApp({
      images: {} as never,
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fuel: {
        inBbox: () => ({ stations: [], max: [] }),
        sourceOf: (id: string) => (known(id) ? "example" : undefined),
      },
      fuelComplaints: {
        log: {
          add: async (c: unknown, source: string) => void added.push({ ...(c as object), source }),
        },
        limiter: new NoteLimiter(1, 10),
      },
    } as never);
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      app.request("/v1/fuel/complaints", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const report = { station, type: "wrongPriceDiesel", price: 1.659 };
    expect((await post(report, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ ...report, station: "mtsk:x" })).status).toBe(400);
    expect((await post(report)).status).toBe(200);
    // reports about the example are marked as such: never sent to MTS-K
    expect(added).toEqual([{ ...report, source: "example" }]);
    expect((await post(report)).status).toBe(429);
  });
});
