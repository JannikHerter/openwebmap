import { readFileSync } from "node:fs";
import { join } from "node:path";
import { distanceM } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import {
  type EismoinfoRestriction,
  parseEismoinfo,
  parsePolyline,
} from "../src/sources/eismoinfo.ts";
import {
  counterSnapshot,
  type EismoinfoCounter,
  parseCounter,
} from "../src/sources/eismoinfo-flow.ts";
import type { MatchedEdge } from "../src/valhalla.ts";

const load = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const restrictions: EismoinfoRestriction[] = load("eismoinfo-restrictions.json");
const counters: EismoinfoCounter[] = load("eismoinfo-counters.json");
const NOW = Date.parse("2026-12-23T12:14:00Z");

const restriction = (id: string) => {
  const r = restrictions.find((x) => x._id === id);
  if (!r) throw new Error(`no ${id} in the fixtures`);
  return structuredClone(r);
};
const BRIDGE = "7b715ad6291ba3f79cab80523e9ee7e2";
const BORDER = "b74ba3681cd058eed2b1b856f18167c9";
const TRAFFIC_LIGHT = "b7ff1c5e9bca183baf4647f114a08802";
const WORKS = "f036709e8a188755a1205f146ac28718";

describe("Lithuanian restrictions", () => {
  it("closes a road that is closed to all traffic, however long", () => {
    for (const id of [BRIDGE, BORDER]) {
      const item = parseEismoinfo(restriction(id), NOW);
      expect(item).toMatchObject({ closure: "hard", maxSnapM: 12 });
      expect(item?.event).toMatchObject({
        kind: "closure",
        measure: "roadClosed",
        blocking: true,
        routable: true,
      });
      expect(item?.lines.length).toBe(1);
    }
    expect(parseEismoinfo(restriction(BRIDGE), NOW)?.event.road).toBe("1414");
  });

  it("keeps a road open that is closed next to a speed limit: traffic runs past the works", () => {
    const r = restriction(TRAFFIC_LIGHT);
    expect(r.restrictions?.some((x) => x.restrictionType === "roadClosed")).toBe(true);
    const item = parseEismoinfo(r, NOW);
    expect(item?.closure).toBeUndefined();
    expect(item?.event).toMatchObject({ kind: "roadworks", blocking: false });
  });

  it("keeps a road open when the text says that traffic runs, or closes it on some days", () => {
    const r = restriction(BRIDGE);
    for (const text of [
      "Eismas reguliuojamas šviesoforu.",
      "Eismas vyks pakaitomis.",
      "Laikotarpyje 2026-12-06 - 2026-12-21 eismas bus draudžiamas",
    ])
      expect(parseEismoinfo({ ...r, description: text }, NOW)?.closure).toBeUndefined();
  });

  it("only shows a closure of one direction or for some vehicles", () => {
    const r = restriction(BRIDGE);
    const oneWay = { ...r, location: { ...r.location, direction: "ONE_DIRECTION" } };
    expect(parseEismoinfo(oneWay, NOW)).toMatchObject({ lines: [], event: { blocking: false } });
    const trucks = {
      ...r,
      restrictions: [{ restrictionType: "roadClosed", transportType: "Truck" }],
    };
    expect(parseEismoinfo(trucks, NOW)?.closure).toBeUndefined();
  });

  it("doesn't close before the start and drops what is over", () => {
    const r = restriction(BRIDGE);
    const later = parseEismoinfo({ ...r, startTime: "2027-01-01T00:00:00Z", endTime: null }, NOW);
    expect(later?.event).toMatchObject({ active: false, blocking: false });
    expect(later?.closure).toBeUndefined();
    expect(parseEismoinfo({ ...r, endTime: "2026-12-01T00:00:00Z" }, NOW)).toBeUndefined();
  });

  it("leaves the contractor's phone number out", () => {
    const text = parseEismoinfo(restriction(WORKS), NOW)?.event.description.join(" ") ?? "";
    expect(text).toContain("Eurovia");
    expect(text).not.toMatch(/\d{6}/);
  });

  it("reads lat lon pairs and leaves out points far from Lithuania", () => {
    expect(parsePolyline("54.1 24.2 54.3 24.4 0 0")).toEqual([
      [24.2, 54.1],
      [24.4, 54.3],
    ]);
    expect(parsePolyline(undefined)).toEqual([]);
  });
});

describe("Lithuanian counters", () => {
  const counter = (id: number) => {
    const c = counters.find((x) => x.id === id);
    if (!c) throw new Error(`no counter ${id}`);
    return c;
  };

  it("gives each direction its stretch the way it drives, on its own carriageway", () => {
    const [there, back] = parseCounter(counter(1771), NOW);
    if (!there || !back) throw new Error("two directions expected");
    expect(there.id).toBe("eismoinfo-flow:1771:1");
    expect(back.id).toBe("eismoinfo-flow:1771:2");
    expect(distanceM(...there.coords)).toBeGreaterThan(500);
    // the A2 north to Panevėžys: the way back is 20 m to the west, where southbound cars drive
    const [from, to] = there.coords;
    const [backFrom, backTo] = back.coords;
    expect(to[1]).toBeGreaterThan(from[1]);
    expect(distanceM(to, backFrom)).toBeLessThan(30);
    expect(distanceM(from, backTo)).toBeLessThan(30);
    expect(backFrom[0]).toBeLessThan(to[0]);
    // the lower of the winter and the summer limit
    expect(there.limitKph).toBe(110);
  });

  it("leaves out counters that don't measure speed, are stale or have too few vehicles", () => {
    expect(counter(1128).roadSegments?.[0]).toMatchObject({ averageSpeed: 0 });
    for (const id of [1128, 1820, 1991]) expect(parseCounter(counter(id), NOW)).toEqual([]);
    const quiet = structuredClone(counter(1771));
    for (const s of quiet.roadSegments ?? []) s.numberOfVehicles = 8;
    expect(parseCounter(quiet, NOW)).toEqual([]);
    expect(parseCounter(counter(1771), NOW + 3600_000)).toEqual([]);
  });

  const edge = (id: number, speedLimitKph: number): MatchedEdge => ({
    id,
    wayId: id,
    lengthM: 500,
    speedKph: speedLimitKph,
    speedLimitKph,
    roadClass: "primary",
    beginShapeIndex: 0,
    endShapeIndex: 1,
  });
  const snapshotOf = (speedKph: number, limits: number[]) =>
    counterSnapshot(
      [
        {
          id: "eismoinfo-flow:1:1",
          coords: [
            [24, 55],
            [24, 55.009],
          ],
          speedKph,
          limitKph: 90,
          measuredAt: new Date(NOW).toISOString(),
        },
      ],
      {
        match: async (req) => ({
          edges: limits.map((l, i) => edge(i + 1, l)),
          shape: req.coords,
          lengthM: 1000,
        }),
      },
    );

  it("doesn't take a village's speed for a jam on the road outside it", async () => {
    const s = await snapshotOf(45, [50, 90]);
    expect(s.edgeSpeeds.size).toBe(0);
    expect(s.flow[0]).toMatchObject({ level: "free", freeFlowKph: 50 });
  });

  it("slows the stretch below 85 % of its lowest limit", async () => {
    const s = await snapshotOf(30, [50, 90]);
    expect([...s.edgeSpeeds.keys()]).toEqual([1, 2]);
    expect(s.edgeSpeeds.get(1)).toMatchObject({ speedKph: 30, freeFlowKph: 50 });
    expect((await snapshotOf(60, [90])).flow[0]).toMatchObject({ level: "moderate" });
  });
});
