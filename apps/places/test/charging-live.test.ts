import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { countryBox } from "@openwebmap/shared/countries";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inTurn } from "../src/charging/in-turn.ts";
import { IrveStationParser, namesOf } from "../src/charging/irve.ts";
import { LIVE_FEEDS, LiveFeed } from "../src/charging/live-feed.ts";
import { applyStates, type PointState, quietMs, timeOf } from "../src/charging/live-states.ts";
import { notPublic } from "../src/charging/not-public.ts";
import { type OcpiTariff, ocpiPrice, ocpiStation } from "../src/charging/ocpi.ts";
import { isIn, type Point, SiteCollector } from "../src/charging/site-collector.ts";
import { ChargingStore } from "../src/charging/store.ts";
import { statusOf } from "../src/feeds.ts";

// trimmed entries of the real files of 2026-12-25 (contact details taken out); Switzerland's are
// written by hand in the API's structure: its terms don't allow every use
const read = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name));

/** A ZIP archive with one file, as Greece's. */
function zip(data: Buffer): Buffer {
  const packed = deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(data.length, 24);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(local.length + packed.length, 16);
  return Buffer.concat([local, packed, central, end]);
}

const FILES: Array<[string, string]> = [
  ["irve-statique", "irve-static.csv"],
  ["irve-dynamique", "irve-dynamic.csv"],
  ["v1/tariffs/all", "afir-fi-tariffs.json"],
  ["v1/locations/statuses/all", "afir-fi-statuses.json"],
  ["v1/locations/all", "afir-fi-locations.json"],
  ["2.3.0/tariffs", "ocpi-lt-tariffs.json"],
  ["2.3.0/locations", "ocpi-lt-locations.json"],
  ["tii.ie/ocpi/tariffs", "ocpi-ie-tariffs.json"],
  ["tii.ie/ocpi/static", "ocpi-ie-static.json"],
  ["tii.ie/ocpi/dynamic", "ocpi-ie-dynamic.json"],
  ["GR.IDRO.static", "ocpi-gr-static.json"],
  ["GR.IDRO.dynamic", "ocpi-gr-dynamic.json"],
  ["bfe.admin.ch/ocpi/tariffs", "ocpi-ch-tariffs.json"],
  ["bfe.admin.ch/ocpi/locations", "ocpi-ch-locations.json"],
  ["bfe.admin.ch/ocpi/status", "ocpi-ch-statuses.json"],
];

const NOW = Date.parse("2026-12-25T08:15:00Z");
const dir = mkdtempSync(join(tmpdir(), "owm-charging-live-"));

// Asking for all of Europe visits over a million grid cells each time we check a poll.
function sitesIn(store: ChargingStore, country: string) {
  const box = countryBox(country);
  if (!box) throw new Error(country);
  return store.inBbox(...box).locations;
}

function setUp(source: string, answer?: (url: string) => Response | undefined) {
  const spec = LIVE_FEEDS.find((f) => f.source === source);
  if (!spec) throw new Error(source);
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    asked.push(url);
    const own = answer?.(url);
    if (own) return own;
    const file = FILES.find(([part]) => url.includes(part))?.[1] ?? "";
    const body = read(file);
    return new Response(new Uint8Array(url.endsWith(".zip") ? zip(body) : body), {
      headers: { "x-total-count": "4" },
    });
  }) as typeof fetch;
  const store = new ChargingStore("test");
  let served = [spec.country];
  const feed = new LiveFeed(spec, store, () => served, "test", fetchImpl, dir);
  return {
    asked,
    feed,
    serve: (countries: string[]) => {
      served = countries;
    },
    sites: () => sitesIn(store, spec.country),
    fetched: () => store.inBbox(0, 0, 0, 0).fetched,
    restarted: () => new LiveFeed(spec, store, () => served, "test", fetchImpl, dir),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("France (IRVE)", () => {
  it("reads sites and states, without private chargers, bikes' sockets and other continents", async () => {
    const { feed, sites } = setUp("irve");
    await feed.poll();
    // Count the whole feed too, so the box can't hide a site on another continent.
    expect(statusOf([feed])[0]?.itemCount).toBe(5);
    const byOwner = new Map(sites().map((s) => [s.id.slice(5, 10), s]));
    expect([...byOwner.keys()].sort()).toEqual(["FRBMP", "FRCG0", "FRFR1", "FRPVD"]);
    // three charge points, one with Type 2 only; the file's power is the DC plug's
    expect(byOwner.get("FRFR1")).toEqual({
      id: "irve:FRFR1@2.93490,45.23057",
      lngLat: [2.9349, 45.23057],
      operator: "Freshmile",
      address: "Place du Cézallier, Allanche 15160 France",
      source: "irve",
      // no report for 21 hours, but it has only three charge points here: still believed
      connectors: [
        { plug: "ccs", powerKw: 100, dc: true, total: 2, available: 2 },
        { plug: "type2", powerKw: 0, dc: false, total: 2, available: 2 },
        { plug: "type2", powerKw: 22, dc: false, total: 1, available: 0 },
      ],
      updated: "2026-12-24T10:45:34Z",
    });
    // a name over two lines, a fast charger that is flagged as one for two-wheelers, and of
    // its two reports the newer one (the older says "occupe", in local time)
    expect(byOwner.get("FRBMP")?.name).toBe("Bump - HLU PORT DE LYON - Lyon - Places Partagées");
    expect(byOwner.get("FRPVD")).toMatchObject({
      connectors: [{ plug: "ccs", powerKw: 180, total: 1, available: 1 }],
      updated: "2026-12-25T07:45:34Z",
    });
  });

  it("names the brand, or the company where the brand is the station's name", () => {
    expect(namesOf("EASYCHARGE", "eborn", "MINZIER - Bar A Thym")).toEqual({
      operator: "eborn",
      name: "MINZIER - Bar A Thym",
    });
    expect(namesOf("Electra", "Electra Mions", "Electra Mions").operator).toBe("Electra");
    expect(namesOf("Freshmile | FR*FR1", "x", "x/LLJ6X0IPNKG1Y8")).toEqual({
      operator: "Freshmile",
    });
  });

  it("doesn't know the power of a Type 2 socket that is given a fast charger's", () => {
    const powerOf = (kw: string, ccs = "false") => {
      const plugs: Record<string, number> = {};
      const parser = new IrveStationParser((s) => {
        for (const p of s.points[0]?.plugs ?? []) plugs[p.plug] = p.powerKw;
      });
      parser.push(
        Buffer.from(
          `id_pdc_itinerance,consolidated_longitude,consolidated_latitude,prise_type_2,prise_type_combo_ccs,puissance_nominale\nFRABCE1,2,48,true,${ccs},${kw}\n`,
        ),
      );
      parser.end();
      return plugs;
    };
    expect(powerOf("22.08")).toEqual({ type2: 22 });
    expect(powerOf("43.47")).toEqual({ type2: 43 });
    expect(powerOf("300")).toEqual({ type2: 0 });
    expect(powerOf("300", "true")).toEqual({ ccs: 300, type2: 0 });
  });
});

describe("Switzerland (SFOE)", () => {
  const json = (name: string) => JSON.parse(read(`ocpi-ch-${name}.json`).toString());
  const total = (data: unknown[], count = data.length) =>
    Response.json({ data }, { headers: { "x-total-count": String(count) } });
  /** `total`s for the lists; the states as the API gives them, by the time they came in. */
  const setUpSwiss = (states?: (from: number) => unknown[] | undefined) =>
    setUp("bfe", (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/tariffs")) return total(json("tariffs").data);
      // a page can have fewer than it was asked for
      if (pathname.endsWith("/locations")) {
        const offset = Number(searchParams.get("offset"));
        const all = json("locations").data;
        return total(all.slice(offset, offset + 4), all.length);
      }
      const own = states?.(Date.parse(searchParams.get("date_from") ?? ""));
      return own && Response.json({ data: own });
    });
  const free = (s: Array<{ connectors: Array<{ available?: number | undefined }> }>) =>
    s.map((l) => l.connectors.map((c) => c.available));

  it("reads sites, prices in francs and states, Liechtenstein's too", async () => {
    const { feed, sites, asked } = setUpSwiss();
    await feed.poll();
    const byId = new Map(sites().map((s) => [s.id, s]));
    // the ids as from the files before the API: released apps have them in their saved places.
    // Not here: the staff's car park, Hamburg
    expect(statusOf([feed])[0]?.itemCount).toBe(4);
    expect([...byId.keys()].sort()).toEqual([
      "bfe:CH*EXA@8.53512,47.37524",
      "bfe:CH*EXB@7.43910,46.94880",
      "bfe:CH*EXB@7.92750,46.10830",
      "bfe:CH*EXB@9.52090,47.14100",
    ]);
    // two locations of one car park; the ad-hoc tariff before the one that says nothing; a tariff
    // whose tax is "N/A" isn't a price; the states in /locations are old
    expect(byId.get("bfe:CH*EXA@8.53512,47.37524")).toEqual({
      id: "bfe:CH*EXA@8.53512,47.37524",
      lngLat: [8.535116, 47.375245],
      operator: "Example Energie AG",
      name: "Parkhaus Beispiel",
      address: "Beispielgasse 1, 8001 Zürich",
      source: "bfe",
      connectors: [
        {
          plug: "type2",
          powerKw: 22,
          dc: false,
          total: 2,
          price: { currency: "CHF", kWh: 0.48 },
          available: 1,
        },
        { plug: "ccs", powerKw: 150, dc: true, total: 1, available: 1 },
        { plug: "chademo", powerKw: 50, dc: true, total: 1, available: 1 },
      ],
      updated: "2026-12-25T08:12:51Z",
    });
    // free for four hours, then 3.00 an hour
    expect(byId.get("bfe:CH*EXB@9.52090,47.14100")?.connectors).toEqual([
      {
        plug: "type2",
        powerKw: 22,
        dc: false,
        total: 2,
        price: { currency: "CHF", kWh: 0.45 },
        available: 1,
      },
    ]);
    expect(byId.get("bfe:CH*EXB@7.92750,46.10830")).toMatchObject({
      operator: "Muster AG",
      address: "Dorfstrasse 6, 3906 Beispieldorf, Schweiz",
      connectors: [{ powerKw: 22, total: 1 }],
    });
    // "free" for three weeks
    expect(byId.get("bfe:CH*EXB@7.43910,46.94880")?.connectors).toEqual([
      { plug: "type2", powerKw: 22, dc: false, total: 1 },
    ]);
    expect(asked.map((u) => u.split("/ocpi/")[1])).toEqual([
      "tariffs?limit=1000&offset=0",
      "locations?limit=1000&offset=0",
      "locations?limit=1000&offset=4",
      "status?limit=5000&date_from=2026-10-26T08:15:00.000Z",
      // a minute before the median time: nothing new, so that was all
      "status?limit=5000&date_from=2026-12-25T07:57:03.000Z",
    ]);
  });

  it("then asks for what changed, and keeps the other states", async () => {
    let changes: unknown[] | undefined;
    const { feed, sites, asked } = setUpSwiss(() => changes);
    await feed.poll();
    const before = free(sites());
    const [first] = json("statuses").data.filter((s: { evse_uid: string }) => s.evse_uid === "11");
    changes = [{ ...first, status: "CHARGING", last_updated: "2026-12-25T08:16:20Z" }];
    vi.setSystemTime(NOW + 2 * 60_000);
    asked.length = 0;
    await feed.poll();
    expect(asked.map((u) => u.split("/ocpi/")[1])).toEqual([
      "status?limit=5000&date_from=2026-12-25T08:13:00.000Z",
      "status?limit=5000&date_from=2026-12-25T08:15:20.000Z",
    ]);
    expect(before).toContainEqual([1, 1, 1]);
    expect(free(sites())).toEqual(
      before.map((counts) => (counts.length === 3 ? [0, 1, 1] : counts)),
    );
    // nothing changed: the same states; for more than an hour: the table isn't written any more
    changes = [];
    vi.setSystemTime(NOW + 4 * 60_000);
    await feed.poll();
    expect(free(sites())).toContainEqual([0, 1, 1]);
    for (let min = 15; min <= 90; min += 15) {
      vi.setSystemTime(NOW + min * 60_000);
      await feed.poll();
    }
    expect(
      free(sites())
        .flat()
        .every((n) => n === undefined),
    ).toBe(true);
    expect(statusOf([feed])[1]?.lastError).toContain("no change since 2026-12-25T08:16:20.000Z");
  });

  it.each([5000, 500])(
    "walks through all states, %i at a time, although some arrive late",
    async (most) => {
      const own = json("statuses").data;
      const minute = 60_000;
      // one arrives every 10 s; every 50th was reported two days before, and one clock is a year ahead
      const table = Array.from({ length: 12_000 }, (_, i) => {
        const arrived = NOW - (12_000 - i) * 10_000;
        const at = i % 50 ? arrived - 5_000 : arrived - 2880 * minute;
        const last_updated = new Date(i === 4_990 ? NOW + 365 * 1440 * minute : at).toISOString();
        const known = own[(12_000 - 1 - i) / 2_000];
        return {
          arrived,
          state: known
            ? { ...known, last_updated: new Date(arrived).toISOString() }
            : { ...own[0], location_id: `x${i}`, last_updated },
        };
      });
      const { feed, sites, asked } = setUpSwiss((from) =>
        table
          .filter((s) => s.arrived >= from)
          .slice(0, most)
          .map((s) => s.state),
      );
      await feed.poll();
      // the last one brings nothing new; the SFOE could give fewer at a time than it was asked for
      expect(asked.filter((u) => u.includes("status"))).toHaveLength(most === 5000 ? 4 : 29);
      // own[0] to own[5], from the first page to the last; the fourth site has no state
      expect(
        free(sites())
          .flat()
          .filter((n) => n === undefined),
      ).toHaveLength(1);
    },
  );

  it("gives up on states that lead nowhere, and shows the sites without", async () => {
    const [state] = json("statuses").data.slice(-1);
    const { feed, sites, asked } = setUpSwiss(() => Array.from({ length: 5000 }, () => state));
    await feed.poll();
    expect(asked.filter((u) => u.includes("status"))).toHaveLength(2);
    expect(sites()).toHaveLength(4);
    expect(
      free(sites())
        .flat()
        .every((n) => n === undefined),
    ).toBe(true);
    expect(statusOf([feed])[1]?.lastError).toContain("no way on");
  });

  it("keeps the last sites when the list is empty, as it was for a week in 2026, and says so", async () => {
    let empty = false;
    const { feed, sites, restarted } = setUp("bfe", (url) =>
      url.includes("status")
        ? undefined
        : url.includes("locations")
          ? empty
            ? total([])
            : total(json("locations").data)
          : total(json("tariffs").data),
    );
    mkdirSync(dir, { recursive: true });
    await feed.poll();
    expect(sites()).toHaveLength(4);
    empty = true;
    vi.setSystemTime(NOW + 8 * 86_400_000);
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    await feed.poll();
    expect(sites()).toHaveLength(4);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(
      /sites failed: .*keeping the 4 sites of 2026-12-25T08:15:00/,
    );
    const after = restarted();
    await after.poll();
    expect(sites()).toHaveLength(4);
    const [status] = statusOf([after]);
    expect(status?.lastSuccessAt).toBe("2026-12-25T08:15:00.000Z");
    expect(status?.lastError).toBeTruthy();
  });
});

describe("names of sites that aren't for everyone", () => {
  it("leaves out staff's, tenants' and test devices", () => {
    for (const name of [
      "IKEA CHÂTRES - PARKING COLLABORATEURS",
      "CNPE CATTENOM - FARADAY 1 - SALARIES",
      "ORY EX - Parking PRO 4 (Réservé exclusivement aux Taxis et VTC)",
      "[PRIVEE] HOTEL DE VILLE",
      "Mitarbeiterparkplatz 1",
      "Parkplatz 44 (Privat)",
      "Ladestation (öffentlich nicht zugänglich)",
      "Testumgebung swisscharge.ch",
      "test2",
      "INT_Demo",
      "Businesspark Gwatt Intern 4",
      "Henkilökunta",
    ])
      expect(notPublic(name), name).toBe(true);
  });

  it("keeps the others, whatever the word is part of", () => {
    for (const name of [
      "La Teste-de-Buch - Parking du Port",
      "Hôpital Privé de Provence",
      "MOBIVE | Saint-Privat | Rue des Tilleuls",
      "JOYA Clienia Privatklinik Schlössli",
      "IKEA BREST - COLLABORATEURS & CLIENTS",
      "Borne Visiteurs / Collaborateurs",
      "Privat und Öffentlich",
      "NCT Test Centre",
      "TESTO - FORBACH",
      "MOBIVE | Astaffort | Parking Plateau",
    ])
      expect(notPublic(name), name).toBe(false);
  });
});

describe("OCPI access points", () => {
  it("reads Lithuania page by page up to the total, with times in local time", async () => {
    const { feed, sites, asked } = setUp("vialietuva", (url) =>
      url.includes("offset=1000")
        ? Response.json({ data: [] }, { headers: { "x-total-count": "1500" } })
        : url.includes("offset=0")
          ? new Response(new Uint8Array(read("ocpi-lt-locations.json")), {
              headers: { "x-total-count": "1500" },
            })
          : undefined,
    );
    await feed.poll();
    expect(asked.map((u) => u.split("/").at(-1))).toEqual([
      "tariffs?limit=1000",
      "locations?limit=1000&offset=0",
      "locations?limit=1000&offset=1000",
      "locations?limit=1000&offset=0",
      "locations?limit=1000&offset=1000",
    ]);
    const all = sites();
    expect(all).toHaveLength(4);
    expect(all.find((s) => s.operator === "In Balance grid, UAB")).toMatchObject({
      name: "L3",
      address: "Laisvės pr. 3, Vilnius",
      connectors: [{ plug: "type2", powerKw: 22, total: 2, available: 2 }],
      updated: "2026-12-24T21:28:23Z",
    });
    // one of its two charge points is removed; both have the same EVSE id
    expect(all.find((s) => s.name === "„Lūna“ pramogų centras")?.connectors).toEqual([
      { plug: "type2", powerKw: 22, dc: false, total: 1, available: 0 },
    ]);
  });

  it("shows no price that was changed within a day: Lithuania has hourly ones", async () => {
    const tariffs = read("ocpi-lt-tariffs.json").toString();
    const priceWith = async (body: string) => {
      const { feed, sites } = setUp("vialietuva", (url) =>
        url.includes("tariffs") ? new Response(body) : undefined,
      );
      await feed.poll();
      return sites().find((s) => s.operator === "Stuart Energy, UAB")?.connectors[0]?.price;
    };
    expect(tariffs).toContain("2026-12-25 08:07:19");
    expect(await priceWith(tariffs)).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
    expect(await priceWith(tariffs.replace("2026-12-25 08:07:19", "2026-12-23 08:07:19"))).toEqual({
      currency: "EUR",
      kWh: 0.39,
      session: 0.3,
    });
  });

  it("shows none in Finland either: one operator writes its tariffs every hour", async () => {
    const tariffs = read("afir-fi-tariffs.json").toString();
    const priced = async (body: string) => {
      rmSync(dir, { recursive: true, force: true });
      const { feed, sites } = setUp("fintraffic", (url) =>
        url.includes("tariffs") ? new Response(body) : undefined,
      );
      await feed.poll();
      return sites().filter((s) => s.connectors.some((c) => c.price)).length;
    };
    expect(await priced(tariffs)).toBeGreaterThan(0);
    expect(await priced(tariffs.replaceAll("2026-12-11T12:23", "2026-12-25T08:00"))).toBe(0);
  });

  it("fails without a believable total instead of showing the first page as all", async () => {
    const { feed, sites } = setUp("vialietuva", (url) =>
      url.includes("locations") ? Response.json({ data: [] }) : undefined,
    );
    await feed.poll();
    expect(sites()).toEqual([]);
  });

  it("reads Ireland's operators", async () => {
    const { feed, sites } = setUp("tii");
    await feed.poll();
    expect(sites()).toHaveLength(2);
    // no report from either of Weev's two for more than a day: no count
    expect(sites().find((s) => s.operator === "Weev")).toMatchObject({
      name: "O'Callaghan Strand",
      connectors: [
        { plug: "ccs", powerKw: 100, dc: true, total: 2, price: { currency: "EUR", kWh: 0.71 } },
      ],
    });
    // ESB's prices are net and don't say so
    expect(sites().find((s) => s.operator === "ESB ecars")?.connectors).toEqual([
      { plug: "ccs", powerKw: 360, dc: true, total: 8, available: 8 },
    ]);
  });

  it("reads Finland's GeoJSON, without staff chargers", async () => {
    const { feed, sites } = setUp("fintraffic");
    await feed.poll();
    expect(sites()).toEqual([
      {
        id: "fintraffic:FI*PLG/Plugit Finland Oy@22.20804,60.49017",
        lngLat: [22.208037, 60.490166],
        operator: "Plugit Finland Oy",
        name: "Verkkokauppa.com Raisio",
        address: "Kuloistentie 5, 21280 Raisio",
        source: "fintraffic",
        connectors: [
          {
            plug: "ccs",
            powerKw: 180,
            dc: true,
            price: { currency: "EUR", kWh: 0.32, kWhMax: 0.38 },
            total: 2,
            available: 2,
          },
        ],
        updated: "2026-12-25T04:30:01Z",
      },
    ]);
  });

  it("reads Greece's ZIP files, without locations that aren't to be published", async () => {
    const { feed, sites } = setUp("yme");
    await feed.poll();
    expect(sites()).toHaveLength(1);
    expect(sites()[0]).toMatchObject({
      operator: "DEI Blue",
      connectors: [
        // 0.4245 + 6 % VAT
        { plug: "type2", total: 2, available: 2, price: { currency: "EUR", kWh: 0.45 } },
      ],
      updated: "2026-12-25T07:59:49Z",
    });
  });

  it("uses the current date for Greece's connector tariffs", async () => {
    vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
    const tariff = {
      currency: "EUR",
      tax_included: true,
      elements: [
        {
          restrictions: { start_date: "2026-10-19", end_date: "2031-10-19" },
          price_components: [{ type: "ENERGY", price: 0.5 }],
        },
        { price_components: [{ type: "ENERGY", price: 0.001 }] },
      ],
    };
    const connector = { id: "A", standard: "IEC_62196_T2", _openapiTariffs: [tariff] };
    const location = {
      coordinates: { longitude: 23.73, latitude: 37.98 },
      evses: [{ evse_id: "GR*EVR*E1", connectors: [connector] }],
    };
    const body = zip(Buffer.from(JSON.stringify({ Locations: [location] })));
    const { feed, sites } = setUp("yme", () => new Response(new Uint8Array(body)));
    await feed.poll();
    const plug = sites()[0]?.connectors[0];
    expect(plug?.plug).toBe("type2");
    expect(plug?.price).toEqual({ currency: "EUR", kWh: 0.5 });
  });

  it("doesn't believe AC of more than 43 kW, but Tesla's DC on Type 2", () => {
    const power = (power_type: string, max_electric_power: number) =>
      ocpiStation(
        {
          coordinates: { latitude: "1", longitude: "2" },
          evses: [
            {
              uid: 1,
              connectors: [{ standard: "IEC_62196_T2", power_type, max_electric_power }],
            },
          ],
        },
        () => "1",
        new Map(),
      )?.points[0]?.plugs[0]?.powerKw;
    expect(power("AC_3_PHASE", 150_000)).toBe(0);
    expect(power("AC_3_PHASE", 43_470)).toBe(43);
    expect(power("DC", 130_000)).toBe(130);
  });

  it("works out a missing power and leaves out what says nothing", () => {
    const station = ocpiStation(
      {
        party_id: "A",
        name: "N/A",
        address: "Unknown",
        coordinates: { latitude: "1", longitude: "2" },
        evses: [
          {
            uid: 1,
            connectors: [
              {
                standard: "IEC_62196_T2",
                power_type: "AC_3_PHASE",
                max_voltage: 230,
                max_amperage: 32,
              },
              {
                standard: "IEC_62196_T2",
                power_type: "AC_3_PHASE",
                max_voltage: 400,
                max_amperage: 32,
              },
              {
                standard: "IEC_62196_T2_COMBO",
                power_type: "DC",
                max_voltage: 500,
                max_amperage: 100,
              },
            ],
          },
          { uid: 2, status: "PLANNED", connectors: [{ standard: "CHADEMO" }] },
        ],
      },
      (e) => String(e.uid),
      new Map(),
    );
    expect(station).toEqual({
      owner: "A/",
      lngLat: [2, 1],
      points: [
        {
          id: "1",
          plugs: [
            { plug: "type2", powerKw: 22, dc: false },
            { plug: "type2", powerKw: 22, dc: false },
            { plug: "ccs", powerKw: 50, dc: true },
          ],
        },
      ],
    });
  });
});

type Parts = Array<[type: string, price: number, vat?: number, restrictions?: object]>;

describe("ad-hoc prices from OCPI tariffs", () => {
  const tariff = (components: Parts, more: Partial<OcpiTariff> = {}) =>
    ocpiPrice({
      currency: "EUR",
      elements: components.map(([type, price, vat, restrictions]) => ({
        price_components: [{ type, price, vat: vat ?? null }],
        restrictions: (restrictions ?? null) as Record<string, unknown> | null,
      })),
      ...more,
    });

  it("only names prices that are sure to include VAT", () => {
    expect(tariff([["ENERGY", 0.39]], { tax_included: "YES" })).toEqual({
      currency: "EUR",
      kWh: 0.39,
    });
    expect(tariff([["ENERGY", 0.1992, 25.5]])).toEqual({ currency: "EUR", kWh: 0.25 });
    // 0.42 with a rate of 6 % would be 0.4452: probably gross already
    expect(tariff([["ENERGY", 0.42, 6]])).toBeNull();
    // the same operator's 0.5 makes 0.53, but only by chance
    expect(tariff([["ENERGY", 0.5, 6]])).toBeNull();
    expect(tariff([["ENERGY", 0.4245, 6]])).toEqual({ currency: "EUR", kWh: 0.45 });
    expect(tariff([["ENERGY", 0.52]])).toBeNull();
    expect(tariff([["ENERGY", 0.52]], { tax_included: "NO" })).toBeNull();
  });

  it("only names prices that hold for every charge", () => {
    const gross = { tax_included: "YES" };
    const night = { start_time: "22:00", end_time: "07:00" };
    expect(
      tariff(
        [
          ["ENERGY", 0.3, 0, night],
          ["ENERGY", 0.4],
          ["TIME", 6, 0, { min_duration: 7200 }],
        ],
        gross,
      ),
    ).toEqual({ currency: "EUR", kWh: 0.3, kWhMax: 0.4 });
    expect(
      tariff(
        [
          ["ENERGY", 0.3],
          ["TIME", 3],
          ["FLAT", 0.5],
        ],
        gross,
      ),
    ).toEqual({
      currency: "EUR",
      kWh: 0.3,
      minute: 0.05,
      session: 0.5,
    });
    const always = {
      start_time: "00:00",
      end_time: "23:59",
      min_duration: 0,
      max_duration: 86_400,
    };
    expect(tariff([["FLAT", 1, 0, always]], gross)).toEqual({ currency: "EUR", session: 1 });
    // a fee under a condition: any price without it would be too low
    expect(
      tariff(
        [
          ["ENERGY", 0.3],
          ["FLAT", 0.3, 0, { min_kwh: 1 }],
        ],
        gross,
      ),
    ).toBeNull();
    expect(
      tariff(
        [
          ["ENERGY", 0.3],
          ["TIME", 6, 0, night],
        ],
        gross,
      ),
    ).toBeNull();
    expect(tariff([["TIME", 300]], gross)).toBeNull();
    // a contract's, and one without elements (Lithuania has some)
    expect(tariff([["ENERGY", 0.2]], { ...gross, type: "REGULAR" })).toBeUndefined();
    expect(tariff([], gross)).toBeNull();
  });

  it("names none that two decimals would change by more than 5 %", () => {
    const hour = (price: number) => tariff([["TIME", price]], { tax_included: "YES" });
    // 0.0083 and 0.005 a minute: "0.01" is a fifth more, and double
    expect(hour(0.5)).toBeNull();
    expect(hour(0.3)).toBeNull();
    expect(hour(0.1)).toBeNull();
    expect(hour(0.6)).toEqual({ currency: "EUR", minute: 0.01 });
    expect(hour(2.5)).toEqual({ currency: "EUR", minute: 0.04 });
    // the price of the energy alone would be too low
    expect(
      tariff(
        [
          ["ENERGY", 0.4],
          ["TIME", 0.5],
        ],
        { tax_included: "YES" },
      ),
    ).toBeNull();
    expect(tariff([["ENERGY", 0]], { tax_included: "YES" })).toEqual({ currency: "EUR", kWh: 0 });
  });

  it("names none next to a minimum price", () => {
    const energy = (min_price: OcpiTariff["min_price"]) =>
      tariff([["ENERGY", 0.3]], { tax_included: "YES", min_price });
    expect(energy({ before_taxes: 0.5, after_taxes: 0.6275 })).toBeNull();
    expect(energy("0.5000")).toBeNull();
    for (const none of [null, 0, "0.0000", { before_taxes: 0 }])
      expect(energy(none)).toEqual({ currency: "EUR", kWh: 0.3 });
  });

  it("takes the first price that holds, and a fee after some free hours as one that begins later", () => {
    const gross = { tax_included: "YES" };
    const price = { currency: "EUR", kWh: 0.5 };
    const tariffs: Array<[Parts, unknown]> = [
      [
        [
          ["ENERGY", 0.5],
          ["TIME", 0, 0, { min_duration: 0, max_duration: 14400 }],
          ["TIME", 3],
        ],
        price,
      ],
      // free at night only: neither "€0.05/min" nor none
      [
        [
          ["ENERGY", 0.5],
          ["TIME", 0, 0, { start_time: "22:00", end_time: "06:00" }],
          ["TIME", 3],
        ],
        null,
      ],
      // Evlink: a price with dates that hold, then 0.001 for "none of the above"
      [
        [
          ["ENERGY", 0.5, 0, { start_date: "2026-10-19", end_date: "2031-10-19" }],
          ["ENERGY", 0.001],
        ],
        price,
      ],
      [
        [
          ["ENERGY", 0.5, 0, { start_time: "07:00", end_time: "18:00" }],
          ["ENERGY", 0.001],
        ],
        null,
      ],
      [[["ENERGY", 0.5, 0, { end_date: "2026-12-26" }]], { currency: "EUR", kWh: 0.5 }],
    ];
    for (const [parts, expected] of tariffs) expect(tariff(parts, gross)).toEqual(expected);
  });

  it("shows none on a plug whose ad-hoc tariffs disagree or can't be read", () => {
    const price = { currency: "EUR", kWh: 0.3 };
    const on = (tariff_ids: string[]) =>
      ocpiStation(
        { evses: [{ uid: 1, connectors: [{ standard: "CHADEMO", tariff_ids }] }] },
        () => "1",
        new Map([
          ["a", price],
          ["same", { ...price }],
          ["other", { currency: "EUR", kWh: 0.5 }],
          ["unclear", null],
        ]),
      )?.points[0]?.plugs[0]?.price;
    expect(on(["a", "same", "contract"])).toEqual(price);
    expect(on(["a", "other"])).toBeUndefined();
    expect(on(["a", "unclear"])).toBeUndefined();
  });
});

describe("sites from stations", () => {
  const type2: Point["plugs"] = [{ plug: "type2", powerKw: 22, dc: false }];
  const collect = (...stations: Array<Partial<Parameters<SiteCollector["add"]>[0]>>) => {
    const collector = new SiteCollector("irve", "fr");
    stations.forEach((s, i) => {
      collector.add({
        owner: "A",
        lngLat: [2.35, 48.85],
        points: [{ id: `p${i}`, plugs: type2 }],
        ...s,
      });
    });
    const sites = collector.finish();
    return { collector, sites: [...sites.order].map((row) => JSON.parse(sites.json(row))) };
  };

  it("joins one owner's stations within 25 m, not another's", () => {
    const { sites } = collect(
      {},
      { lngLat: [2.3502, 48.8501] },
      { lngLat: [2.351, 48.85] },
      { owner: "B" },
    );
    expect(sites.map((s) => s.connectors[0].total)).toEqual([2, 1, 1]);
  });

  it("swaps coordinates back and leaves out what lies elsewhere", () => {
    const { sites, collector } = collect(
      { lngLat: [48.85, 2.35] },
      { lngLat: [-52.6, 5.15] },
      { lngLat: [Number.NaN, 48] },
    );
    expect(sites.map((s) => s.lngLat)).toEqual([[2.35, 48.85]]);
    expect(collector.misplaced).toBe(2);
    // a harbour's pier, just outside the simplified coastline
    expect(isIn("fr", [-1.62, 49.655])).toBe(true);
  });

  it("counts a charge point once per kind of plug, and no household socket next to another", () => {
    const { sites } = collect({
      points: [
        {
          id: "a",
          plugs: [
            ...type2,
            ...type2,
            { plug: "ccs", powerKw: 50, dc: true },
            { plug: "other", powerKw: 3.7, dc: false },
          ],
        },
        { id: "b", plugs: [{ plug: "other", powerKw: 3.7, dc: false }] },
      ],
    });
    expect(sites[0].connectors).toEqual([
      { plug: "type2", powerKw: 22, dc: false, total: 1 },
      { plug: "ccs", powerKw: 50, dc: true, total: 1 },
      { plug: "other", powerKw: 3.7, dc: false, total: 1 },
    ]);
  });

  it("doesn't name a person who runs one charger", () => {
    const far = (i: number): [number, number] => [2 + i / 10, 48.5];
    const { sites } = collect(
      { operator: "Jeanne Exemple", lngLat: far(0) },
      ...[1, 2, 3].map((i) => ({ operator: "Electrip Hellas", lngLat: far(i) })),
    );
    expect(sites.map((s) => s.operator)).toEqual([
      undefined,
      "Electrip Hellas",
      "Electrip Hellas",
      "Electrip Hellas",
    ]);
  });
});

describe("which states are believed", () => {
  const HOUR = 3_600_000;
  const free = (states: Array<Partial<PointState>>) => {
    const collector = new SiteCollector("irve", "fr");
    collector.add({
      owner: "A",
      lngLat: [2.35, 48.85],
      points: [{ id: "a", plugs: [{ plug: "type2", powerKw: 22, dc: false }] }],
    });
    const sites = collector.finish();
    applyStates(
      sites,
      states.map((s) => ({ id: "a", status: "AVAILABLE", at: NOW - HOUR, owner: "A", ...s })),
      NOW,
    );
    return JSON.parse(sites.json(0)).connectors[0].available;
  };

  it("takes a fresh one", () => {
    expect(free([{}])).toBe(1);
    expect(free([{ status: "CHARGING" }])).toBe(0);
    expect(free([{ status: "UNKNOWN" }])).toBeUndefined();
    expect(free([{ id: "b" }])).toBeUndefined();
  });

  it("takes none that hangs, from the future, or without a time", () => {
    const others = { id: "b", at: NOW };
    expect(free([{ at: NOW - 13 * 24 * HOUR }, others])).toBe(1);
    expect(free([{ at: NOW - 15 * 24 * HOUR }, others])).toBeUndefined();
    expect(free([{ at: NOW + HOUR }, others])).toBeUndefined();
    expect(free([{ at: Number.NaN }, others])).toBeUndefined();
    // out of order may last
    expect(free([{ at: NOW - 60 * 24 * HOUR, status: "OUTOFORDER" }, others])).toBe(0);
  });

  it("takes none from an operator that stopped reporting, sooner for one with many", () => {
    expect(free([{ at: NOW - 25 * HOUR }])).toBeUndefined();
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: `x${i}`, at: NOW - 2 * HOUR }));
    expect(free([{ at: NOW - 2 * HOUR }])).toBe(1);
    expect(free([{ at: NOW - 2 * HOUR }, ...many])).toBeUndefined();
    expect([1, 240, 2400, 9000].map((n) => quietMs(n) / HOUR)).toEqual([24, 10, 1, 1]);
  });

  it("takes the newer of two, of the same second the one that isn't free", () => {
    const old = { at: NOW - 2 * HOUR };
    expect(free([{ status: "CHARGING", ...old }, {}])).toBe(1);
    expect(free([{}, { status: "CHARGING", ...old }])).toBe(1);
    expect(free([{}, { status: "CHARGING" }])).toBe(0);
    expect(free([{ status: "CHARGING" }, {}])).toBe(0);
  });

  it("reads a time without a zone as local time, summer and winter", () => {
    const iso = (text: string, zone: string) => new Date(timeOf(text, zone)).toISOString();
    expect(iso("2026-12-25 08:00:00", "Europe/Paris")).toBe("2026-12-25T07:00:00.000Z");
    expect(iso("2026-07-01T08:00:00", "Europe/Paris")).toBe("2026-07-01T06:00:00.000Z");
    expect(iso("2026-07-01T08:00:00", "Europe/Vilnius")).toBe("2026-07-01T05:00:00.000Z");
    expect(iso("2026-07-01 08:00:00.5+00:00", "Europe/Paris")).toBe("2026-07-01T08:00:00.500Z");
    expect(timeOf("", "UTC")).toBeNaN();
  });
});

describe("polling", () => {
  it("shows the last sites of every feed at once, also behind a server that hangs", async () => {
    mkdirSync(dir, { recursive: true });
    await setUp("tii").feed.poll();
    let release = () => {};
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = LIVE_FEEDS.find((f) => f.source === "bfe");
    const second = LIVE_FEEDS.find((f) => f.source === "tii");
    if (!first || !second) throw new Error("feeds");
    const store = new ChargingStore("test");
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      asked.push(String(input));
      await hanging;
      return new Response("", { status: 503 });
    }) as typeof fetch;
    const interval = vi.spyOn(globalThis, "setInterval");
    interval.mockImplementation((() => ({ unref() {} })) as unknown as typeof setInterval);
    const served = () => [first.country, second.country];
    for (const spec of [first, second])
      new LiveFeed(spec, store, served, "test", fetchImpl, dir).start();
    try {
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      expect(asked[0]).toContain("bfe.admin.ch");
      const locations = sitesIn(store, second.country);
      expect(locations.map((l) => l.source)).toContain("tii");
      // without counts: those of before the restart may be old
      expect(locations.flatMap((l) => l.connectors).every((c) => c.available === undefined)).toBe(
        true,
      );
    } finally {
      release();
      await inTurn(async () => {});
    }
  });

  it("asks Switzerland first", () => {
    expect(LIVE_FEEDS[0]?.source).toBe("bfe");
  });

  const counted = (sites: Array<{ connectors: Array<{ available?: number }> }>) =>
    sites.flatMap((s) => s.connectors).filter((c) => c.available !== undefined).length;

  it("asks nothing while the country isn't served, and forgets it when it no longer is", async () => {
    const { feed, asked, serve, sites, fetched } = setUp("tii");
    serve(["de"]);
    await feed.poll();
    expect(asked).toEqual([]);
    serve(["ie", "gb"]);
    await feed.poll();
    expect(sites()).toHaveLength(2);
    serve(["gb"]);
    await feed.poll();
    expect(sites()).toEqual([]);
    expect(fetched()).toEqual({});
  });

  it("drops the counts, not the sites, when the states stop coming", async () => {
    let down = false;
    const { feed, sites, asked } = setUp("tii", (url) =>
      down && url.endsWith("dynamic") ? new Response("", { status: 503 }) : undefined,
    );
    await feed.poll();
    const live = counted(sites());
    expect(live).toBeGreaterThan(0);
    down = true;
    vi.setSystemTime(NOW + 10 * 60_000);
    await feed.poll();
    expect(counted(sites())).toBe(live);
    vi.setSystemTime(NOW + 20 * 60_000);
    await feed.poll();
    expect(counted(sites())).toBe(0);
    expect(sites()).toHaveLength(2);
    // the sites were asked for once
    expect(asked.filter((u) => u.endsWith("static"))).toHaveLength(1);
  });

  it("doesn't take a file of states that nobody writes any more", async () => {
    const { feed, sites } = setUp("tii", (url) =>
      url.endsWith("dynamic")
        ? new Response(new Uint8Array(read("ocpi-ie-dynamic.json")), {
            headers: { "last-modified": new Date(NOW - 3_600_000).toUTCString() },
          })
        : undefined,
    );
    await feed.poll();
    expect(sites()).toHaveLength(2);
    expect(counted(sites())).toBe(0);
  });

  it("tells the monitor about sites and states, an empty answer being a failure", async () => {
    let answer: (() => Response) | undefined;
    const { feed, serve } = setUp("tii", (url) =>
      url.endsWith("tariffs") ? undefined : answer?.(),
    );
    const status = () => statusOf([feed]);
    // listed before the first poll: one that is missing counts as switched off
    expect(status().map((s) => s.id)).toEqual(["tii", "tii-live"]);
    await feed.poll();
    expect(status()).toMatchObject([
      { itemCount: 2, lastSuccessAt: "2026-12-25T08:15:00.000Z" },
      // the newest report in the data
      { itemCount: 8, dataAt: "2026-12-24T23:33:00.000Z" },
    ]);
    answer = () => Response.json({ cpo: [] });
    vi.setSystemTime(NOW + 6 * 3_600_000);
    await feed.poll();
    for (const s of status()) {
      expect(s.lastSuccessAt).toBe("2026-12-25T08:15:00.000Z");
      expect(s.lastAttemptAt).toBe("2026-12-25T14:15:00.000Z");
      expect(s.lastError).toBeTruthy();
    }
    serve([]);
    expect(status()).toEqual([]);
  });

  it("keeps the counts when an answer has no states, or hardly any", async () => {
    let answer: unknown;
    const { feed, sites } = setUp("tii", (url) =>
      answer && url.endsWith("dynamic") ? Response.json(answer) : undefined,
    );
    await feed.poll();
    const before = sites();
    const whole = JSON.parse(read("ocpi-ie-dynamic.json").toString());
    const first = whole.cpo[0];
    const few = {
      ...first,
      locations: [{ ...first.locations[0], evses: first.locations[0].evses.slice(0, 1) }],
    };
    for (const wrong of [{ cpo: [] }, { error: "busy" }, { cpo: [few] }]) {
      answer = wrong;
      await feed.poll();
      expect(sites()).toEqual(before);
    }
    vi.setSystemTime(NOW + 20 * 60_000);
    await feed.poll();
    expect(counted(sites())).toBe(0);
  });

  it("drops old counts also while a poll hangs", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval"], now: NOW });
    let hangs = false;
    const { feed, sites } = setUp("tii", (url) => {
      if (hangs && url.endsWith("dynamic")) throw new Error("timed out");
      return undefined;
    });
    feed.start();
    await vi.waitFor(() => expect(counted(sites())).toBeGreaterThan(0), { timeout: 30_000 });
    hangs = true;
    vi.advanceTimersByTime(20 * 60_000);
    expect(counted(sites())).toBe(0);
  }, 60_000);

  it("asks for a list that stays too short less and less often, a day apart at most", async () => {
    let cut = false;
    const { feed, sites, asked } = setUp("irve", (url) =>
      cut && url.includes("statique")
        ? new Response(new Uint8Array(read("irve-static.csv").subarray(0, 2700)))
        : undefined,
    );
    await feed.poll();
    cut = true;
    asked.length = 0;
    for (let hour = 24; hour < 24 + 5 * 24; hour++) {
      vi.setSystemTime(NOW + hour * 3_600_000);
      await feed.poll();
    }
    // after 0, 1, 3, 7, 15, 31, 55, 79 and 103 hours
    expect(asked.filter((u) => u.includes("statique"))).toHaveLength(9);
    expect(sites().length).toBeGreaterThan(3);
    // after a month the short list is the truth
    vi.setSystemTime(NOW + 32 * 86_400_000);
    await feed.poll();
    expect(sites()).toHaveLength(1);
  });

  it("keeps the sites when the next file is cut short, and has them after a restart", async () => {
    let cut = false;
    const { feed, sites, restarted, asked } = setUp("irve", (url) =>
      cut && url.includes("statique")
        ? new Response(new Uint8Array(read("irve-static.csv").subarray(0, 2500)))
        : undefined,
    );
    // the service makes its cache folder when it starts
    mkdirSync(dir, { recursive: true });
    await feed.poll();
    const before = sites();
    expect(before.length).toBeGreaterThan(3);
    expect(existsSync(join(dir, "charging-irve.json"))).toBe(true);
    cut = true;
    vi.setSystemTime(NOW + 86_400_000);
    await feed.poll();
    expect(sites().map((s) => s.id)).toEqual(before.map((s) => s.id));

    vi.setSystemTime(NOW + 60_000);
    asked.length = 0;
    await restarted().poll();
    expect(sites()).toEqual(before);
    expect(asked.map((u) => u.split("/").at(-1))).toEqual([
      "consolidation-nationale-irve-dynamique",
    ]);
  });
});
