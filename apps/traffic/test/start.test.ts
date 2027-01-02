import type { BBox, FlowSegment, TrafficEvent } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { beforeEach, expect, it } from "vitest";
import { createApp } from "../src/server.ts";
import { emptySnapshot, flowCompactor, type TrafficSource } from "../src/sources/types.ts";
import { TrafficState } from "../src/state.ts";

/** What the service answers after a start, while the first poll of a feed is still under way. */

const AMSTERDAM: BBox = [4.5703, 52.207, 5.0977, 52.5586];
const WARSAW: BBox = [20.8, 52.1, 21.2, 52.4];
const queries = (bbox: BBox) => {
  const [w, s, e, n] = bbox;
  const line = encodeURIComponent(
    encodePolyline(
      [
        [w, s],
        [e, n],
      ],
      5,
    ),
  );
  return {
    shapes: `/v1/flow/shapes?bbox=${bbox}&zoom=12&format=polyline`,
    speeds: `/v1/flow/speeds?bbox=${bbox}&zoom=12`,
    events: `/v1/events?bbox=${bbox}&zoom=12&brief=1`,
    planned: `/v1/events?bbox=${bbox}&at=2026-12-25T12:00:00Z`,
    along: `/v1/events/along?line=${line}&active=1`,
    summary: `/v1/summary?bbox=${bbox}`,
  };
};

const segment: FlowSegment = {
  id: "a",
  source: "ndw-speed",
  speedKph: 40,
  freeFlowKph: 100,
  level: "slow",
  measuredAt: "2026-12-25T09:29:00Z",
  roadClass: "motorway",
  geometry: {
    type: "LineString",
    coordinates: [
      [4.88, 52.37],
      [4.9, 52.38],
    ],
  },
};
const closure: TrafficEvent = {
  id: "ndw:1",
  source: "ndw-closures",
  kind: "closure",
  title: "Afsluiting",
  description: [],
  active: true,
  blocking: true,
  geometry: { type: "Point", coordinates: [4.834, 52.3828] },
  updatedAt: "2026-12-25T09:00:00.000Z",
};

let state: TrafficState;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  state = new TrafficState();
  for (const [id, provides] of [
    ["ndw-speed", ["flow"]],
    ["ndw-closures", ["events", "closures"]],
  ])
    state.register({
      info: { id, provides, country: "NL", pollIntervalS: 120 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
  app = createApp({
    state,
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });
});
/** Status and `cache-control` of every answer about a view. */
const answers = async (bbox: BBox) => {
  const out: Record<string, string> = {};
  for (const [name, path] of Object.entries(queries(bbox))) {
    const res = await app.request(path);
    out[name] = `${res.status} ${res.headers.get("cache-control")}`;
  }
  return out;
};
const known = {
  shapes: "200 public, max-age=300",
  speeds: "200 public, max-age=30",
  events: "200 public, max-age=60",
  planned: "200 public, max-age=60",
  along: "200 public, max-age=60",
  summary: "200 public, max-age=60",
};
it("answers for a view once every feed of its country has answered", async () => {
  // a second feed of reports: the list of the first alone would read as all there is
  state.register({
    info: { id: "ndw-bridges", provides: ["events", "closures"], country: "NL", pollIntervalS: 60 },
    poll: async () => emptySnapshot(),
  } as unknown as TrafficSource);
  const notYet = "503 no-store";
  const flowOnly = { shapes: known.shapes, speeds: known.speeds };
  const nothing = Object.fromEntries(Object.keys(known).map((name) => [name, notYet]));
  expect(await answers(AMSTERDAM)).toEqual(nothing);
  expect((await app.request("/v1/events/ndw:2")).status).toBe(503);
  // no feed of ours measures or reports anything there
  expect(await answers(WARSAW)).toEqual(known);

  state.update("ndw-speed", { ...emptySnapshot(), flow: [flowCompactor()(segment)] }, 0);
  expect(await answers(AMSTERDAM)).toEqual({ ...nothing, ...flowOnly });
  state.update("ndw-closures", { ...emptySnapshot(), events: [closure] }, 0);
  expect(await answers(AMSTERDAM)).toEqual({ ...nothing, ...flowOnly });
  state.update("ndw-bridges", emptySnapshot(), 0);
  expect(await answers(AMSTERDAM)).toEqual(known);
  expect((await app.request("/v1/events/ndw:2")).status).toBe(404);
  // Only the bridges feed has expired. The other reports still count.
  expect(state.expire(241_000)).toEqual(["ndw-bridges"]);
  expect(state.summary(AMSTERDAM).reportsUnavailableFor).toBeUndefined();
});

it("doesn't wait for a feed that is down", async () => {
  state.markError("ndw-speed", new Error("HTTP 503"));
  state.markError("ndw-closures", new Error("HTTP 503"));
  expect(await answers(AMSTERDAM)).toEqual(known);
  expect(state.summary(AMSTERDAM).reportsUnavailableFor).toBe("nl");
  expect(state.summary(WARSAW).reportsUnavailableFor).toBeUndefined();
});

it("distinguishes expired reports from an empty poll, independently of live speeds", async () => {
  const summary = async () => (await app.request(queries(AMSTERDAM).summary)).json();
  state.update("ndw-closures", { ...emptySnapshot(), events: [closure] }, 0);
  state.markError("ndw-closures", new Error("timeout"));
  state.update("ndw-speed", { ...emptySnapshot(), flow: [flowCompactor()(segment)] }, 480_000);
  state.expire(480_000);
  const cached = await summary();
  expect(cached).toMatchObject({ closures: 1 });
  expect(cached).not.toHaveProperty("reportsUnavailableFor");
  state.expire(480_001);
  expect(await summary()).toMatchObject({
    closures: 0,
    top: [],
    flow: { segments: 1 },
    reportsUnavailableFor: "nl",
  });
  state.update("ndw-closures", emptySnapshot(), 600_000);
  expect(await summary()).not.toHaveProperty("reportsUnavailableFor");
});
