import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BFE_STATES_MAX_AGE_MS,
  BfeFeed,
  bfePosition,
  parseBfeData,
  parseBfeStatus,
  withStates,
} from "../src/charging/bfe.ts";
import { ChargingStore } from "../src/charging/store.ts";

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
  });

  it("swaps positions sent as longitude, latitude and drops those outside Switzerland", () => {
    expect(bfePosition("46.6691 7.873597")).toEqual([7.873597, 46.6691]);
    expect(bfePosition("7.873597 46.6691")).toEqual([7.873597, 46.6691]);
    expect(bfePosition("47.141 9.5215")).toEqual([9.5215, 47.141]); // Vaduz
    expect(bfePosition("50 -15")).toBeUndefined();
    expect(bfePosition("35.9 14.5")).toBeUndefined(); // Malta
    expect(bfePosition("0 0")).toBeUndefined();
    expect(bfePosition("")).toBeUndefined();
  });

  it("counts free charge points; a group with an unknown state shows no count", () => {
    const states = parseBfeStatus(read("bfe-status.json"));
    expect(states.get("CH*EXA*E1002")).toBe("Occupied");
    const [zurich, geneva] = withStates(sites, states);
    expect(zurich?.connectors.map((c) => c.available)).toEqual([undefined, undefined, 1]);
    expect(geneva?.connectors.map((c) => c.available)).toEqual([0]);
    // one of the two Type 2 points without a state: not "0 of 2 free"
    const partly = new Map([["CH*EXA*E1002", "Occupied"]]);
    expect(withStates(sites, partly)[0]?.connectors[2]?.available).toBeUndefined();
    // the parsed sites stay without states (the next status poll starts from them)
    expect(sites[0]?.location.connectors[1]?.available).toBeUndefined();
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
    feed.publish(Date.now() + BFE_STATES_MAX_AGE_MS + 1000);
    expect(free()).toEqual([undefined, undefined, undefined]);
    expect(store.inBbox(8.5, 47.3, 8.6, 47.4).locations).toHaveLength(1);
  });
});
