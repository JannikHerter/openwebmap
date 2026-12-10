import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateComplaint } from "../src/fuel/complaints.ts";
import { joinStations, parseFuelPrices, parsePetrolStations } from "../src/fuel/mtsk.ts";
import { localDay, parseStatbel, parseStatec, statbelDay } from "../src/fuel/official.ts";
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
