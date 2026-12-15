import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  datexPrice,
  ECOMOVEMENT_URL,
  EcoMovementFeed,
  type EcoMovementPage,
  nextPage,
  parseEcoMovement,
  type RawPrice,
  type RawRate,
} from "../src/charging/ecomovement.ts";
import { ChargingStore } from "../src/charging/store.ts";

// trimmed from the real API's first page (CC BY 4.0, Eco-Movement)
const page = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "ecomovement-locations.json"), "utf8"),
) as EcoMovementPage;

describe("Belgian charge points (Eco-Movement, DATEX II)", () => {
  const locations = parseEcoMovement(page);
  const byId = (id: string) => locations.find((l) => l.id === `ecomovement:${id}`);

  it("reads sites with their plugs, power, address and ad-hoc price (VAT added)", () => {
    expect(locations).toHaveLength(7);
    expect(byId("Eneco-407290C2-E662-4221-B557-6A556BE0BE69")).toEqual({
      id: "ecomovement:Eneco-407290C2-E662-4221-B557-6A556BE0BE69",
      lngLat: [3.323152, 50.863233],
      name: "Eneco eMobility Albert Heijn - Harelbeke BE",
      operator: "Eneco",
      address: "Gentsesteenweg 79, 8530 Harelbeke",
      source: "ecomovement",
      // two 150 kW CCS charge points (the station's 300 kW is their sum); €0.62 net + 21 %
      connectors: [
        { plug: "ccs", powerKw: 150, dc: true, total: 2, price: { currency: "EUR", kWh: 0.75 } },
      ],
    });
  });

  it("has no live state: the snapshot's states aren't read", () => {
    expect(locations.every((l) => l.connectors.every((c) => c.available === undefined))).toBe(true);
    expect(locations.every((l) => l.updated === undefined)).toBe(true);
  });

  it("drops a name that is only the operator and the address", () => {
    // "Eneco eMobility HOOGSTRAAT 24 C, 8554 SINT-DENIJS, België"
    expect(byId("Eneco-9E733663-969D-4A1B-A690-47941E26BFBC")?.name).toBeUndefined();
    expect(byId("Eneco-76D16BDB-26B7-4002-A9EE-38391A1739E9")?.name).toBeUndefined();
  });

  it("writes Belgian postcodes with four digits", () => {
    expect(byId("Shell Recharge-5334")?.address).toBe("Avenue Wilson 510, 7012 Jemappes");
  });

  it("leaves a blocking fee out of the price, keeps a session fee, and a per-minute 0", () => {
    // ChargePoint: €0.70/kWh, €1 an hour after the first hour (left out)
    expect(byId("ChargePoint-BECPIL7402315")?.connectors[0]?.price).toEqual({
      currency: "EUR",
      kWh: 0.85,
    });
    // Eneco Plopsaland: €0.50/kWh and €0.83 per session, both in group 0
    expect(byId("Eneco-20221870-022B-444B-8B4F-D2208B31035E")?.connectors[0]?.price).toEqual({
      currency: "EUR",
      kWh: 0.61,
      session: 1,
    });
    // Shell: "€0.00 per minute" says nothing
    expect(byId("Shell Recharge-5334")?.connectors[0]?.price).toEqual({
      currency: "EUR",
      kWh: 0.56,
    });
  });

  it("prices: two energy prices give a range, a net price without VAT rate none", () => {
    const rate = (energyPrice: RawPrice[]): RawRate[] => [
      { ratePolicy: { value: "adHoc" }, applicableCurrency: ["EUR"], energyPrice },
    ];
    const kwh = (value: number, priceGroupIndex = 0, extra: Partial<RawPrice> = {}): RawPrice => ({
      priceGroupIndex,
      priceType: { value: "pricePerKWh" },
      value,
      taxIncluded: false,
      taxRate: 21,
      ...extra,
    });
    expect(datexPrice(rate([kwh(0.5), kwh(0.6, 1)]))).toEqual({
      currency: "EUR",
      kWh: 0.61,
      kWhMax: 0.73,
    });
    expect(datexPrice(rate([kwh(0.5, 0, { taxRate: undefined })]))).toBeUndefined();
    expect(datexPrice(rate([kwh(0.5, 0, { taxIncluded: true })]))).toEqual({
      currency: "EUR",
      kWh: 0.5,
    });
    // a time fee that rounds to €0.00 per minute would read as free: no price
    expect(
      datexPrice(
        rate([
          kwh(0.5),
          {
            priceGroupIndex: 1,
            priceType: { value: "pricePerMinute" },
            value: 0.003,
            taxIncluded: true,
          },
        ]),
      ),
    ).toBeUndefined();
    // contract prices aren't ad hoc
    expect(
      datexPrice([
        { ratePolicy: { value: "contract" }, applicableCurrency: ["EUR"], energyPrice: [kwh(0.3)] },
      ]),
    ).toBeUndefined();
  });

  it("follows the next page only on Eco-Movement's API", () => {
    expect(nextPage(`<${ECOMOVEMENT_URL}?limit=1000&offset=1000>; rel="next"`)).toBe(
      `${ECOMOVEMENT_URL}?limit=1000&offset=1000`,
    );
    expect(nextPage('<https://example.org/x>; rel="next"')).toBeUndefined();
    expect(nextPage(null)).toBeUndefined();
  });
});

describe("EcoMovementFeed", () => {
  const body = JSON.stringify(page);
  const fakeFetch = (pages: number, failAt?: number) => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const impl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, auth: new Headers(init?.headers).get("authorization") });
      const n = calls.length;
      if (n === failAt) return new Response("no", { status: 500 });
      const headers = new Headers({ "content-type": "application/json" });
      if (n < pages)
        headers.set("link", `<${ECOMOVEMENT_URL}?limit=1000&offset=${n * 1000}>; rel="next"`);
      return new Response(body, { headers });
    }) as typeof fetch;
    return { impl, calls };
  };

  it("walks all pages with the token and hands the store the whole country", async () => {
    const store = new ChargingStore("test", fetch);
    const { impl, calls } = fakeFetch(3);
    const feed = new EcoMovementFeed(store, "secret", "test", impl, undefined, 0);
    await feed.refresh();
    expect(calls.map((c) => c.url)).toEqual([
      `${ECOMOVEMENT_URL}?limit=1000`,
      `${ECOMOVEMENT_URL}?limit=1000&offset=1000`,
      `${ECOMOVEMENT_URL}?limit=1000&offset=2000`,
    ]);
    expect(calls.every((c) => c.auth === "Bearer secret")).toBe(true);
    // the fixture three times (the same ids: the store holds them as they come)
    expect(feed.count).toBe(21);
    const box = store.inBbox(3.3, 50.85, 3.35, 50.87);
    expect(box.locations.map((l) => l.id)).toContain(
      "ecomovement:Eneco-407290C2-E662-4221-B557-6A556BE0BE69",
    );
    expect(box.fetched.ecomovement).toBeDefined();
  });

  it("keeps the last walk when one fails halfway, and a restart reads it back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-ecomovement-"));
    try {
      const store = new ChargingStore("test", fetch);
      await new EcoMovementFeed(store, "t", "test", fakeFetch(1).impl, dir, 0).refresh();
      const failing = new EcoMovementFeed(store, "t", "test", fakeFetch(3, 2).impl, dir, 0);
      await expect(failing.refresh()).rejects.toThrow("page 2: HTTP 500");
      expect(store.inBbox(2, 50, 5, 52).locations).toHaveLength(7);

      const restarted = new ChargingStore("test", fetch);
      const feed = new EcoMovementFeed(restarted, "t", "test", fakeFetch(1).impl, dir, 0);
      expect(feed.loadCached()).toBe(true);
      expect(restarted.inBbox(2, 50, 5, 52).locations).toHaveLength(7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
