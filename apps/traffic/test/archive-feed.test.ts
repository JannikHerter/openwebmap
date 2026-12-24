import type { FlowSegment, TrafficEvent } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { archiveRoutes } from "../src/archive-feed.ts";
import { emptySnapshot, flowCompactor, type TrafficSource } from "../src/sources/types.ts";
import { TrafficState } from "../src/state.ts";

const AT = Date.parse("2026-12-24T08:00:00Z");
const line: Array<[number, number]> = [
  [5.1, 52.1],
  [5.2, 52.2],
];
const segment = (id: string, speedKph: number): FlowSegment => ({
  id,
  source: "ndw-traveltime",
  speedKph,
  freeFlowKph: 50,
  level: "free",
  measuredAt: "2026-12-24T07:58:30Z",
  roadClass: "primary",
  geometry: { type: "LineString", coordinates: line },
});
const event: TrafficEvent = {
  id: "e1",
  source: "ndw-traveltime",
  kind: "closure",
  title: "A2",
  description: [],
  active: true,
  blocking: true,
  geometry: { type: "LineString", coordinates: line },
  updatedAt: "2026-12-24T07:00:00.000Z",
};

function setup() {
  const state = new TrafficState();
  state.register({ info: { id: "ndw-traveltime", pollIntervalS: 120 } } as TrafficSource);
  const compact = flowCompactor();
  // 1,001 measurements: more than a line holds
  const many = Array.from({ length: 999 }, (_, i) => segment(`m${i}`, i % 130));
  const flow = [segment("x~1", 40), segment("x~2", 40), segment("y", 30), ...many].map(compact);
  state.update("ndw-traveltime", { ...emptySnapshot(), flow, events: [event] }, AT);
  const app = archiveRoutes(state);
  const get = async (path: string) => {
    const res = await app.request(path);
    const lines = (await res.text()).trimEnd().split("\n");
    expect(lines.pop()).toBe('{"end":true}');
    const [head, ...items] = lines.map((l) => JSON.parse(l));
    return { head, items: items.flat() };
  };
  return { app, get };
}

describe("archiveRoutes", () => {
  it("gives every measurement once, also one drawn in pieces", async () => {
    const { head, items } = await setup().get("/flow/ndw-traveltime");
    expect(head).toEqual({ at: AT });
    expect(items).toHaveLength(1001);
    expect(items.slice(0, 2)).toEqual([
      ["x", 40, 50, 90],
      ["y", 30, 50, 90],
    ]);
  });

  it("gives every road with all its pieces, and the events in full", async () => {
    const { get } = setup();
    const { items } = await get("/shapes/ndw-traveltime");
    expect(items).toHaveLength(1001);
    const piece = ["primary", encodePolyline(line, 6)];
    expect(items.slice(0, 2)).toEqual([
      ["x", [piece, piece]],
      ["y", [piece]],
    ]);
    expect((await get("/events/ndw-traveltime")).items).toEqual([event]);
  });

  it("answers only what is newer, and only from inside", async () => {
    const { app } = setup();
    const path = "/flow/ndw-traveltime";
    expect((await app.request(`${path}?since=${AT}`)).status).toBe(204);
    expect((await app.request(`${path}?since=${AT - 1}`)).status).toBe(200);
    expect((await app.request("/flow/nothing")).status).toBe(404);
    const outside = await app.request(path, { headers: { "x-client-ip": "203.0.113.7" } });
    expect(outside.status).toBe(404);
  });
});
