import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  BFE_STATES_MAX_AGE_MS,
  BfeFeed,
  bfePosition,
  bfeStreet,
  parseBfeData,
  parseBfeStatus,
  withStates,
} from "../src/charging/bfe.ts";
import { ChargingStore } from "../src/charging/store.ts";
import { createApp } from "../src/server.ts";

// hand-written in the structure of the SFOE's OICP files (the terms ask before commercial reuse)
const read = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name));

describe("Swiss charging points (BFE, OICP)", () => {
  const sites = parseBfeData(read("bfe-data.json"));

  it("groups charge points into sites and leaves out private ones and those without a position", () => {
    expect(sites.map((s) => s.location.id)).toEqual([
      "bfe:CH*EXA@8.53512,47.37524",
      "bfe:CH*EXB@6.14320,46.20440",
    ]);
    const [zurich, geneva] = sites;
    expect(zurich?.location).toMatchObject({
      lngLat: [8.535116, 47.375245],
      name: "Parkhaus Beispiel",
      operator: "Example Energie AG",
      address: "Beispielgasse 1, 8001 Zürich",
      source: "bfe",
      // the CCS + CHAdeMO charge point is in both groups: either plug filter finds it
      connectors: [
        { plug: "ccs", powerKw: 150, dc: true, total: 1 },
        { plug: "chademo", powerKw: 150, dc: true, total: 1 },
        { plug: "type2", powerKw: 22, dc: false, total: 2 },
      ],
    });
    // power from amperage and voltage when the file has none; the Swiss socket next to the
    // Type 2 one is no extra group
    expect(geneva?.location.connectors).toEqual([
      { plug: "type2", powerKw: 3.7, dc: false, total: 1 },
    ]);
    expect(geneva?.location.name).toBe("Exemple");
    // OICP's separate house number
    expect(geneva?.location.address).toBe("Rue de l'Exemple 3, 1201 Genève");
  });

  it("joins an operator's charge points a few metres apart into one site", () => {
    const record = (id: string, pos: string, plug = "Type 2 Outlet") => ({
      EvseID: id,
      Accessibility: "Free publicly accessible",
      GeoCoordinates: { Google: pos },
      Plugs: [plug],
      ChargingFacilities: [{ power: "22.0", powertype: "AC_3_PHASE" }],
    });
    const file = (records: unknown[], operator = "CH*EXA") => ({
      OperatorID: operator,
      OperatorName: operator,
      EVSEDataRecord: records,
    });
    const json = JSON.stringify({
      EVSEData: [
        file([
          record("CH*EXA*E1", "47.37524 8.53512"),
          record("CH*EXA*E2", "47.37528 8.53515"), // 5 m away
          record("CH*EXA*E3", "47.37540 8.53512"), // 18 m away
          record("CH*EXA*E4", "47.37560 8.53512"), // 40 m: another site
        ]),
        file([record("CH*EXB*E1", "47.37525 8.53513")], "CH*EXB"), // another operator
        // a roaming partner's copy of a point: not a second station
        file([record("CH*EXA*E4", "47.37575 8.53512")], "CH*360"),
        // a first copy without a usable position doesn't hide a later one with a position
        file([record("CH*EXC*E1", "0 0")], "CH*360"),
        file([record("CH*EXC*E1", "46.20440 6.14320")], "CH*EXC"),
        // a roaming copy first, the owner's later: the owner's position and operator
        file([record("CH*EXD*E1", "46.95000 7.45000")], "CH*360"),
        file([record("CH*EXD*E1", "46.94800 7.44000")], "CH*EXD"),
      ],
    });
    const merged = parseBfeData(new TextEncoder().encode(json));
    expect(merged.map((s) => [s.location.id, s.evses])).toEqual([
      ["bfe:CH*EXA@8.53512,47.37524", [["CHEXAE1", "CHEXAE2", "CHEXAE3"]]],
      ["bfe:CH*EXA@8.53512,47.37560", [["CHEXAE4"]]],
      ["bfe:CH*EXB@8.53513,47.37525", [["CHEXBE1"]]],
      ["bfe:CH*EXC@6.14320,46.20440", [["CHEXCE1"]]],
      ["bfe:CH*EXD@7.44000,46.94800", [["CHEXDE1"]]],
    ]);
    expect(merged[0]?.location.connectors[0]?.total).toBe(3);
  });

  it("lets the owner's private copy win, skips records of an odd shape, computes three phases", () => {
    const op = (operator: string, records: unknown[]) => ({
      OperatorID: operator,
      OperatorName: operator,
      EVSEDataRecord: records,
    });
    const rec = (id: string, access: string, extra: object = {}) => ({
      EvseID: id,
      Accessibility: access,
      GeoCoordinates: { Google: "47.37524 8.53512" },
      Plugs: ["Type 2 Outlet"],
      ChargingFacilities: [{ power: "11", powertype: "AC_3_PHASE" }],
      ...extra,
    });
    const parse = (data: unknown[]) =>
      parseBfeData(new TextEncoder().encode(JSON.stringify({ EVSEData: data })));
    // a partner's public copy of a company charger: not public
    for (const order of [
      [
        op("CH*360", [rec("CH*EXA*E1", "Free publicly accessible")]),
        op("CH*EXA", [rec("CH*EXA*E1", "Restricted access")]),
      ],
      [
        op("CH*EXA", [rec("CH*EXA*E1", "Restricted access")]),
        op("CH*360", [rec("CH*EXA*E1", "Free publicly accessible")]),
      ],
    ])
      expect(parse(order)).toEqual([]);
    // records of an unexpected shape: what can be read of them is kept, a broken one is
    // skipped, never the whole file
    const odd = parse([
      null,
      op("CH*EXA", [
        null,
        rec("CH*EXA*E1", "Free publicly accessible", { Plugs: "Type 2 Outlet" }),
        rec("CH*EXA*E2", "Free publicly accessible", { ChargingFacilities: { power: 1 } }),
        null,
        rec("CH*EXA*E3", "Free publicly accessible", {
          ChargingFacilities: [{ Amperage: 32, Voltage: 400, powertype: "AC_3_PHASE" }],
        }),
      ]),
    ]);
    expect(odd.flatMap((s) => s.evses.flat()).sort()).toEqual(["CHEXAE1", "CHEXAE2", "CHEXAE3"]);
    // 32 A at 400 V between phases: 22 kW (whole kW from 10 on), not 38
    expect(odd[0]?.location.connectors).toContainEqual({
      plug: "type2",
      powerKw: 22,
      dc: false,
      total: 1,
    });
    // Tesla's own plug on a facility without a type: DC above AC's 43 kW
    const tesla = parse([
      op("CH*TSL", [
        rec("CH*TSL*E1", "Free publicly accessible", {
          Plugs: ["Tesla Connector"],
          ChargingFacilities: [{ power: 250, powertype: null }],
        }),
      ]),
    ]);
    expect(tesla[0]?.location.connectors).toEqual([
      { plug: "other", powerKw: 250, dc: true, total: 1 },
    ]);
  });

  it("swaps positions sent as longitude, latitude and drops those outside Switzerland", () => {
    expect(bfePosition("46.6691 7.873597")).toEqual([7.873597, 46.6691]);
    expect(bfePosition("7.873597 46.6691")).toEqual([7.873597, 46.6691]);
    expect(bfePosition("47.141 9.5215")).toEqual([9.5215, 47.141]); // Vaduz
    expect(bfePosition("50 -15")).toBeUndefined();
    // OICP's "Google" format allows a comma too
    expect(bfePosition("46.6691,7.873597")).toEqual([7.873597, 46.6691]);
    expect(bfePosition("46.6691, 7.873597")).toEqual([7.873597, 46.6691]);
    expect(bfePosition("35.9 14.5")).toBeUndefined(); // Malta
    expect(bfePosition("0 0")).toBeUndefined();
    expect(bfePosition("")).toBeUndefined();
  });

  it("adds the house number where it is one and the street doesn't end in it", () => {
    expect(bfeStreet("Via vers Mulins", "5")).toBe("Via vers Mulins 5");
    expect(bfeStreet("Hauptstrasse", "12a")).toBe("Hauptstrasse 12a");
    expect(bfeStreet("Bahnhofstrasse 12", "12")).toBe("Bahnhofstrasse 12");
    for (const junk of ["0", "00", "n/a", ".", "nan", "/", "A9", undefined])
      expect(bfeStreet("Passo del Bernina", junk)).toBe("Passo del Bernina");
    expect(bfeStreet(undefined, "5")).toBeUndefined();
  });

  it("counts free charge points; a group with an unknown state shows no count", () => {
    const states = parseBfeStatus(read("bfe-status.json"));
    expect(states.get("CHEXAE1002")).toBe("Occupied");
    const [zurich, geneva] = withStates(sites, states);
    expect(zurich?.connectors.map((c) => c.available)).toEqual([undefined, undefined, 1]);
    expect(geneva?.connectors.map((c) => c.available)).toEqual([0]);
    // one of the two Type 2 points without a state: not "0 of 2 free"
    const partly = new Map([["CHEXAE1002", "Occupied"]]);
    expect(withStates(sites, partly)[0]?.connectors[2]?.available).toBeUndefined();
    // a roaming partner's "Unknown" copy of a point doesn't hide the operator's known state,
    // in either order
    const copies = (first: string, second: string, owners = ["CH*360", "CH*361"]) =>
      parseBfeStatus(
        new TextEncoder().encode(
          JSON.stringify({
            EVSEStatuses: [
              {
                OperatorID: owners[0],
                EVSEStatusRecord: [{ EvseID: "CH*EXA*E1", EVSEStatus: first }],
              },
              {
                OperatorID: owners[1],
                EVSEStatusRecord: [{ EvseID: "CH*EXA*E1", EVSEStatus: second }],
              },
            ],
          }),
        ),
      ).get("CHEXAE1");
    expect(copies("Available", "Unknown")).toBe("Available");
    expect(copies("EvseNotFound", "Occupied")).toBe("Occupied");
    // of two known states the owning operator's, in either order
    expect(copies("Available", "Occupied", ["CH*360", "CH*EXA"])).toBe("Occupied");
    expect(copies("Occupied", "Available", ["CH*EXA", "CH*360"])).toBe("Occupied");
    expect(copies("Occupied", "Unknown", ["CH*360", "CH*EXA"])).toBe("Occupied");
    // records of another shape are skipped, not the file; ids as in the data file
    const odd = parseBfeStatus(
      new TextEncoder().encode(
        JSON.stringify({
          EVSEStatuses: [
            null,
            { OperatorID: "CH*EXA", EVSEStatusRecord: "none" },
            {
              OperatorID: "CH*EXA",
              EVSEStatusRecord: [
                null,
                { EvseID: 42, EVSEStatus: "Available" },
                { EvseID: " ch*exa*e7 ", EVSEStatus: "Available" },
              ],
            },
          ],
        }),
      ),
    );
    expect([...odd]).toEqual([["CHEXAE7", "Available"]]);
    // the parsed sites stay without states (the next status poll starts from them)
    expect(sites[0]?.location.connectors[1]?.available).toBeUndefined();
  });

  it("takes the states' age from the publisher's Last-Modified", async () => {
    const old = new Date(Date.now() - BFE_STATES_MAX_AGE_MS - 60_000).toUTCString();
    const fake = (async (url: string) =>
      url.includes("/status/")
        ? new Response(new Uint8Array(read("bfe-status.json")), {
            headers: { "last-modified": old },
          })
        : new Response(new Uint8Array(read("bfe-data.json")))) as unknown as typeof fetch;
    const store = new ChargingStore("test");
    const feed = new BfeFeed(store, "test", fake);
    await feed.refreshData();
    // a file that stopped being written: its counts are as stale as a failed poll's
    await feed.refreshStatus();
    const counts = store
      .inBbox(8.5, 47.3, 8.6, 47.4)
      .locations.flatMap((l) => l.connectors.map((c) => c.available));
    expect(counts).toEqual([undefined, undefined, undefined]);
  });

  it("drops the counts once the states are too old, keeping the sites", async () => {
    const files: Record<string, Buffer> = {
      data: read("bfe-data.json"),
      status: read("bfe-status.json"),
    };
    let statusDown = false;
    const fake = (async (url: string) => {
      if (url.includes("/status/")) {
        if (statusDown) return new Response("", { status: 502 });
        return new Response(new Uint8Array(files.status ?? []));
      }
      return new Response(new Uint8Array(files.data ?? []));
    }) as unknown as typeof fetch;
    const store = new ChargingStore("test");
    const feed = new BfeFeed(store, "test", fake);
    await feed.refreshData();
    await feed.refreshStatus();
    const free = () =>
      store
        .inBbox(8.5, 47.3, 8.6, 47.4)
        .locations.flatMap((l) => l.connectors.map((c) => c.available));
    expect(free()).toEqual([undefined, undefined, 1]);
    statusDown = true;
    await expect(feed.refreshStatus()).rejects.toThrow(/HTTP 502/);
    feed.publish(Date.now() + BFE_STATES_MAX_AGE_MS - 1000);
    expect(free()).toEqual([undefined, undefined, 1]);
    // a new download of the charge points doesn't bring old counts back either
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    feed.publish(Date.now() + BFE_STATES_MAX_AGE_MS + 1000);
    expect(free()).toEqual([undefined, undefined, undefined]);
    // said once in the log, not at each publish
    feed.publish(Date.now() + BFE_STATES_MAX_AGE_MS + 2000);
    expect(warn.mock.calls.filter(([m]) => /older than 15 min/.test(String(m)))).toHaveLength(1);
    warn.mockRestore();
    expect(store.inBbox(8.5, 47.3, 8.6, 47.4).locations).toHaveLength(1);
  });

  it("sends a client only the publishers it can credit; one that names none gets no BFE sites", async () => {
    const store = new ChargingStore("test");
    const feed = new BfeFeed(
      store,
      "test",
      (async () => new Response(new Uint8Array(read("bfe-data.json")))) as unknown as typeof fetch,
    );
    await feed.refreshData();
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      charging: store,
    } as never);
    const count = async (path: string) =>
      ((await (await app.request(path)).json()) as { locations: unknown[] }).locations.length;
    const bbox = "/v1/charging?bbox=8.5,47.3,8.6,47.4";
    const line = "/v1/charging/along?line=_hu_H_d{r@_vJ_vJ"; // (8.5,47.3) → (8.56,47.36)
    expect(await count(bbox)).toBe(0);
    expect(await count(`${bbox}&sources=ndw,chargy,ocpdb,bnetza,bfe`)).toBe(1);
    expect(await count(line)).toBe(0);
    expect(await count(`${line}&within=5000&sources=bfe`)).toBe(1);
  });

  // (ten hours of polls: seconds on a busy machine)
  it("downloads the charge points when the cached file is due, not at each start", {
    timeout: 60_000,
  }, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
    try {
      const dir = mkdtempSync(join(tmpdir(), "bfe-cache-"));
      const urls: string[] = [];
      const fake = (async (url: string) => {
        urls.push(url.includes("/status/") ? "status" : "data");
        return new Response(
          new Uint8Array(read(url.includes("/status/") ? "bfe-status.json" : "bfe-data.json")),
        );
      }) as unknown as typeof fetch;
      // a file downloaded two hours ago
      writeFileSync(join(dir, "charging-bfe-data.json"), read("bfe-data.json"));
      const twoHours = new Date(Date.now() - 2 * 3600_000);
      utimesSync(join(dir, "charging-bfe-data.json"), twoHours, twoHours);
      new BfeFeed(new ChargingStore("test"), "test", fake, dir).start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(urls).toEqual(["status"]);
      await vi.advanceTimersByTimeAsync(4 * 3600_000 - 1000);
      expect(urls.filter((u) => u === "data")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(6 * 3600_000);
      expect(urls.filter((u) => u === "data")).toHaveLength(2);
      rmSync(dir, { recursive: true, force: true });
    } finally {
      vi.useRealTimers();
    }
  });
});
