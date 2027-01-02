import { gunzipSync } from "node:zlib";
import type { FlowSegment, TrafficEvent, TrafficSummaryResponse } from "@openwebmap/shared";
import { RateLimiter } from "@openwebmap/shared/limits";
import {
  encodePolyline,
  type PackedFlowShapes,
  unpackFlowShapes,
} from "@openwebmap/shared/polyline";
import { describe, expect, it, vi } from "vitest";
import { LineIndex } from "../src/along.ts";
import { acceptsGzip, ResponseCache } from "../src/response-cache.ts";
import { createApp, effectiveZoom } from "../src/server.ts";
import { emptySnapshot, flowCompactor, type TrafficSource } from "../src/sources/types.ts";
import { plannedAt, TrafficState } from "../src/state.ts";

const compactFlow = flowCompactor();

describe("effectiveZoom", () => {
  it("keeps the client zoom for browser-sized views", () => {
    // padded view of a 1400 px wide screen at zoom 12 ≈ 1° wide
    expect(effectiveZoom(12, [6.5, 51.0, 7.5, 51.4])).toBe(12);
  });
  it("caps the zoom for whole-region requests", () => {
    expect(effectiveZoom(12, [-4.4, 46, 21.6, 56])).toBeLessThan(8);
  });
  it("treats missing bbox as zoomed out", () => {
    expect(effectiveZoom(14, undefined)).toBe(5);
  });
});

describe("flow of a view", () => {
  const classes = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential"];
  const state = new TrafficState();
  state.register({
    info: { id: "ndw-speed", pollIntervalS: 60, provides: ["flow"] },
    poll: async () => emptySnapshot(),
  } as unknown as TrafficSource);
  const flow = classes.map((roadClass) =>
    compactFlow({
      id: roadClass,
      source: "ndw-speed",
      speedKph: 50,
      level: "slow",
      measuredAt: "2026-11-21T12:00:00Z",
      roadClass,
      geometry: {
        type: "LineString",
        coordinates: [
          [6.1, 50.1],
          [6.2, 50.2],
        ],
      },
    }),
  );
  state.update("ndw-speed", { ...emptySnapshot(), flow }, Date.now());
  const app = createApp({
    state,
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });

  // the basemap's tiles have motorways from the start, trunk roads from 6, primary from 7,
  // secondary and tertiary from 9, side streets from 12
  it.each([
    [3, 1],
    [5, 1],
    [6, 2],
    [7, 3],
    [8, 3],
    [9, 5],
    [11, 5],
    [12, 6],
  ])("has the roads the map draws at zoom %i", async (zoom, roads) => {
    for (const path of ["shapes", "speeds"]) {
      const res = await app.request(`/v1/flow/${path}?bbox=6,50,6.4,50.4&zoom=${zoom}`);
      const body = (await res.json()) as { features?: unknown[]; speeds?: unknown[] };
      expect(body.features ?? body.speeds).toHaveLength(roads);
    }
  });

  // what a tilted map asks for reaches to the horizon
  it.each([
    ["-8,44,18,60", 9, 5],
    ["4,49,8,51", 12, 6],
  ])("keeps them in a tilted view (%s at zoom %i)", async (bbox, zoom, roads) => {
    const res = await app.request(`/v1/flow/speeds?bbox=${bbox}&zoom=${zoom}`);
    expect(((await res.json()) as { speeds: unknown[] }).speeds).toHaveLength(roads);
  });
});

describe("plannedAt", () => {
  const at = Date.parse("2026-12-01T08:00:00Z");
  const works = {
    kind: "roadworks" as const,
    active: false,
    startsAt: "2026-11-30T00:00:00Z",
    endsAt: "2026-12-05T00:00:00Z",
  };
  it("includes works scheduled at that time", () => {
    expect(plannedAt(works, at)).toBe(true);
    expect(plannedAt({ ...works, kind: "closure" }, at)).toBe(true);
  });
  it("excludes works before their start and after their end", () => {
    expect(plannedAt({ ...works, startsAt: "2026-12-02T00:00:00Z" }, at)).toBe(false);
    expect(plannedAt({ ...works, endsAt: "2026-12-01T07:59:00Z" }, at)).toBe(false);
  });
  it("keeps open-ended works once they have started", () => {
    expect(plannedAt({ kind: "roadworks", active: false, startsAt: works.startsAt }, at)).toBe(
      true,
    );
  });
  it("without a start time only counts sites active now", () => {
    expect(plannedAt({ kind: "roadworks", active: true }, at)).toBe(true);
    expect(plannedAt({ kind: "roadworks", active: false }, at)).toBe(false);
  });
  it("ignores jams and accidents, which can't be planned", () => {
    expect(plannedAt({ ...works, kind: "jam" }, at)).toBe(false);
  });
});

describe("the news of a source of speeds", () => {
  it("is as new as its measurements, and none when it has no current ones", () => {
    const state = new TrafficState();
    state.register({
      info: { id: "ndw-speed", pollIntervalS: 60, provides: ["flow"] },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
    const at = Date.parse("2026-12-24T12:00:00Z");
    const flow = [
      { measuredAt: "2026-12-24T10:58:00Z", geometry: { coordinates: [] } },
      { measuredAt: "2026-12-24T11:59:00+01:00", geometry: { coordinates: [] } },
    ].map((f) => compactFlow(f as unknown as FlowSegment));
    state.update("ndw-speed", { ...emptySnapshot(), flow }, at);
    const known = {
      lastSuccessAt: "2026-12-24T12:00:00.000Z",
      dataAt: "2026-12-24T10:59:00.000Z",
    };
    expect(state.statuses()[0]).toMatchObject(known);
    state.update("ndw-speed", emptySnapshot(), at + 60_000);
    expect(state.statuses()[0]).toMatchObject({ ...known, lastError: "no current speeds" });
  });
});

describe("flow shapes and speeds", () => {
  const state = new TrafficState();
  state.register({
    info: { id: "ndw-speed", pollIntervalS: 60 },
    poll: async () => emptySnapshot(),
  } as unknown as TrafficSource);
  const segment = (id: string, speedKph: number, level: FlowSegment["level"]): FlowSegment => ({
    id,
    source: "ndw-speed",
    speedKph,
    freeFlowKph: 100,
    level,
    measuredAt: "2026-11-25T08:00:00Z",
    roadClass: "motorway",
    geometry: {
      type: "LineString",
      coordinates: [
        [6.123456, 50.5],
        [6.2, 50.6],
      ],
    },
  });
  const poll = (speed: number) =>
    state.update(
      "ndw-speed",
      {
        ...emptySnapshot(),
        flow: [segment("a", speed, speed > 80 ? "free" : "slow"), segment("b", 0, "unknown")].map(
          compactFlow,
        ),
      },
      Date.now(),
    );
  const app = createApp({
    state,
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });
  const get = (path: string, tag?: string | null) =>
    app.request(path, tag ? { headers: { "if-none-match": tag } } : {});

  it("sends shapes and speeds with the same numeric ids, without unknown levels", async () => {
    poll(90);
    const shapes = (await (await get("/v1/flow/shapes?bbox=6,50,7,51&zoom=14")).json()) as {
      epoch: string;
      features: Array<{ id: number; properties: unknown }>;
    };
    const speeds = (await (await get("/v1/flow/speeds?bbox=6,50,7,51&zoom=14")).json()) as {
      epoch: string;
      speeds: number[][];
    };
    expect(shapes.features.map((f) => f.properties)).toEqual([
      { source: "ndw-speed" },
      { source: "ndw-speed" },
    ]);
    expect(speeds.epoch).toBe(shapes.epoch);
    expect(speeds.speeds).toEqual([[shapes.features[0]?.id, 90, 100, 0]]);
  });

  it("recycles retired warning ids only with a fresh epoch for both response caches", () => {
    const view = new TrafficState();
    view.register({
      info: { id: "ndw-speed", pollIntervalS: 60 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
    const fixed = compactFlow(segment("fixed", 70, "slow"));
    const epoch = view.epoch;
    const snapshot = emptySnapshot();
    for (let poll = 0; poll < 64; poll++) {
      snapshot.flow = [
        fixed,
        ...Array.from({ length: 1024 }, (_, i) => ({ ...fixed, id: `warning-${poll}-${i}` })),
      ];
      view.update("ndw-speed", snapshot, 0);
      expect(view.flowSpeeds().speeds[0]?.[0]).toBe(1);
    }
    // A speed refresh can still use the old shape cache and its ids.
    const version = view.shapesVersion;
    const flow = snapshot.flow.map((s) => ({ ...s, speedKph: 55 }));
    view.update("ndw-speed", { ...snapshot, flow }, 1);
    expect(view.flowSpeeds().speeds[0]).toEqual([1, 55, 100, 2]);
    expect(view.epoch).toBe(epoch);
    expect(view.shapesVersion).toBe(version);
    const speedsVersion = view.flowVersion;
    view.update("ndw-speed", { ...emptySnapshot(), flow: [{ ...fixed, id: "new" }, fixed] }, 2);
    const speeds = view.flowSpeeds();
    const shapes = view.flowShapes();
    expect(view.shapesVersion).toBeGreaterThan(version);
    expect(view.flowVersion).toBeGreaterThan(speedsVersion);
    expect(shapes.epoch).not.toBe(epoch);
    expect(speeds.epoch).toBe(shapes.epoch);
    expect(shapes.features.map((f) => f.id)).toEqual([1, 2]);
    expect(speeds.speeds.map(([id]) => id)).toEqual([1, 2]);
  });

  it("sends the same shapes as polylines on request", async () => {
    poll(90);
    const geojson = (await (await get("/v1/flow/shapes?bbox=6,50,7,51&zoom=14")).json()) as {
      features: Array<{ id: number; geometry: { coordinates: number[][] } }>;
    };
    const packed = (await (
      await get("/v1/flow/shapes?bbox=6,50,7,51&zoom=14&format=polyline")
    ).json()) as PackedFlowShapes;
    expect(packed.precision).toBe(4); // a 1° box: thinned like zoom 11
    expect(packed.sources).toEqual(["ndw-speed"]);
    const back = unpackFlowShapes(packed);
    expect(back.features.map((f) => f.id)).toEqual(geojson.features.map((f) => f.id));
    expect(back.features.map((f) => f.geometry.coordinates)).toEqual(
      geojson.features.map((f) => f.geometry.coordinates),
    );
  });

  it("keeps the shapes' ETag across polls; speeds change when the data does", async () => {
    poll(90);
    const shapes = await get("/v1/flow/shapes?bbox=6,50,7,51&zoom=12");
    const speeds = await get("/v1/flow/speeds?bbox=6,50,7,51&zoom=12");
    expect(shapes.headers.get("etag")).toMatch(/^W\/"/);
    poll(90);
    expect(
      (await get("/v1/flow/speeds?bbox=6,50,7,51&zoom=12", speeds.headers.get("etag"))).status,
    ).toBe(304);
    poll(50);
    expect(
      (await get("/v1/flow/shapes?bbox=6,50,7,51&zoom=12", shapes.headers.get("etag"))).status,
    ).toBe(304);
    expect(
      (await get("/v1/flow/speeds?bbox=6,50,7,51&zoom=12", speeds.headers.get("etag"))).status,
    ).toBe(200);
  });

  it("answers a view from the kept bytes until its data changes", async () => {
    const shapes = vi.spyOn(state, "flowShapes");
    const speeds = vi.spyOn(state, "flowSpeeds");
    const view = "bbox=6,50,6.5,51&zoom=12";
    const both = async (headers: Record<string, string> = {}) => [
      await app.request(`/v1/flow/shapes?${view}&format=polyline`, { headers }),
      await app.request(`/v1/flow/speeds?${view}`, { headers }),
    ];
    poll(90);
    const first = await both();
    // a second viewer of the same view, whose browser takes gzip
    const zipped = await both({ "accept-encoding": "gzip, deflate, br" });
    expect(shapes).toHaveBeenCalledTimes(1);
    expect(speeds).toHaveBeenCalledTimes(1);
    for (const [k, res] of zipped.entries()) {
      expect(res.headers.get("content-encoding")).toBe("gzip");
      expect(res.headers.get("vary")).toBe("Accept-Encoding");
      expect(res.headers.get("etag")).toBe(first[k]?.headers.get("etag"));
      const text = gunzipSync(Buffer.from(await res.arrayBuffer())).toString();
      expect(text).toBe(await first[k]?.text());
    }
    // the next poll measured the same roads: new speeds, the shapes stay
    poll(50);
    await both();
    expect(shapes).toHaveBeenCalledTimes(1);
    expect(speeds).toHaveBeenCalledTimes(2);
    // another view is its own entry
    await app.request("/v1/flow/shapes?bbox=6.5,50,7,51&zoom=12&format=polyline");
    expect(shapes).toHaveBeenCalledTimes(2);
    // a segment moved: the shapes are built again
    state.update(
      "ndw-speed",
      { ...emptySnapshot(), flow: [{ ...compactFlow(segment("a", 50, "slow")), id: "c" }] },
      Date.now(),
    );
    const moved = await both();
    expect(shapes).toHaveBeenCalledTimes(3);
    expect(moved[0]?.headers.get("etag")).not.toBe(first[0]?.headers.get("etag"));
    vi.restoreAllMocks();
  });
});

describe("ResponseCache", () => {
  it("drops the views used least recently when it is full", async () => {
    const body = (n: number) => ({
      n,
      noise: Array.from({ length: 400 }, (_, i) => (i * 7919 + n) % 9973),
    });
    // each entry counts as its compressed size plus 1 kB for the rest of it
    const size = (await new ResponseCache().get("x", 0, () => body(0))).gzip.length + 1024;
    const cache = new ResponseCache(size * 2.5);
    let built = 0;
    const get = (key: string, n: number) =>
      cache.get(key, 0, () => {
        built++;
        return body(n);
      });
    await get("a", 1);
    await get("b", 2);
    await get("a", 1); // "a" was used last
    await get("c", 3); // over the limit: "b" goes
    await Promise.resolve();
    expect(built).toBe(3);
    await get("a", 1);
    await get("c", 3);
    expect(built).toBe(3);
    await get("b", 2);
    expect(built).toBe(4);
  });

  it("builds an answer again for a new version, and once for requests at the same time", async () => {
    const cache = new ResponseCache();
    let built = 0;
    const get = (version: number) => cache.get("k", version, () => ({ built: ++built }));
    const [a, b] = await Promise.all([get(1), get(1)]);
    expect(built).toBe(1);
    expect(a).toBe(b);
    expect((await get(2)).etag).not.toBe(a?.etag);
    expect(built).toBe(2);
  });

  it("reads Accept-Encoding", () => {
    expect(acceptsGzip("gzip, deflate, br, zstd")).toBe(true);
    expect(acceptsGzip("br;q=1.0, gzip;q=0.8")).toBe(true);
    expect(acceptsGzip("gzip;q=0, identity")).toBe(false);
    expect(acceptsGzip("identity")).toBe(false);
    expect(acceptsGzip("*")).toBe(true);
    expect(acceptsGzip("*, gzip;q=0")).toBe(false);
    expect(acceptsGzip(undefined)).toBe(false);
  });
});

describe("report times", () => {
  it("keep the first-seen time while a feed sends a report unchanged", () => {
    const state = new TrafficState();
    state.register({
      info: { id: "autobahn", pollIntervalS: 60 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
    const event = (updatedAt: string, title = "A1 | Closure") => ({
      id: "autobahn:1",
      source: "autobahn" as const,
      kind: "closure" as const,
      title,
      description: [],
      active: true,
      blocking: true,
      geometry: { type: "Point" as const, coordinates: [7, 51] as [number, number] },
      updatedAt,
    });
    const poll = (e: TrafficEvent) =>
      state.update("autobahn", { ...emptySnapshot(), events: [e] }, Date.now());
    const first = () => state.events().features[0]?.properties.updatedAt;
    poll(event("2026-11-25T08:00:00.000Z"));
    poll(event("2026-11-25T08:05:00.000Z"));
    expect(first()).toBe("2026-11-25T08:00:00.000Z");
    // placed on another build of the road network: still the same report
    poll({ ...event("2026-11-25T08:07:00.000Z"), closedRoads: ["_p~iF~ps|U_ulLnnqC"] });
    expect(first()).toBe("2026-11-25T08:00:00.000Z");
    expect(state.event("autobahn:1")?.properties.closedRoads).toHaveLength(1);
    poll(event("2026-11-25T08:10:00.000Z", "A1 | Closure, now both directions"));
    expect(first()).toBe("2026-11-25T08:10:00.000Z");
  });

  it("count a moved report as changed, and send geometries as they came", () => {
    const state = new TrafficState();
    state.register({
      info: { id: "autobahn", pollIntervalS: 60 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
    const line = (lat: number) => ({
      type: "LineString" as const,
      coordinates: [
        [7.123456789, lat],
        [7.2, lat + 0.01],
      ] as [number, number][],
    });
    const event = (updatedAt: string, lat: number) => ({
      id: "autobahn:2",
      source: "autobahn" as const,
      kind: "roadworks" as const,
      title: "A2",
      description: ["a", "b"],
      active: true,
      blocking: false,
      geometry: line(lat),
      updatedAt,
    });
    const poll = (e: ReturnType<typeof event>) =>
      state.update("autobahn", { ...emptySnapshot(), events: [e] }, Date.now());
    poll(event("2026-11-25T08:00:00.000Z", 51));
    poll(event("2026-11-25T08:05:00.000Z", 51));
    const sent = state.events().features[0];
    expect(sent?.properties.updatedAt).toBe("2026-11-25T08:00:00.000Z");
    expect(sent?.geometry).toEqual(line(51));
    expect(state.event("autobahn:2")).toEqual(sent);
    poll(event("2026-11-25T08:10:00.000Z", 51.5));
    expect(state.events().features[0]?.properties.updatedAt).toBe("2026-11-25T08:10:00.000Z");
    expect(state.events().features[0]?.geometry).toEqual(line(51.5));
  });

  it("doesn't call a closure avoided when it couldn't be placed on the road network", () => {
    const state = new TrafficState();
    state.register({
      info: { id: "autobahn", pollIntervalS: 60 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
    const event = {
      id: "autobahn:1",
      source: "autobahn" as const,
      kind: "closure" as const,
      title: "A1 | Closure",
      description: [],
      active: true,
      blocking: true,
      geometry: { type: "Point" as const, coordinates: [7, 51] as [number, number] },
      updatedAt: "2026-11-25T08:00:00.000Z",
    };
    state.update(
      "autobahn",
      { ...emptySnapshot(), events: [event], unmatched: ["autobahn:1"] },
      Date.now(),
    );
    expect(state.events().features[0]?.properties).toMatchObject({
      blocking: false,
      notPlaced: true,
    });
  });
});

describe("bad input", () => {
  const app = createApp({
    state: new TrafficState(),
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });
  it("answers 400 for a bbox it can't read instead of sending everything", async () => {
    for (const path of ["/v1/events", "/v1/flow/shapes", "/v1/flow/speeds"])
      for (const bbox of ["abc", "1,2,3", "7,51,6,50"])
        expect((await app.request(`${path}?bbox=${bbox}`)).status).toBe(400);
  });

  it("reports the process's memory next to the sources (to size the heap cap)", async () => {
    const body = (await (await app.request("/v1/sources")).json()) as {
      memory: { usage: { rss: number; heapUsed: number }; heap: { heap_size_limit: number } };
    };
    expect(body.memory.usage.rss).toBeGreaterThan(0);
    expect(body.memory.usage.heapUsed).toBeGreaterThan(0);
    expect(body.memory.heap.heap_size_limit).toBeGreaterThan(body.memory.usage.heapUsed);
  });
});

it("says why a feed can't be fetched", async () => {
  const state = new TrafficState();
  state.register({
    info: { id: "sct", pollIntervalS: 300 },
    poll: async () => emptySnapshot(),
  } as unknown as TrafficSource);
  const cause = Object.assign(new Error("Connect Timeout Error"), {
    code: "UND_ERR_CONNECT_TIMEOUT",
  });
  state.markError("sct", new TypeError("fetch failed", { cause }));
  expect(state.statuses()[0]?.lastError).toBe("fetch failed (UND_ERR_CONNECT_TIMEOUT)");
});

describe("rate limits", () => {
  const app = createApp({
    state: new TrafficState(),
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
    limits: { requests: new RateLimiter(2, 0.001), sources: new RateLimiter(2, 0.001) },
  });
  const headers = { "x-client-ip": "203.0.113.5" };

  it("lists the sources for a client whose map moves used up its requests", async () => {
    expect((await app.request("/v1/events", { headers })).status).toBe(200);
    expect((await app.request("/v1/flow/speeds", { headers })).status).toBe(200);
    expect((await app.request("/v1/events", { headers })).status).toBe(429);
    expect((await app.request("/v1/sources", { headers })).status).toBe(200);
    expect((await app.request("/v1/sources", { headers })).status).toBe(200);
    // with a limit of its own
    expect((await app.request("/v1/sources", { headers })).status).toBe(429);
    // which leaves the map's requests alone
    const other = { "x-client-ip": "203.0.113.6" };
    await app.request("/v1/sources", { headers: other });
    await app.request("/v1/sources", { headers: other });
    expect((await app.request("/v1/events", { headers: other })).status).toBe(200);
    expect((await app.request("/v1/events", { headers: other })).status).toBe(200);
  });
});

describe("brief events for the map", () => {
  const state = new TrafficState();
  state.register({
    info: { id: "ndw-closures", pollIntervalS: 60 },
    poll: async () => emptySnapshot(),
  } as unknown as TrafficSource);
  const line: Array<[number, number]> = Array.from({ length: 50 }, (_, i) => [5 + i * 0.0001, 52]);
  state.update(
    "ndw-closures",
    {
      ...emptySnapshot(),
      events: [
        {
          id: "ndw:a/1",
          source: "ndw-closures",
          kind: "closure",
          title: "Afsluiting",
          description: ["Gemeente Utrecht", "Long text ".repeat(50)],
          active: true,
          blocking: true,
          measure: "roadClosed",
          geometry: { type: "LineString", coordinates: line },
          updatedAt: "2026-11-25T08:00:00.000Z",
        },
      ],
    },
    Date.now(),
  );
  const app = createApp({
    state,
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });

  it("sends what the map draws, without texts, with thinned lines", async () => {
    const res = await app.request("/v1/events?bbox=4.9,51.9,5.1,52.1&zoom=10&brief=1");
    const body = (await res.json()) as {
      features: Array<{
        properties: Record<string, unknown>;
        geometry: { coordinates: unknown[] };
      }>;
    };
    const f = body.features[0];
    expect(f?.properties).toEqual({
      id: "ndw:a/1",
      source: "ndw-closures",
      kind: "closure",
      active: true,
      blocking: true,
      measure: "roadClosed",
    });
    expect(f?.geometry.coordinates.length).toBeLessThan(15); // of 50, ~340 m at 40 m
  });

  it("answers the events near a route, in full", async () => {
    const near = encodePolyline(
      [
        [5.0, 51.999],
        [5.01, 51.999],
      ],
      5,
    );
    const far = encodePolyline(
      [
        [5.0, 52.05],
        [5.01, 52.05],
      ],
      5,
    );
    const hit = (await (await app.request(`/v1/events/along?line=${near}&within=200`)).json()) as {
      features: Array<{ properties: { description: string[] } }>;
    };
    expect(hit.features).toHaveLength(1);
    expect(hit.features[0]?.properties.description[0]).toBe("Gemeente Utrecht");
    const miss = (await (await app.request(`/v1/events/along?line=${far}`)).json()) as {
      features: unknown[];
    };
    expect(miss.features).toHaveLength(0);
    expect((await app.request("/v1/events/along?line=")).status).toBe(400);
  });

  it("answers the closures a few kilometres around a route with closing=1", async () => {
    // ~5.5 km north of the closure: beyond the 500 m of a plain lookup
    const far = encodePolyline(
      [
        [5.0, 52.05],
        [5.01, 52.05],
      ],
      5,
    );
    const along = async (query: string) =>
      (
        (await (await app.request(`/v1/events/along?line=${far}&${query}`)).json()) as {
          features: Array<{ id: string }>;
        }
      ).features.map((f) => f.id);
    expect(await along("within=6000")).toEqual([]);
    // (5,000 m at most: 6,000 asked is 5,000)
    expect(await along("within=6000&closing=1")).toEqual([]);
    const nearer = encodePolyline(
      [
        [5.0, 52.03],
        [5.01, 52.03],
      ],
      5,
    );
    const res = await app.request(`/v1/events/along?line=${nearer}&within=5000&closing=1`);
    expect(
      ((await res.json()) as { features: Array<{ id: string }> }).features.map((f) => f.id),
    ).toEqual(["ndw:a/1"]);
  });

  it("answers one event in full by id, 404 when it is gone", async () => {
    const res = await app.request(`/v1/events/${encodeURIComponent("ndw:a/1")}`);
    expect(res.status).toBe(200);
    const f = (await res.json()) as { properties: { title: string; description: string[] } };
    expect(f.properties.title).toBe("Afsluiting");
    expect(f.properties.description[0]).toBe("Gemeente Utrecht");
    expect((await app.request("/v1/events/nope")).status).toBe(404);
  });
});

describe("the summary of a view (area card)", () => {
  const state = new TrafficState();
  for (const [id, country] of [
    ["autobahn", "DE"],
    ["ndw-speed", "NL"],
    ["cita", "LU"],
    ["hamburg-flow", "DE"],
  ])
    state.register({
      info: { id, country, pollIntervalS: 60 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
  const at = (x: number, y: number) => ({ type: "Point" as const, coordinates: [x, y] as const });
  const event = (
    id: string,
    kind: "jam" | "closure" | "roadworks" | "accident",
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    source: "autobahn" as const,
    kind,
    title: `${kind} ${id}`,
    description: ["first line", "second line"],
    active: true,
    blocking: false,
    geometry: at(7, 51) as unknown as { type: "Point"; coordinates: [number, number] },
    updatedAt: "2026-12-06T08:00:00.000Z",
    ...extra,
  });
  const segment = (
    id: string,
    level: FlowSegment["level"],
    source: FlowSegment["source"] = "ndw-speed",
    [lon, lat]: [number, number] = [5.0, 52.0],
  ): FlowSegment => ({
    id,
    source,
    speedKph: 50,
    level,
    measuredAt: "2026-12-06T08:00:00Z",
    geometry: {
      type: "LineString",
      coordinates: [
        [lon, lat],
        [lon + 0.01, lat],
      ],
    },
  });

  it("refreshes separate feed bounds when reports move, touch the view or expire", () => {
    const view = new TrafficState();
    view.register({
      info: { id: "ndw-speed", country: "NL", pollIntervalS: 60 },
      poll: async () => emptySnapshot(),
    } as unknown as TrafficSource);
    const move = (lon: number) =>
      view.update(
        "ndw-speed",
        {
          ...emptySnapshot(),
          events: [event("jam", "jam", { geometry: at(lon + 5, 52) })],
          flow: [
            segment("west", "slow", "ndw-speed", [lon - 2, 52]),
            segment("east", "free", "ndw-speed", [lon, 52]),
          ].map(compactFlow),
        },
        0,
      );
    const box: [number, number, number, number] = [5.01, 52, 5.2, 52.1];
    const line = new LineIndex(
      [
        [5, 52],
        [5.2, 52],
      ],
      10,
    );
    move(5);
    // The eastern end of the last segment touches one corner of the view.
    expect(view.flowShapes(box).features).toHaveLength(1);
    expect(view.flowSpeeds(box).speeds).toHaveLength(1);
    expect(view.summary(box).flow.segments).toBe(1);
    expect(view.events(box).features).toHaveLength(0);
    move(0.1);
    expect(view.flowShapes(box).features).toHaveLength(0);
    expect(view.flowSpeeds(box).speeds).toHaveLength(0);
    expect(view.summary(box).jams).toBe(1);
    expect(view.events(box).features).toHaveLength(1);
    expect(view.eventsAlong(line).features).toHaveLength(1);
    expect(view.flowSpeeds().speeds).toHaveLength(2);
    view.expire(240_001);
    expect(view.eventsAlong(line).features).toHaveLength(0);
    expect(view.events().features).toHaveLength(0);
    expect(view.flowShapes().features).toHaveLength(0);
  });

  state.update(
    "autobahn",
    {
      ...emptySnapshot(),
      events: [
        event("j1", "jam", { delayMinutes: 5, road: "A1" }),
        event("j2", "jam", { delayMinutes: 25, road: "A3" }),
        event("c1", "closure", { blocking: true }),
        // one carriageway closed (GIPOD): the router doesn't block it, but it is a closure
        event("c2", "closure", { measure: "carriagewayClosures" }),
        event("w1", "roadworks"),
        event("w2", "roadworks", { blocking: true }),
        event("old", "accident", { active: false }),
        event("far", "jam", { geometry: at(9, 53) }),
      ],
      // a jam report drawn as a slow road: not a measurement
      flow: [{ ...segment("aj", "jam"), source: "autobahn" as const }].map(compactFlow),
    },
    Date.now(),
  );
  state.update(
    "ndw-speed",
    {
      ...emptySnapshot(),
      flow: [
        segment("a", "free"),
        segment("b", "free"),
        segment("c", "slow"),
        segment("d", "unknown"),
        // one measurement whose road splits: drawn as two pieces, counted once
        segment("e~1", "slow"),
        segment("e~2", "slow", "ndw-speed", [5.4, 52.0]), // 27 km on
      ].map(compactFlow),
    },
    Date.now(),
  );
  state.update(
    "hamburg-flow",
    {
      ...emptySnapshot(),
      flow: [
        segment("h1", "moderate", "hamburg-flow", [10.0, 53.5]),
        segment("h2", "free", "hamburg-flow", [10.0, 53.5]),
      ].map(compactFlow),
    },
    Date.now(),
  );
  state.update(
    "cita",
    {
      ...emptySnapshot(),
      events: [
        // "0 operational lanes" since 2023: a works layout (traffic on a crossover), shown as a
        // closure on the map but not routed as one
        event("lay", "closure", { source: "cita" }),
        event("cf", "closure", { source: "cita", blocking: true, routable: true }),
        // the same report twice in the feed: one closure
        event("cf", "closure", { source: "cita", blocking: true, routable: true }),
      ],
    },
    Date.now(),
  );
  const app = createApp({
    state,
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });
  const summary = async (bbox: string) =>
    (await (await app.request(`/v1/summary?bbox=${bbox}`)).json()) as TrafficSummaryResponse;

  it("counts the active reports in view and lists jams by delay, then closures", async () => {
    const s = await summary("6.5,50.5,7.5,51.5");
    // CITA's layout counts as works, its fresh closure as a closure
    expect(s).toMatchObject({ jams: 2, accidents: 0, closures: 4, roadworks: 2 });
    expect(s.flow.segments).toBe(0);
    expect(s.top.map((e) => e.id)).toEqual(["j2", "j1", "c1", "c2", "w2", "cf"]);
    expect(s.top[0]).toMatchObject({ road: "A3", delayMinutes: 25, point: [7, 51] });
    expect(s.top[0]?.description).toEqual(["first line"]);
  });

  it("counts measured road segments by level, without unknown or reported ones", async () => {
    const s = await summary("4.9,51.9,5.1,52.1");
    expect(s.flow).toEqual({ segments: 4, moderate: 0, slow: 2, jam: 0, closed: 0 });
    expect(s.jams + s.closures + s.top.length).toBe(0);
  });

  it("counts the measured segments at the centre of the view, per country of their feed", async () => {
    // the Dutch segments at 5.0,52.0 and Hamburg's at 10.0,53.5; "autobahn" (DE) only reports
    const nl = { segments: 4, moderate: 0, slow: 2, jam: 0, closed: 0 };
    const at = async (query: string) => (await summary(query)).flowAtCenter;
    // a town view: all of it is the centre
    expect(await at("4.9,51.9,5.1,52.1")).toEqual({ nl });
    // a wide view with them at its western edge: the centre is its middle half, 5.2 to 6.6,
    // where only the second piece of the split measurement lies
    const wide = await summary("4.5,51.5,7.3,52.5");
    expect(wide.flowAtCenter).toEqual({ nl: { ...nl, segments: 1, slow: 1 } });
    expect(wide.flow).toEqual(nl);
    // … unless the view is about that end of it (a panel over the map's right half)
    expect(await at("4.5,51.5,7.3,52.5&center=5.3,52.0")).toEqual({ nl });
    // 10 km around the centre always count: 5.1 is 6 km east of the segments at 52°N
    expect(await at("4.99,51.99,5.21,52.01&center=5.1,52.0")).toEqual({ nl });
    expect(await at("4.99,51.99,5.39,52.01&center=5.3,52.0")).toEqual({});
    // Hamburg with the Dutch roads at the edge: its own counts, both in `flow`
    const both = await summary("4.9,51.9,10.1,53.6&center=9.9,53.5");
    expect(both.flowAtCenter).toEqual({
      de: { segments: 2, moderate: 1, slow: 0, jam: 0, closed: 0 },
    });
    expect(both.flow).toEqual({ segments: 6, moderate: 1, slow: 2, jam: 0, closed: 0 });
  });

  it("needs a bbox, and not a whole country", async () => {
    expect((await app.request("/v1/summary")).status).toBe(400);
    expect((await app.request("/v1/summary?bbox=3,49,9,54")).status).toBe(400);
    expect((await app.request("/v1/summary?bbox=4.9,51.9,5.1,52.1&center=5")).status).toBe(400);
    expect((await app.request("/v1/summary?bbox=4.9,51.9,5.1,52.1&center=a,b")).status).toBe(400);
  });
});
