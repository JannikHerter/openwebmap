import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dutchAddress, parseBnetza, parseChargy, parseDotNl } from "../src/charging/parse.ts";
import { ChargingStore } from "../src/charging/store.ts";
import { createApp } from "../src/server.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

describe("charging feeds (real, trimmed samples)", () => {
  it("parses NDW DOT-NL locations with live availability per plug", () => {
    const locations = parseDotNl(JSON.parse(fixture("dotnl-locations.geojson")));
    expect(locations.length).toBe(4);
    const fast = locations.find((l) => l.connectors.some((c) => c.plug === "ccs"));
    expect(fast?.connectors.find((c) => c.plug === "ccs")).toMatchObject({ dc: true });
    for (const l of locations) {
      expect(l.id).toMatch(/^ndw:/);
      for (const c of l.connectors) {
        expect(c.total).toBeGreaterThan(0);
        expect(c.available).toBeLessThanOrEqual(c.total);
        expect(c.powerKw).toBeGreaterThan(0);
      }
    }
  });

  it("parses Chargy (LU) connectors and counts only AVAILABLE ones as free", () => {
    const locations = parseChargy(fixture("chargy.kml"));
    expect(locations.length).toBe(3);
    const ac = locations[0];
    expect(ac?.name).toContain("Esch-sur-Alzette");
    expect(ac?.connectors[0]).toMatchObject({ plug: "type2", powerKw: 22.1, dc: false, total: 4 });
    const superchargy = locations.find((l) => l.name?.startsWith("SuperChargy"));
    expect(superchargy?.connectors[0]).toMatchObject({ plug: "ccs", dc: true });
  });

  it("finds locations by bbox only for publishers the client credits", async () => {
    const store = new ChargingStore("test");
    store.set("chargy", parseChargy(fixture("chargy.kml")));
    const [lon, lat] = parseChargy(fixture("chargy.kml"))[0]?.lngLat ?? [0, 0];
    const res = store.inBbox(lon - 0.001, lat - 0.001, lon + 0.001, lat + 0.001);
    expect(res.locations).toHaveLength(1);
    expect(res.fetched.chargy).toBeDefined();
    const app = createApp({ userAgent: "test", images: {}, charging: store } as never);
    const url = `/v1/charging?bbox=${lon - 0.001},${lat - 0.001},${lon + 0.001},${lat + 0.001}`;
    expect(await (await app.request(url)).json()).toMatchObject({ locations: [] });
    expect(await (await app.request(`${url}&sources=ndw,chargy`)).json()).toEqual(res);
  });

  it("keeps the site nearest the search point when half the box hits the limit", () => {
    const store = new ChargingStore("test");
    store.set("ndw", [
      { source: "ndw", id: "middle", lngLat: [4.8, 52], connectors: [] },
      { source: "ndw", id: "edge", lngLat: [5, 52], connectors: [] },
    ]);
    const west = [4.6, 51.8, 5, 52.2] as const;
    expect(store.inBbox(...west, 1).locations[0]?.id).toBe("middle");
    expect(store.inBbox(...west, 1, 0, undefined, [5, 52]).locations[0]?.id).toBe("edge");
  });

  it("finds fast chargers along a line, nearest first", () => {
    const store = new ChargingStore("test");
    const at = (id: string, lngLat: [number, number], powerKw: number) => ({
      id,
      lngLat,
      source: "ndw" as const,
      connectors: [{ plug: "ccs" as const, powerKw, dc: true, total: 2 }],
    });
    store.set("ndw", [
      at("on", [5.5, 52.0005], 150), // ~55 m from the line
      at("near", [5.6, 52.01], 150), // ~1.1 km
      at("slow", [5.5, 52.0], 11), // too slow
      at("far", [5.7, 52.05], 150), // ~5.5 km
    ]);
    const line: Array<[number, number]> = [
      [5.4, 52.0],
      [5.8, 52.0],
    ];
    expect(store.along(line, 2000, 50).locations.map((l) => l.id)).toEqual(["on", "near"]);
    expect(store.along(line, 6000, 0).locations.map((l) => l.id)).toEqual([
      "slow",
      "on",
      "near",
      "far",
    ]);
  });

  it("uses the nearest pass on a loop and breaks ties by first cell visit, then feed order", () => {
    const store = new ChargingStore("test");
    const line: Array<[number, number]> = [
      [5.22, 52.005], // visit the eastern cell before the westbound segment covers both
      [5.22, 52.01],
      [5.02, 52.01],
      [5.02, 52.03],
      [5.22, 52.03],
    ];
    store.set("ndw", [
      { id: "turn", lngLat: [5.02, 52.01], source: "ndw", connectors: [] },
      { id: "end", lngLat: [5.22, 52.03], source: "ndw", connectors: [] },
      { id: "start", lngLat: [5.22, 52.005], source: "ndw", connectors: [] },
    ]);
    expect(store.along(line, 500, 0, 2).locations.map((l) => l.id)).toEqual(["end", "start"]);
  });

  it("does not scan the whole route for every charger", () => {
    const store = new ChargingStore("test");
    const line = Array.from({ length: 100 }, (_, i): [number, number] => [5 + i * 0.02, 52]);
    store.set(
      "ndw",
      line.map((lngLat, i) => ({ id: String(i), lngLat, source: "ndw", connectors: [] })),
    );
    using distances = vi.spyOn(Math, "hypot");
    expect(store.along(line, 2000).locations).toHaveLength(line.length);
    // A handful of nearby segments per charger, versus 10,000 distances for a full scan.
    expect(distances.mock.calls.length).toBeLessThan(10 * line.length);
  });

  it("keeps the last good download and loads it after a restart", async () => {
    const kml = fixture("chargy.kml");
    const dir = mkdtempSync(join(tmpdir(), "owm-charging-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const fakeFetch = (async () => new Response(kml, { status: 200 })) as unknown as typeof fetch;
    const feed = {
      source: "chargy" as const,
      url: "https://example.org/kml",
      parse: (b: Buffer) => parseChargy(b.toString("utf8")),
      everyS: 300,
    };
    await new ChargingStore("test", fakeFetch, dir).refresh(feed);
    const restarted = new ChargingStore("test", fakeFetch, dir);
    expect(restarted.loadCached(feed)).toBe(true);
    expect(restarted.inBbox(5, 49, 7, 51).locations.length).toBe(3);
  });
});

describe("BNetzA register", () => {
  it("reads locations, plugs and power from the CSV (Latin-1, decimal commas)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const text = new TextDecoder("latin1").decode(
      readFileSync(join(import.meta.dirname, "fixtures/bnetza-register.csv")),
    );
    const list = parseBnetza(text);
    expect(list.length).toBeGreaterThan(2);
    const first = list[0];
    expect(first?.id).toBe("bnetza:1010338");
    expect(first?.lngLat).toEqual([9.659075, 48.442398]);
    expect(first?.operator).toMatch(/Albwerk/);
    expect(first?.address).toBe("Am Berg 1, 72535 Heroldstatt");
    expect(first?.connectors).toEqual([{ plug: "type2", dc: false, powerKw: 22, total: 2 }]);
  });
});

describe("BNetzA register clean-up", () => {
  it("recognises private persons, not businesses", async () => {
    const { looksLikePerson } = await import("../src/charging/parse.ts");
    for (const p of ["Thomas Decker", "Anna-Lena Berg", "Ridwan Adesina", "Jan van Dijk"])
      expect(looksLikePerson(p), p).toBe(true);
    for (const b of [
      "EnBW mobility+ AG & Co. KG",
      "Stadtwerke München GmbH",
      "Pension Engel",
      "Autohaus Meier",
      "Albwerk",
    ])
      expect(looksLikePerson(b), b).toBe(false);
  });

  it("drops entries far from their postcode's other chargers", async () => {
    const { dropMisplaced } = await import("../src/charging/parse.ts");
    const at = (id: string, lon: number, lat: number) => ({
      id,
      lngLat: [lon, lat] as [number, number],
      connectors: [],
      source: "bnetza" as const,
      postcode: "71032",
    });
    const list = [
      at("a", 9.01, 48.68),
      at("b", 9.02, 48.69),
      at("c", 9.0, 48.67),
      at("d", 9.03, 48.68),
      at("e", 9.05, 48.7),
      at("sea", 7.364, 54.325),
    ];
    const kept = dropMisplaced(list);
    expect(kept.map((l) => l.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(kept[0]).not.toHaveProperty("postcode");
  });

  it("rejects a city-centre pin when the register places its address across town", () => {
    const sites = (district: string, lastNumber = "51") => {
      const row = (id: number, street: string, number: string, lat: number, lon: number) =>
        `${id};Netz AG;;In Betrieb;;;;;${street};${number};;50829;Köln;${district};;${lat};${lon};;;;;;;Typ 2;22`;
      return parseBnetza(
        [
          row(1, "Butzweilerstraße\u00a0", "49", 50.937531, 6.960279),
          row(2, "Butzweilerstraße", "49-49d", 50.983753, 6.899267),
          row(3, "Butzweilerstr.", "35-39", 50.98087, 6.897218),
          row(4, "Butzweiler Straße", lastNumber, 50.98455, 6.898305),
          row(5, "Butzweilerstraße", "255", 50.938, 6.961),
        ].join("\n"),
      ).map((l) => l.id);
    };
    expect(sites("Kreisfreie Stadt Köln")).toEqual([
      "bnetza:2",
      "bnetza:3",
      "bnetza:4",
      "bnetza:5",
    ]);
    // Repeated numbers aren't independent evidence. Villages can share a postcode and street names.
    expect(sites("Kreisfreie Stadt Köln", "49")).toContain("bnetza:1");
    expect(sites("Landkreis Beispiel")).toContain("bnetza:1");
  });
});

describe("BNetzA: one place per site", () => {
  it("merges the rows of one site and drops coordinates shared by many streets", async () => {
    const { mergeSameSite, dropStacked } = await import("../src/charging/parse.ts");
    const row = (id: string, address: string, lon = 6.95, name?: string) => ({
      id,
      lngLat: [lon, 50.94] as [number, number],
      connectors: [{ plug: "type2" as const, powerKw: 11, dc: false, total: 2 }],
      source: "bnetza" as const,
      operator: "Contipark",
      address,
      ...(name ? { name } : {}),
    });
    const merged = mergeSameSite([
      row("1", "Domstr. 1, 50668 Köln", 6.95, "Wallbox 1"),
      row("2", "Domstr. 1, 50668 Köln", 6.9501, "Wallbox 2"),
      row("3", "Ringstr. 9, 50668 Köln", 6.96),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.connectors[0]?.total).toBe(4);
    expect(merged[0]?.name).toBeUndefined();
    const stacked = dropStacked([
      row("a", "Alpha 1, Berlin", 13.4049),
      row("b", "Beta 2, Berlin", 13.4049),
      row("c", "Gamma 3, Berlin", 13.4049),
      row("d", "Delta 4, Berlin", 13.41),
    ]);
    expect(stacked.map((l) => l.id)).toEqual(["d"]);
  });
});

describe("dutchAddress", () => {
  it("puts the house number after the street", () => {
    expect(dutchAddress("11 Jan Luijkenstraat")).toBe("Jan Luijkenstraat 11");
    expect(dutchAddress("28a Johannes Vermeerstraat, Amsterdam")).toBe(
      "Johannes Vermeerstraat 28a, Amsterdam",
    );
    expect(dutchAddress("Paulus Potterstraat 2")).toBe("Paulus Potterstraat 2");
    expect(dutchAddress("1e Helmersstraat 5")).toBe("1e Helmersstraat 5");
    expect(dutchAddress("2e Hugo de Grootstraat")).toBe("2e Hugo de Grootstraat");
  });
});

describe("looksLikeId", () => {
  it("tells operator ids from names", async () => {
    const { looksLikeId } = await import("../src/charging/parse.ts");
    for (const id of ["REG-079", "McD_1835_1A", "CC_95_0002", "12345", "DE123"])
      expect(looksLikeId(id), id).toBe(true);
    for (const name of ["A1 Raststätte Lichtendorf", "E.ON", "Ladepark Kreuz Hilden", "IONITY"])
      expect(looksLikeId(name), name).toBe(false);
  });
});
