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
const flowDone = () =>
  state.update("ndw-speed", { ...emptySnapshot(), flow: [flowCompactor()(segment)] }, Date.now());

it("doesn't call a view empty before its feeds have answered once", async () => {
  const notYet = "503 no-store";
  expect(await answers(AMSTERDAM)).toEqual({
    shapes: notYet,
    speeds: notYet,
    events: notYet,
    planned: notYet,
    along: notYet,
    summary: notYet,
  });
  expect((await app.request("/v1/events/ndw:1")).status).toBe(503);
  // no feed of ours measures or reports anything there
  expect(await answers(WARSAW)).toEqual(known);

  flowDone();
  expect(await answers(AMSTERDAM)).toEqual({
    ...known,
    events: notYet,
    planned: notYet,
    along: notYet,
    // the speeds are worth showing, but there may be reports in a moment
    summary: "200 no-store",
  });

  // now "nothing" is an answer
  state.update("ndw-closures", emptySnapshot(), Date.now());
  expect(await answers(AMSTERDAM)).toEqual(known);
  expect((await app.request("/v1/events/ndw:1")).status).toBe(404);
});

it("sends what one feed has while another is still loading, but lets nobody keep it", async () => {
  state.register({
    info: { id: "ndw-traveltime", provides: ["flow"], country: "NL", pollIntervalS: 120 },
    poll: async () => emptySnapshot(),
  } as unknown as TrafficSource);
  flowDone();
  state.update("ndw-closures", { ...emptySnapshot(), events: [closure] }, Date.now());
  expect(await answers(AMSTERDAM)).toMatchObject({
    shapes: "200 no-store",
    speeds: "200 no-store",
    events: known.events,
    summary: "200 no-store",
  });
});

it("doesn't wait for a feed that is down", async () => {
  state.markError("ndw-speed", new Error("HTTP 503"));
  state.markError("ndw-closures", new Error("HTTP 503"));
  expect(await answers(AMSTERDAM)).toEqual(known);
});
