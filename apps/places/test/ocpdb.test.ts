import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChargeLocation } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  newer,
  type OcpdbSource,
  openSources,
  parseOcpdbLocation,
  parseOcpdbRealtime,
  parseOcpdbTariffs,
  type RawLocation,
  recount,
  sameOperator,
} from "../src/charging/ocpdb.ts";
import { OcpdbFeed } from "../src/charging/ocpdb-feed.ts";
import { parseBnetza } from "../src/charging/parse.ts";
import { ChargingStore } from "../src/charging/store.ts";

// Real, trimmed answers of MobiData BW's OCPDB (api.mobidata-bw.de/ocpdb, 2026-12-06): EnBW
// (CC BY 4.0), Tesla, chargecloud, e-clearing.net (CC0).
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));

const enbw: OcpdbSource = { uid: "datex2_enbw", publisher: "EnBW", licence: "CC BY 4.0" };
const locations = () => fixture("ocpdb-locations.json").items as RawLocation[];
const byId = (id: string) => locations().find((l) => String(l.id) === id) as RawLocation;

describe("OCPDB sources", () => {
  it("takes the live sources with an open licence, not the register or unlicensed ones", () => {
    const sources = openSources(fixture("ocpdb-sources.json"));
    expect(sources.map((s) => s.uid).sort()).toEqual([
      "datex2_chargecloud",
      "datex2_e_clearing_net",
      "datex2_enbw",
      "datex2_tesla",
    ]);
    // named as the licence asks: the contributor, else the source's name
    expect(sources.find((s) => s.uid === "datex2_enbw")).toEqual({ ...enbw, publisher: "EnBW AG" });
    expect(sources.find((s) => s.uid === "datex2_tesla")?.publisher).toBe("Tesla");
    expect(sources.find((s) => s.uid === "datex2_tesla")?.licence).toBe("CC0");
  });
});

describe("OCPDB tariffs", () => {
  it("leaves out a tariff whose time fee rounds to nothing", () => {
    // ChargePoint: 0.0035 € net a minute (€0.25 an hour with VAT) next to its energy price
    const vat = [{ name: "VAT", percentage: "19" }];
    const tariffs = parseOcpdbTariffs({
      items: [
        {
          original_id: "tiny",
          currency: "EUR",
          elements: [
            { price_components: [{ type: "ENERGY", price: 0.5, taxes: vat, tax_included: false }] },
            {
              price_components: [{ type: "TIME", price: 0.0035, taxes: vat, tax_included: false }],
            },
          ],
        },
      ],
    });
    expect(tariffs.has("tiny")).toBe(false);
  });

  it("reads ad-hoc prices with VAT, without restricted elements", () => {
    const tariffs = parseOcpdbTariffs(fixture("ocpdb-tariffs.json"));
    // EnBW: 0.66386555 € net + 19 % = 0.79 €/kWh; the 0.20 €/min after 30 min is left out
    expect(tariffs.get("66bc92a2d399e040daffb65c6f594315")).toEqual({
      currency: "EUR",
      kWh: 0.79,
    });
    // chargecloud: €1 a session, €0.49/kWh, €0.05 a minute (€0.10 after 31 minutes left out)
    expect(tariffs.get("0ad0b220fc2976a639ccf77304bcd939")).toEqual({
      currency: "EUR",
      kWh: 0.49,
      minute: 0.05,
      session: 1,
    });
    // only the first time price counts: chargecloud's "TIME 0" first, then €0.45 that never applies
    expect(tariffs.get("a2cb6ae73c7d99831fd66f16c8d99788")).toEqual({ currency: "EUR", kWh: 0.45 });
    // … and a €0.05 after 3 hours, then €0.05 without a restriction: nothing per minute
    expect(tariffs.get("127e52484ccebe39db0a72fe65139287")).toEqual({
      currency: "EUR",
      kWh: 0.51,
      session: 1,
    });
    // Eco-Movement (TotalEnergies) writes 19 % VAT as "0.19…": 0.6639 net is 0.79
    expect(tariffs.get("d040a55f968f55110122dc1c64a6ea92")).toEqual({ currency: "EUR", kWh: 0.79 });
    // Tesla: several energy prices without saying when (times of day): a range
    expect(tariffs.get("db9da0ce7120475d93d2c64d70c77316")).toEqual({
      currency: "EUR",
      kWh: 0.47,
      kWhMax: 0.57,
    });
  });

  it("reads time prices per minute and skips contract tariffs", () => {
    const tariffs = parseOcpdbTariffs({
      items: [
        {
          original_id: "a",
          currency: "EUR",
          elements: [
            {
              price_components: [
                { type: "TIME", price: 0.1, tax_included: true },
                {
                  type: "FLAT",
                  price: 1,
                  taxes: [{ name: "VAT", percentage: "19" }],
                  tax_included: false,
                },
              ],
            },
          ],
        },
        { original_id: "b", currency: "EUR", type: "PROFILE_GREEN", elements: [] },
        { original_id: "c", currency: "euro", elements: [] },
      ],
    });
    expect(tariffs.get("a")).toEqual({ currency: "EUR", minute: 0.1, session: 1.19 });
    expect(tariffs.has("b")).toBe(false);
    expect(tariffs.has("c")).toBe(false);
  });

  it("counts restrictions that always hold, and leaves out net prices without a VAT rate", () => {
    const vat = [{ name: "VAT", percentage: "19" }];
    const tariffs = parseOcpdbTariffs({
      items: [
        // Eco-Movement: the normal price "from the first second", a fee after 4 hours
        {
          original_id: "eco",
          currency: "EUR",
          elements: [
            {
              price_components: [
                { type: "ENERGY", price: 0.42, taxes: vat, tax_included: false },
                { type: "TIME", price: 0, taxes: vat, tax_included: false },
              ],
              restrictions: { min_duration: 0 },
            },
            {
              price_components: [{ type: "TIME", price: 0.1, taxes: vat, tax_included: false }],
              restrictions: { min_duration: 14400 },
            },
          ],
        },
        // e-clearing.net: net, no rate: the consumer price is unknown
        {
          original_id: "net",
          currency: "EUR",
          elements: [{ price_components: [{ type: "ENERGY", price: 0.38, tax_included: false }] }],
        },
      ],
    });
    expect(tariffs.get("eco")).toEqual({ currency: "EUR", kWh: 0.5 });
    expect(tariffs.has("net")).toBe(false);
  });
});

describe("newer", () => {
  it("compares the APIs' two ways of writing a time as instants", () => {
    expect(newer("2026-12-06T08:08:49.854000+00:00", "2026-12-06T08:08:49Z")).toBe(true);
    expect(newer("2026-12-06T08:08:49Z", "2026-12-06T08:08:49.854000+00:00")).toBe(false);
    expect(newer("2026-12-06T09:00:00+01:00", "2026-12-06T07:59:59Z")).toBe(true);
  });
});

describe("OCPDB locations", () => {
  const tariffs = parseOcpdbTariffs(fixture("ocpdb-tariffs.json"));

  it("counts free charge points per plug, with the price and who published it", () => {
    const site = parseOcpdbLocation(byId("308744"), enbw, tariffs);
    expect(site?.loc).toMatchObject({
      id: "ocpdb:308744",
      source: "ocpdb",
      publisher: "EnBW (CC BY 4.0)",
      lngLat: [9.611829, 48.718544],
    });
    expect(site?.evses.map((e) => e.id)).toContain("DEEBWE9140811");
    const ccs = site?.loc.connectors.find((c) => c.plug === "ccs");
    expect(ccs).toMatchObject({ dc: true, powerKw: 150, price: { currency: "EUR", kWh: 0.79 } });
    const total = site?.loc.connectors.reduce((n, c) => n + c.total, 0);
    expect(total).toBe(4);
    for (const c of site?.loc.connectors ?? []) expect(c.available).toBeLessThanOrEqual(c.total);
    expect(site?.loc.updated).toMatch(/^2026-/);
  });

  it("leaves out Tesla's ', Germany' and names equal to the operator", () => {
    const site = parseOcpdbLocation(byId("315318"), { ...enbw, uid: "datex2_tesla" }, tariffs);
    expect(site?.loc.name).toBe("Jettingen");
    expect(site?.loc.operator).toBe("Tesla, Inc.");
    expect(site?.loc.connectors[0]?.price).toEqual({ currency: "EUR", kWh: 0.47, kWhMax: 0.57 });
  });

  it("has no live count where the operator reports no state, and skips removed points", () => {
    const unknown = parseOcpdbLocation(byId("332989"), enbw);
    expect(unknown?.loc.connectors[0]?.available).toBeUndefined();
    expect(unknown?.loc.updated).toBeUndefined();
    expect(parseOcpdbLocation(byId("360410"), enbw)).toBeUndefined();
  });

  it("keeps the plugs of a triple charger apart", () => {
    const site = parseOcpdbLocation(byId("331360"), enbw);
    const plugs = new Set(site?.loc.connectors.map((c) => c.plug));
    expect(plugs).toEqual(new Set(["ccs", "type2", "chademo"]));
  });

  it("applies new states from the DATEX II status publication", () => {
    const site = parseOcpdbLocation(byId("308744"), enbw);
    if (!site) throw new Error("no site");
    for (const e of site.evses) e.status = "CHARGING";
    recount(site);
    expect(site.loc.connectors.reduce((n, c) => n + (c.available ?? 0), 0)).toBe(0);
    const { sites, states } = parseOcpdbRealtime(fixture("ocpdb-realtime.json"));
    expect(sites).toBe(1);
    expect(states.length).toBe(4);
    for (const s of states) {
      const e = site.evses.find((x) => x.id === s.id);
      if (e && s.status) e.status = s.status;
    }
    recount(site);
    expect(site.loc.connectors.reduce((n, c) => n + (c.available ?? 0), 0)).toBe(
      states.filter((s) => s.status === "AVAILABLE").length,
    );
  });

  it("gives a group no count while one of its charge points reports nothing", () => {
    const site = parseOcpdbLocation(byId("308744"), enbw);
    if (!site) throw new Error("no site");
    for (const e of site.evses) e.status = "CHARGING";
    const first = site.evses[0];
    if (first) delete first.status;
    recount(site);
    expect(site.loc.connectors[0]?.available).toBeUndefined();
  });

  it("counts each charge point once: two same sockets, listed twice, UNKNOWN keeps its time", () => {
    const raw = byId("308744");
    const [a, b, c] = raw.evses ?? [];
    if (!a?.connectors || !b || !c) throw new Error("no evses");
    // one charge point with two identical sockets charges one car
    a.connectors = [...a.connectors, ...a.connectors];
    // Eco-Movement lists some charge points twice, one copy months old: the newer counts
    b.status = "CHARGING";
    b.status_last_updated = "2026-12-09T10:00:00Z";
    raw.evses?.push({ ...b, status: "AVAILABLE", status_last_updated: "2026-05-01T00:00:00Z" });
    // a newer "don't know" keeps its time, so an older "free" isn't merged back over it
    c.status = "UNKNOWN";
    c.status_last_updated = "2026-12-09T11:00:00Z";
    const site = parseOcpdbLocation(raw, enbw);
    expect(site?.evses).toHaveLength(4);
    expect(site?.loc.connectors.reduce((n, g) => n + g.total, 0)).toBe(4);
    expect(site?.evses.find((e) => e.id === "DEEBWE9140812")?.status).toBe("CHARGING");
    const unknown = site?.evses.find((e) => e.id === "DEEBWE9140821");
    expect(unknown?.status).toBeUndefined();
    expect(unknown?.at).toBe("2026-12-09T11:00:00Z");
    // and with a point unknown, no count and no "reported …" time
    expect(site?.loc.connectors[0]?.available).toBeUndefined();
    expect(site?.loc.updated).toBeUndefined();
  });

  it("keeps the newer of two records of one charge point, even with other plugs", () => {
    const raw = byId("308744");
    const [a, b] = raw.evses ?? [];
    if (!a?.connectors?.[0] || !b) throw new Error("no evses");
    // Kaufland: the same id as a Type 2 11 kW record from August and the current one
    a.status_last_updated = "2026-12-02T10:00:00Z";
    raw.evses?.push({
      ...a,
      status: "AVAILABLE",
      status_last_updated: "2026-08-03T10:00:00Z",
      connectors: [
        {
          ...a.connectors[0],
          standard: "IEC_62196_T2",
          power_type: "AC_3_PHASE",
          max_electric_power: 11000,
        },
      ],
    });
    // an UNKNOWN whose record was only edited: no report time
    b.status = "UNKNOWN";
    delete b.status_last_updated;
    const site = parseOcpdbLocation(raw, enbw);
    if (!site) throw new Error("no site");
    expect(site.evses).toHaveLength(4);
    expect(site.loc.connectors.map((c) => c.plug)).toEqual(["ccs"]);
    expect(site.evses.find((e) => e.id === "DEEBWE9140812")?.at).toBeUndefined();
  });

  it("dates a site by the reports behind the counts it shows", () => {
    const raw = byId("308744");
    const [a] = raw.evses ?? [];
    if (!a?.connectors?.[0]) throw new Error("no evses");
    // a Type 2 group without a count (one point reports, one doesn't), a CCS group with one
    const type2 = { ...a.connectors[0], standard: "IEC_62196_T2", power_type: "AC_3_PHASE" };
    raw.evses?.push(
      {
        ...a,
        uid: "t2a",
        evse_id: "DE*EBW*E9*1",
        status: "CHARGING",
        status_last_updated: "2099-01-01T00:00:00Z",
        connectors: [type2],
      },
      { ...a, uid: "t2b", evse_id: "DE*EBW*E9*2", status: "UNKNOWN", connectors: [type2] },
    );
    const site = parseOcpdbLocation(raw, enbw);
    expect(site?.loc.connectors.find((c) => c.plug === "type2")?.available).toBeUndefined();
    expect(site?.loc.updated).toBeDefined();
    expect(site?.loc.updated).not.toBe("2099-01-01T00:00:00Z");
  });

  it("gives no price where a connector's ad-hoc tariffs disagree", () => {
    const raw = byId("308744");
    for (const e of raw.evses ?? []) for (const c of e.connectors ?? []) c.tariff_ids = ["a", "b"];
    const both = (b: number) =>
      new Map([
        ["a", { currency: "EUR", kWh: 0.69 }],
        ["b", { currency: "EUR", kWh: b }],
      ]);
    // Emobility East: €0.69 and €0.59 for one connector
    expect(parseOcpdbLocation(raw, enbw, both(0.59))?.loc.connectors[0]?.price).toBeUndefined();
    expect(parseOcpdbLocation(raw, enbw, both(0.69))?.loc.connectors[0]?.price?.kWh).toBe(0.69);
  });
});

describe("register entries a live feed has", () => {
  // a register row whose charge points carry EnBW's EVSE ids, and one without
  const header = `${"x;".repeat(46)}\n`.repeat(10);
  const row = (id: string, lat: string, evse1: string, evse2: string) =>
    `${id};EnBW mobility+ AG und Co.KG;EnBW;In Betrieb;Schnellladeeinrichtung;2;300;01.01.2024;Weg;1;;73033;Göppingen;Göppingen;Baden-Württemberg;${lat};9,611829;;;;;;;DC Kupplung Combo, CCS;150;${evse1};;DC Kupplung Combo, CCS;150;${evse2};;;;;;;;;;;;;;;;\n`;

  it("leaves out the register's entry where the live feed has its charge points", () => {
    const register = parseBnetza(
      header +
        row("1", "48,718544", "DE*EBW*E914081*1", "DE*EBW*E914081*2") +
        row("2", "48,8", "DE*XYZ*E1*1", ""),
    );
    expect(register.length).toBe(2);
    const store = new ChargingStore("test");
    store.set("bnetza", register);
    expect(store.inBbox(9.6, 48.7, 9.62, 48.81).locations).toHaveLength(2);
    const site = parseOcpdbLocation(byId("308744"), enbw);
    if (!site) throw new Error("no site");
    store.set("ocpdb", [site.loc], new Date(), new Map(site.evses.map((e) => [e.id, site.loc])));
    const ids = store.inBbox(9.6, 48.7, 9.62, 48.81).locations.map((l) => l.id);
    expect(ids.sort()).toEqual(["bnetza:2", "ocpdb:308744"]);
    expect(store.hiddenRegister).toBe(1);
    // the store's own field isn't sent
    for (const l of store.inBbox(9.6, 48.7, 9.62, 48.81).locations)
      expect(Object.keys(l)).not.toContain("evseIds");
  });

  it("drops the ids of register rows merged into one site when a row has none", () => {
    const merged = parseBnetza(
      `${header}${row("6", "48,718544", "DE*EBW*E914081*1", "DE*EBW*E914081*2")}${row("7", "48,718544", "", "")}`,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.connectors.reduce((n, c) => n + c.total, 0)).toBe(4);
    expect(Object.keys(merged[0] ?? {})).not.toContain("evseIds");
  });

  it("keeps entries the ids don't cover: a point without one, far away, or AC in the feed", () => {
    const site = parseOcpdbLocation(byId("308744"), enbw);
    if (!site) throw new Error("no site");
    const store = new ChargingStore("test");
    store.set(
      "bnetza",
      parseBnetza(
        header +
          // one of two points has an id (400 m away), both ids but 20 km away
          row("3", "48,7222", "DE*EBW*E914081*1", "") +
          row("4", "48,9", "DE*EBW*E914081*1", "DE*EBW*E914081*2"),
      ),
    );
    store.set("ocpdb", [site.loc], new Date(), new Map(site.evses.map((e) => [e.id, site.loc])));
    expect(store.hiddenRegister).toBe(0);
    // the feed lists the register's CCS points as AC: the register's fast charger stays
    const ac = {
      ...site.loc,
      connectors: site.loc.connectors.map((c) => ({ ...c, plug: "type2" as const, dc: false })),
    };
    store.set(
      "bnetza",
      parseBnetza(`${header}${row("5", "48,718544", "DE*EBW*E914081*1", "DE*EBW*E914081*2")}`),
    );
    store.set("ocpdb", [ac], new Date(), new Map(site.evses.map((e) => [e.id, ac])));
    expect(store.hiddenRegister).toBe(0);
  });
});

describe("sameOperator", () => {
  it("matches how the register and the feeds write one company", () => {
    expect(sameOperator("EnBW mobility+ AG und Co.KG", "ENBW")).toBe(true);
    expect(sameOperator("EWE Go GmbH", "DE*EWE")).toBe(true);
    expect(sameOperator("Tesla Germany GmbH", "Tesla, Inc.")).toBe(true);
    expect(sameOperator("Stadtwerke Düsseldorf AG", "Ladenetz")).toBe(false);
    expect(sameOperator("E.ON Drive GmbH", "EnBW")).toBe(false);
    expect(sameOperator(undefined, "EnBW")).toBe(false);
  });
});

describe("register entries next to a live location", () => {
  const at = (
    id: string,
    source: "bnetza" | "ocpdb",
    northM: number,
    operator?: string,
  ): ChargeLocation => ({
    id,
    source,
    lngLat: [9.6, 48.7 + northM / 110_540],
    connectors: [{ plug: "type2", powerKw: 22, dc: false, total: 2 }],
    ...(operator ? { operator } : {}),
  });

  it("leaves out the same operator within 50 m and any operator within 15 m", () => {
    const store = new ChargingStore("test");
    store.set("ocpdb", [at("live", "ocpdb", 0, "ENBW")], new Date(), new Map());
    store.set("bnetza", [
      at("same-op-40m", "bnetza", 40, "EnBW mobility+ AG und Co.KG"),
      at("other-op-10m", "bnetza", 10, "Stadtwerke Göppingen"),
      at("other-op-40m", "bnetza", 40, "Stadtwerke Göppingen"),
      at("same-op-80m", "bnetza", 80, "EnBW mobility+ AG und Co.KG"),
      at("person-10m", "bnetza", -10),
    ]);
    const ids = store.inBbox(9.59, 48.69, 9.61, 48.71).locations.map((l) => l.id);
    expect(ids.sort()).toEqual(["live", "other-op-40m", "same-op-80m"]);
    expect(store.hiddenRegister).toBe(3);
  });

  it("reindexes only dependent feeds and keeps cell order after replacing a source", () => {
    const store = new ChargingStore("test");
    const box = () => store.inBbox(9.59, 48.69, 9.61, 48.71).locations.map((l) => l.id);
    const line: [number, number][] = [[9.6, 48.7]];
    const nearby = () => store.along(line, 100, 0, 2).locations.map((l) => l.id);
    store.set("bnetza", [at("static", "bnetza", 0)]);
    store.set("bfe", [{ ...at("swiss", "ocpdb", 0), source: "bfe" }]);
    store.set("ocpdb", [at("live", "ocpdb", 0)]);
    expect(box()).toEqual(["swiss", "live"]);
    store.set("bfe", [{ ...at("update", "ocpdb", 0), source: "bfe" }]);
    expect(nearby()).toEqual(["update", "live"]);
    expect(store.along(line, 100, 0, 2, new Set(["ocpdb"])).locations.map((l) => l.id)).toEqual([
      "live",
    ]);
    store.set("ocpdb", []);
    expect(box()).toEqual(["static", "update"]);
    expect(nearby()).toEqual(["static", "update"]);
  });

  it("keeps a register fast charger next to a live location without DC", () => {
    const store = new ChargingStore("test");
    store.set("ocpdb", [at("live-ac", "ocpdb", 0, "Stadtwerke")], new Date(), new Map());
    const fast = {
      ...at("gp-joule-hpc", "bnetza", 14, "GP Joule Connect GmbH"),
      connectors: [{ plug: "ccs" as const, powerKw: 150, dc: true, total: 2 }],
    };
    store.set("bnetza", [fast]);
    const ids = store.inBbox(9.59, 48.69, 9.61, 48.71).locations.map((l) => l.id);
    expect(ids.sort()).toEqual(["gp-joule-hpc", "live-ac"]);
  });
});

describe("OcpdbFeed", () => {
  const api = (overrides: Record<string, unknown> = {}) => {
    const calls: string[] = [];
    let limited = 1;
    const impl = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url.replace("https://api.mobidata-bw.de/ocpdb/api/public", ""));
      const path = new URL(url).pathname;
      for (const [k, v] of Object.entries(overrides))
        if (path.endsWith(k)) return new Response(JSON.stringify(v));
      if (path.endsWith("/v1/sources"))
        return new Response(JSON.stringify(fixture("ocpdb-sources.json")));
      if (path.endsWith("/ocpi/3.0/tariffs")) {
        // the bulk limit: the first try is refused
        if (limited-- > 0) return new Response("Too many bulk requests.", { status: 429 });
        return new Response(JSON.stringify(fixture("ocpdb-tariffs.json")));
      }
      if (path.endsWith("/v1/locations")) {
        const source = new URL(url).searchParams.get("source_uid");
        const items = locations().filter((l) => l.source === source);
        return new Response(
          JSON.stringify({ items, total_count: items.length, next_offset: null }),
        );
      }
      if (path.endsWith("/datex/v3.5/json/realtime"))
        return new Response(JSON.stringify(fixture("ocpdb-realtime.json")));
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    return { impl, calls };
  };

  it("takes a snapshot, waits out a 429, keeps it on disk and applies state changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-ocpdb-"));
    const { impl, calls } = api();
    const store = new ChargingStore("test");
    const feed = new OcpdbFeed(store, "test", impl, dir, { retryMs: 1 });
    await feed.snapshot();
    expect(calls.filter((c) => c.startsWith("/ocpi/3.0/tariffs"))).toHaveLength(2);
    // sources without a licence (eulektro) aren't asked for
    expect(calls.some((c) => c.includes("eulektro"))).toBe(false);
    expect(feed.size.sites).toBe(4);
    const box = store.inBbox(9.6, 48.7, 9.62, 48.73);
    const enbwSite = box.locations.find((l) => l.id === "ocpdb:308744");
    expect(enbwSite?.connectors.some((c) => c.price?.kWh === 0.79)).toBe(true);
    expect(box.fetched.ocpdb).toBeDefined();

    // the status publication: one small request without offset (no bulk request)
    const loc = enbwSite as NonNullable<typeof enbwSite>;
    const changed = await feed.poll();
    expect(changed).toBeGreaterThanOrEqual(0);
    const poll = calls.find((c) => c.startsWith("/datex/"));
    expect(poll).toMatch(/evse_status_last_updated_since=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/);
    expect(poll).toMatch(/limit=499/);
    expect(poll).not.toMatch(/offset=/);
    const after = store.inBbox(9.6, 48.7, 9.62, 48.73).locations.find((l) => l.id === loc.id);
    expect(after?.connectors.reduce((n, c) => n + (c.available ?? 0), 0)).toBe(4);

    // big and late sources on their own (EnBW with a longer look-back), the others together
    const polls = calls.filter((c) => c.startsWith("/datex/"));
    const uidsOf = (c: string) => new URL(`http://x${c}`).searchParams.get("source_uids");
    expect(polls.map(uidsOf).sort()).toEqual([
      "datex2_chargecloud",
      "datex2_e_clearing_net,datex2_tesla",
      "datex2_enbw",
    ]);
    const sinceOf = (c: string) =>
      Date.parse(new URL(`http://x${c}`).searchParams.get("evse_status_last_updated_since") ?? "");
    const late = polls.find((c) => uidsOf(c) === "datex2_enbw") ?? "";
    const others = polls.find((c) => uidsOf(c) === "datex2_chargecloud") ?? "";
    expect(sinceOf(others) - sinceOf(late)).toBeGreaterThanOrEqual(400_000);

    // a restart starts from the saved snapshot
    const again = new OcpdbFeed(new ChargingStore("test"), "test", impl, dir);
    expect(again.loadCached()).toBe(true);
    expect(again.size.sites).toBe(4);
  });

  it("accepts exactly one complete, paged or legacy UTF-8 snapshot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-ocpdb-pages-"));
    try {
      const file = join(dir, "charging-ocpdb.json");
      const template = byId("308744");
      const items = Array.from({ length: 1001 }, (_, i) => ({
        ...template,
        id: i,
        name: `Ladesäule ${i} 🚗`,
        evses: template.evses?.map((e, j) => ({ ...e, evse_id: `DE*${i}*${j}` })),
      }));
      const { impl } = api({ "/v1/locations": { items } });
      const fresh = new OcpdbFeed(new ChargingStore("test"), "test", impl, dir, { retryMs: 1 });
      await fresh.snapshot();
      expect(fresh.size.sites).toBe(items.length);
      const text = readFileSync(file, "utf8");
      expect(text.length).toBeGreaterThan(256 * 1024);
      const old = JSON.parse(text);
      expect(old.sites.at(-1).loc.name).toBe("Ladesäule 1000 🚗");
      for (const payload of [text, JSON.stringify(old)]) {
        writeFileSync(file, `${payload}\n`);
        const store = new ChargingStore("test");
        const restored = new OcpdbFeed(store, "test", impl, dir);
        expect(restored.loadCached()).toBe(true);
        expect(restored.size).toEqual(fresh.size);
        expect(store.inBbox(9.6, 48.7, 9.62, 48.73, 1100).locations.at(-1)?.name).toBe(
          "Ladesäule 1000 🚗",
        );
      }
      for (const payload of [text.slice(0, -2), `${text}\n{}`, `${JSON.stringify(old)}\n{}`]) {
        writeFileSync(file, payload);
        const broken = new OcpdbFeed(new ChargingStore("test"), "test", impl, dir);
        expect(broken.loadCached()).toBe(false);
        expect(broken.size.sites).toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows no live count for a source that stopped sending states, until a snapshot after it restarts", async () => {
    const sources = fixture("ocpdb-sources.json");
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    for (const s of sources.items)
      s.realtime_data_updated_at = s.uid === "datex2_enbw" ? daysAgo(3) : daysAgo(0);
    const { impl } = api({ "/v1/sources": sources });
    const dir = mkdtempSync(join(tmpdir(), "owm-ocpdb-"));
    let store = new ChargingStore("test");
    let feed = new OcpdbFeed(store, "test", impl, dir, { retryMs: 1 });
    await feed.snapshot();
    const enbwSite = () =>
      store.inBbox(9.6, 48.7, 9.62, 48.73).locations.find((l) => l.id === "ocpdb:308744");
    expect(enbwSite()?.connectors.every((c) => c.available === undefined)).toBe(true);
    expect(enbwSite()?.connectors.some((c) => c.price?.kWh === 0.79)).toBe(true);
    // the others stay live (a chargecloud site)
    const other = store.inBbox(14.06, 52.33, 14.08, 52.34).locations;
    expect(other.some((l) => l.connectors.some((c) => c.available !== undefined))).toBe(true);
    // single reports after a restart would read as "0 of 4 free": polls leave the site alone,
    // also after a restart from the cache
    await feed.poll();
    expect(enbwSite()?.connectors.every((c) => c.available === undefined)).toBe(true);
    store = new ChargingStore("test");
    feed = new OcpdbFeed(store, "test", impl, dir, { retryMs: 1 });
    expect(feed.loadCached()).toBe(true);
    await feed.poll();
    expect(enbwSite()?.connectors.every((c) => c.available === undefined)).toBe(true);
    // the next snapshot after EnBW sends states again brings them back
    for (const s of sources.items) s.realtime_data_updated_at = daysAgo(0);
    await feed.snapshot();
    expect(enbwSite()?.connectors.some((c) => c.available !== undefined)).toBe(true);
  });

  it("changes a charge point when its newer state arrives", async () => {
    const { impl } = api({
      "/datex/v3.5/json/realtime": {
        payload: {
          aegiEnergyInfrastructureStatusPublication: {
            energyInfrastructureSiteStatus: [
              {
                energyInfrastructureStationStatus: [
                  {
                    refillPointStatus: [
                      {
                        aegiRefillPointStatus: {
                          reference: { idG: "DE*EBW*E914081*1" },
                          lastUpdated: "2099-01-01T00:00:00Z",
                          status: { value: "charging" },
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    });
    const store = new ChargingStore("test");
    const feed = new OcpdbFeed(store, "test", impl, undefined, { retryMs: 1 });
    await feed.snapshot();
    const free = () =>
      store
        .inBbox(9.6, 48.7, 9.62, 48.73)
        .locations.find((l) => l.id === "ocpdb:308744")
        ?.connectors.reduce((n, c) => n + (c.available ?? 0), 0) ?? -1;
    const before = free();
    expect(await feed.poll()).toBe(1);
    expect(free()).toBe(before - 1);
    // the same report again changes nothing
    expect(await feed.poll()).toBe(0);
    // nor does the next snapshot, whose page is older than the state the poll brought
    await feed.snapshot();
    expect(free()).toBe(before - 1);
  });

  it("shows a site that two hubs repeat once, the one with prices", async () => {
    // e-clearing.net and Eco-Movement both carry some operators' charge points; here an
    // earlier source (chargecloud) repeats EnBW's site without its tariffs
    const twice = locations().filter((l) => l.source === "datex2_enbw");
    const copy = twice.map((l) => ({
      ...l,
      id: 999_000 + Number(l.id),
      source: "datex2_chargecloud",
      evses: l.evses?.map((e) => ({
        ...e,
        connectors: e.connectors?.map(({ tariff_ids: _, ...c }) => c),
      })),
    }));
    const { impl } = api();
    const both = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (
        url.pathname.endsWith("/v1/locations") &&
        url.searchParams.get("source_uid") === "datex2_chargecloud"
      ) {
        const own = locations().filter((l) => l.source === "datex2_chargecloud");
        return new Response(JSON.stringify({ items: [...copy, ...own], next_offset: null }));
      }
      return impl(input, init);
    }) as typeof fetch;
    const store = new ChargingStore("test");
    const feed = new OcpdbFeed(store, "test", both, undefined, { retryMs: 1 });
    await feed.snapshot();
    const here = store.inBbox(9.6, 48.7, 9.62, 48.73).locations;
    expect(here.map((l) => l.id)).toEqual(["ocpdb:308744"]);
    expect(here[0]?.connectors.some((c) => c.price?.kWh === 0.79)).toBe(true);
  });

  it("gives a site that shares some charge points with an earlier one no state for them", async () => {
    // a later hub repeats EnBW's site, all free, plus one charge point of its own
    const [enbwSite] = locations().filter((l) => String(l.id) === "308744");
    if (!enbwSite?.evses) throw new Error("no site");
    const own = { ...enbwSite.evses[0], uid: "own-1", evse_id: "DE*XYZ*E1*1" };
    const copy = {
      ...enbwSite,
      id: 999_308_744,
      source: "datex2_chargecloud",
      // without prices, so EnBW's own site ranks first
      evses: [...enbwSite.evses, own].map((e) => ({
        ...e,
        status: "AVAILABLE",
        connectors: e.connectors?.map(({ tariff_ids: _, ...c }) => c),
      })),
    };
    const { impl } = api();
    const both = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (
        url.pathname.endsWith("/v1/locations") &&
        url.searchParams.get("source_uid") === "datex2_chargecloud"
      )
        return new Response(JSON.stringify({ items: [copy], next_offset: null }));
      return impl(input, init);
    }) as typeof fetch;
    const store = new ChargingStore("test");
    await new OcpdbFeed(store, "test", both, undefined, { retryMs: 1 }).snapshot();
    const here = store.inBbox(9.6, 48.7, 9.62, 48.73).locations;
    const later = here.find((l) => l.id === "ocpdb:999308744");
    expect(later?.connectors.length).toBeGreaterThan(0);
    expect(later?.connectors.every((c) => c.available === undefined)).toBe(true);
  });

  it.each([
    [503, /503/],
    [429, /refused/],
  ])(
    "shows the states a poll applied even when a later request fails (%i)",
    async (status, error) => {
      // EnBW's group reports a charge point now charging, the last group's request fails
      const charging = {
        payload: {
          aegiEnergyInfrastructureStatusPublication: {
            energyInfrastructureSiteStatus: [
              {
                energyInfrastructureStationStatus: [
                  {
                    refillPointStatus: [
                      {
                        aegiRefillPointStatus: {
                          reference: { idG: "DE*EBW*E914081*1" },
                          lastUpdated: "2099-01-01T00:00:00Z",
                          status: { value: "charging" },
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      };
      const { impl } = api({ "/datex/v3.5/json/realtime": charging });
      let failing = false;
      const flaky = (async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (
          failing &&
          url.pathname.endsWith("/realtime") &&
          url.searchParams.get("source_uids")?.includes("datex2_tesla")
        )
          return new Response("unavailable", { status });
        return impl(input, init);
      }) as typeof fetch;
      const store = new ChargingStore("test");
      const feed = new OcpdbFeed(store, "test", flaky, undefined, { retryMs: 1 });
      await feed.snapshot();
      const free = () =>
        store
          .inBbox(9.6, 48.7, 9.62, 48.73)
          .locations.find((l) => l.id === "ocpdb:308744")
          ?.connectors.reduce((n, c) => n + (c.available ?? 0), 0) ?? -1;
      const before = free();
      failing = true;
      await expect(feed.poll()).rejects.toThrow(error);
      expect(free()).toBe(before - 1);
    },
  );

  it("doesn't wait for a refused second page of state changes", async () => {
    const full = fixture("ocpdb-realtime.json");
    const pub = full.payload.aegiEnergyInfrastructureStatusPublication;
    const site = pub.energyInfrastructureSiteStatus[0];
    pub.energyInfrastructureSiteStatus = Array.from({ length: 499 }, () => site);
    const { impl } = api({ "/datex/v3.5/json/realtime": full });
    const refused: string[] = [];
    const refusing = (async (input: string | URL, init?: RequestInit) => {
      if (String(input).includes("/datex/") && String(input).includes("offset=")) {
        refused.push(String(input));
        return new Response("Too many bulk requests.", { status: 429 });
      }
      return impl(input, init);
    }) as typeof fetch;
    const feed = new OcpdbFeed(new ChargingStore("test"), "test", refusing, undefined, {
      retryMs: 1,
    });
    await feed.snapshot();
    await feed.poll();
    // one refused second page per request group (3), none tried again
    expect(refused).toHaveLength(3);
    expect(new Set(refused).size).toBe(3);
  });
});
