import { getHeapStatistics, type HeapInfo } from "node:v8";
import { gunzipSync } from "node:zlib";
import { type BBox, parseBBox, type SourcesResponse } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { clientKey, RateLimiter } from "@openwebmap/shared/limits";
import { decodePolyline, packFlowShapes } from "@openwebmap/shared/polyline";
import { type Context, Hono } from "hono";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import { LineIndex } from "./along.ts";
import { archiveRoutes } from "./archive-feed.ts";
import type { LiveTrafficStatus } from "./live-traffic.ts";
import type { Matcher } from "./matcher.ts";
import { acceptsGzip, type CachedBody, ResponseCache } from "./response-cache.ts";
import { flowPrecision, type TrafficState } from "./state.ts";

/**
 * The zoom used to decide what to send: the client's zoom, but never more than the bbox
 * width plausibly allows (a padded browser view at zoom z is ~360/2^(z-4) degrees wide).
 * Stops "whole country at zoom 14" requests from pulling every segment. `headroom` raises
 * what the size allows, never above the client's zoom.
 */
export function effectiveZoom(requested: number, bbox: BBox | undefined, headroom = 0): number {
  const zoom = Number.isFinite(requested) ? requested : 14;
  if (!bbox) return Math.min(zoom, 5); // motorways only
  // the larger side (a tall box is as much data as a wide one), against a wide screen with
  // the client's padding
  const width = bbox[2] - bbox[0];
  const height = bbox[3] - bbox[1];
  const span = Math.max(1e-6, width, height * 1.6);
  // more than a browser shows at street level (~0.7 square degrees at zoom 12, padded):
  // zoom 9 at most (plus `headroom`), whatever zoom is asked for
  const cap = width * height > 2 ? 9 : Number.POSITIVE_INFINITY;
  return Math.min(zoom, Math.min(Math.log2(360 / span) + 4, cap) + headroom);
}

/**
 * A tilted view reaches far past the screen's width: at 70° on a 4K screen its size alone
 * suggests 2.3 zoom levels less than the client's. Road classes get that room, so tilting the
 * map takes no road's colour away.
 */
const TILT_HEADROOM = 3;

/** Drop line vertices closer than ~1 screen pixel at this zoom (metres). */
const simplifyFor = (zoom: number) =>
  zoom < 9 ? 300 : zoom < 10 ? 150 : zoom < 12 ? 40 : zoom < 14 ? 10 : 0;

/**
 * The road classes the basemap draws at a zoom, so a road has its colour for as long as the
 * map shows it: motorways at any zoom, trunk roads from 6, primary from 7, secondary and
 * tertiary from 9, the rest from 12.
 */
const maxRoadClassRankFor = (zoom: number) =>
  zoom < 6 ? 0 : zoom < 7 ? 1 : zoom < 9 ? 2 : zoom < 12 ? 4 : 99;

/** A trip planned ahead asks for its own area; Köln → München is about 20 square degrees. */
const MAX_PLANNED_AREA = 30;

/**
 * The area card asks for at most 3° × 3° around the view's centre (a tilted view reaches the
 * horizon), on a grid that adds up to a cell per side.
 */
const MAX_SUMMARY_AREA = 16;

/** How far from a route `/v1/events/along?closing=1` looks: a detour's width. */
const MAX_CLOSING_WITHIN_M = 5_000;

export function createApp(deps: {
  state: TrafficState;
  live: { readonly status: LiveTrafficStatus };
  matcher: Matcher;
  graphKnown?: () => boolean;
  limits?: { requests: RateLimiter; sources: RateLimiter };
  cache?: ResponseCache;
}): Hono {
  const { state, live, matcher } = deps;
  const app = new Hono();

  // before the compression: the archive asks for a lot, over the local network
  app.route("/internal/archive", archiveRoutes(state));

  app.use("*", compress());

  // Per client, like the places service (map moves come in bursts of three requests). The
  // sources list (the Traffic panel, every 30 s while it is open) counts on its own: a single
  // small answer, which a client whose map moves used up `requests` shouldn't lose. The e2e
  // tests are one client: the panel's test failed when other tests' map moves had used it up.
  const limits = deps.limits ?? {
    requests: new RateLimiter(180, 3),
    sources: new RateLimiter(60, 1),
  };
  app.use("/v1/*", async (c, next) => {
    const remote = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming?.socket?.remoteAddress;
    const limiter = c.req.path === "/v1/sources" ? limits.sources : limits.requests;
    if (!limiter.take(clientKey(c.req.header("x-client-ip"), remote)))
      return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    await next();
  });

  /**
   * An ETag of the body: when a poll brought nothing new for this view (road shapes nearly
   * always, events often), browsers and a CDN revalidate for a few bytes.
   */
  app.use("/v1/events", etag({ weak: true }));
  app.use("/v1/events/*", etag({ weak: true }));
  app.use("/v1/flow/*", etag({ weak: true }));

  /**
   * While a source of a view is still loading (`TrafficState.loading`), its answers are errors:
   * the apps take any other for all there is, and would show "no closures" and wipe those they
   * know. On an error they keep them, or say that they couldn't look, and ask again.
   */
  const stillLoading = (c: Context) =>
    c.json({ error: "still loading, try again in a moment" }, 503, {
      "cache-control": "no-store",
      "retry-after": "5",
    });

  app.get("/health", (c) => c.json({ ok: true }));

  // The gateway asks before a live search. It needs no route coordinates for this.
  app.get("/routing-traffic", (c) => {
    const missing = deps.graphKnown?.() === false ? undefined : live.status.missingSources;
    c.header("Cache-Control", "no-store");
    c.header(
      "X-Owm-Traffic-Missing",
      missing ? state.routingLoading(missing).join(",") || "none" : "*",
    );
    return c.body(null, 204);
  });

  app.get("/v1/sources", (c) => {
    const body: SourcesResponse & {
      matcher: typeof matcher.stats;
      liveTrafficError?: string;
      shortcutIndex?: LiveTrafficStatus["shortcutIndex"];
      shortcutIndexError?: string;
      memory: { usage: NodeJS.MemoryUsage; heap: HeapInfo };
    } = {
      sources: state.statuses(),
      liveTraffic: {
        enabled: live.status.enabled,
        edgesWithTraffic: live.status.edgesWithTraffic,
        closedEdges: live.status.closedEdges,
        shortcutsWithTraffic: live.status.shortcutsWithTraffic,
        closedShortcuts: live.status.closedShortcuts,
        ...(live.status.lastWriteAt ? { lastWriteAt: live.status.lastWriteAt } : {}),
      },
      matcher: matcher.stats,
      ...(live.status.error ? { liveTrafficError: live.status.error } : {}),
      ...(live.status.shortcutIndex ? { shortcutIndex: live.status.shortcutIndex } : {}),
      ...(live.status.shortcutIndexError
        ? { shortcutIndexError: live.status.shortcutIndexError }
        : {}),
      // bytes; `heap.used_heap_size` against `heap.heap_size_limit` shows how close the heap
      // cap (NODE_OPTIONS=--max-old-space-size, TRAFFIC_HEAP_MB in compose) is
      memory: { usage: process.memoryUsage(), heap: getHeapStatistics() },
    };
    return c.json(body);
  });

  app.get("/v1/events", (c) => {
    const bbox = parseBBox(c.req.query("bbox"));
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
    if (state.loading("events", bbox)) return stillLoading(c);
    const activeOnly = c.req.query("active") === "1";
    c.header("cache-control", "public, max-age=60");
    // `?at=<ISO time>`: what is scheduled then, in full detail, for a trip planned ahead
    const at = Date.parse(c.req.query("at") ?? "");
    if (Number.isFinite(at)) {
      // the whole region's schedule is megabytes: a trip asks for its own area
      if (!bbox) return c.json({ error: "at= needs a bbox" }, 400);
      if ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) > MAX_PLANNED_AREA)
        return c.json({ error: "bbox too large for at=" }, 400);
      return c.json(state.events(bbox, { plannedAt: at }));
    }
    // Zoomed out, the whole country is in view: only send what affects routes (a few hundred
    // instead of ~4,000 events incl. every roadworks site).
    const zoom = effectiveZoom(Number(c.req.query("zoom") ?? 14), bbox);
    const zoomedOut = Number.isFinite(zoom) && zoom < 9;
    // `brief=1`: what the map draws, without texts and with lines thinned for the zoom (the
    // map's layer; the popup asks /v1/events/:id). A view over the Netherlands at zoom 9 is
    // 0.8 MB gzipped in full, mostly description texts.
    const brief = c.req.query("brief") === "1";
    return c.json(
      state.events(bbox, {
        activeOnly,
        routingRelevantOnly: zoomedOut,
        pointsOnly: zoomedOut,
        ...(brief ? { brief, simplifyM: simplifyFor(zoom) } : {}),
      }),
    );
  });

  /**
   * What is going on in a view, counted (the start screen's area card): `?bbox=`, at most
   * a few hundred kilometres across (a counted country says nothing about "this area").
   * `&center=lon,lat` is the point the view is about, where it isn't the bbox's middle (a
   * tilted map, a panel over part of it): see `TrafficSummaryResponse.flowAtCenter`.
   */
  app.get("/v1/summary", (c) => {
    const bbox = parseBBox(c.req.query("bbox"));
    if (!bbox) return c.json({ error: "bbox required" }, 400);
    if ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) > MAX_SUMMARY_AREA)
      return c.json({ error: "bbox too large" }, 400);
    const at = c.req.query("center");
    const center = at?.split(",").map(Number);
    if (at !== undefined && (center?.length !== 2 || !center.every(Number.isFinite)))
      return c.json({ error: "bad center" }, 400);
    if (state.loading("flow", bbox) || state.loading("events", bbox)) return stillLoading(c);
    c.header("cache-control", "public, max-age=60");
    return c.json(state.summary(bbox, center as [number, number] | undefined));
  });

  /**
   * Events near a route: `line` is an encoded polyline (precision 5, up to ~1,500 km;
   * simplify it first), `within` metres (≤ 500). `active=1` and `at=<ISO time>` as above.
   * `closing=1`: only the closures the router applies now (blocked or penalized), and then
   * `within` up to 5,000 m: the closures a detour could run into, which the app's own router
   * avoids when it routes without a connection.
   */
  app.get("/v1/events/along", (c) => {
    const encoded = c.req.query("line") ?? "";
    if (!encoded || encoded.length > 20_000)
      return c.json({ error: "line required (≤ 20,000 chars)" }, 400);
    const line = decodePolyline(encoded, 5);
    if (
      line.length < 2 ||
      line.length > 5000 ||
      line.some(
        ([x, y]) =>
          !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90,
      )
    )
      return c.json({ error: "bad line" }, 400);
    let lengthM = 0;
    for (let i = 1; i < line.length; i++)
      lengthM += distanceM(line[i - 1] as [number, number], line[i] as [number, number]);
    if (lengthM > 1_500_000) return c.json({ error: "line too long" }, 400);
    const closing = c.req.query("closing") === "1";
    const within = Math.max(
      20,
      Math.min(closing ? MAX_CLOSING_WITHIN_M : 500, Number(c.req.query("within") ?? 100) || 100),
    );
    const at = Date.parse(c.req.query("at") ?? "");
    const index = new LineIndex(line, within);
    if (state.loading("events", index.bbox)) return stillLoading(c);
    c.header("cache-control", "public, max-age=60");
    return c.json(
      state.eventsAlong(index, {
        activeOnly: c.req.query("active") === "1",
        closingOnly: closing,
        ...(Number.isFinite(at) ? { plannedAt: at } : {}),
      }),
    );
  });

  app.get("/v1/events/:id", (c) => {
    const event = state.event(c.req.param("id"));
    if (!event && state.loading("events")) return stillLoading(c);
    if (!event) return c.json({ error: "no such event (it may have ended)" }, 404);
    c.header("cache-control", "public, max-age=60");
    return c.json(event);
  });

  /** What to send for a view: the roads the map draws there, thinner lines when zoomed out. */
  const flowView = (c: { req: { query: (k: string) => string | undefined } }) => {
    const bbox = parseBBox(c.req.query("bbox"));
    const requested = Number(c.req.query("zoom") ?? 14);
    const maxRoadClassRank = maxRoadClassRankFor(effectiveZoom(requested, bbox, TILT_HEADROOM));
    const simplifyM = simplifyFor(effectiveZoom(requested, bbox));
    return { bbox, opts: { maxRoadClassRank, simplifyM } };
  };

  // Shapes and speeds are separate: the shapes are most of the bytes and hardly change, so a
  // client downloads them once per view and then only the speeds (a few % of the size).
  // `format=polyline` sends them as encoded polylines (`PackedFlowShapes`), about a third of
  // the gzipped size of GeoJSON and an eighth of the JSON to parse.
  //
  // Both are kept per view until a poll changes the data (`ResponseCache`). Scanning the
  // segments, writing the JSON, hashing and compressing it took 90-120 ms for the shapes of
  // a view over the Randstad and 18 ms for its speeds (55-70 ms and 10 ms when the answer
  // was a 304), on the one thread, for every viewer; from the cache it is under 1 ms.
  const cache = deps.cache ?? new ResponseCache();
  const sendCached = (c: Context, body: CachedBody, maxAgeS: number) => {
    c.header("cache-control", `public, max-age=${maxAgeS}`);
    c.header("content-type", "application/json");
    c.header("vary", "Accept-Encoding");
    // the ETag middleware above answers 304 from this one instead of hashing the body
    c.header("etag", body.etag);
    if (!acceptsGzip(c.req.header("accept-encoding")))
      return c.body(gunzipSync(body.gzip) as Uint8Array<ArrayBuffer>);
    c.header("content-encoding", "gzip");
    return c.body(body.gzip);
  };
  const viewKey = (bbox: BBox | undefined, opts: { maxRoadClassRank: number; simplifyM: number }) =>
    `${bbox ? bbox.join(",") : "all"}|${opts.maxRoadClassRank}|${opts.simplifyM}`;

  app.get("/v1/flow/shapes", async (c) => {
    const { bbox, opts } = flowView(c);
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
    const packed = c.req.query("format") === "polyline";
    if (state.loading("flow", bbox)) return stillLoading(c);
    const body = await cache.get(
      `shapes|${packed ? "p" : "g"}|${viewKey(bbox, opts)}`,
      state.shapesVersion,
      () => {
        const shapes = state.flowShapes(bbox, opts);
        return packed ? packFlowShapes(shapes, flowPrecision(opts.simplifyM)) : shapes;
      },
    );
    return sendCached(c, body, 300);
  });

  app.get("/v1/flow/speeds", async (c) => {
    const { bbox, opts } = flowView(c);
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
    if (state.loading("flow", bbox)) return stillLoading(c);
    const body = await cache.get(`speeds|${viewKey(bbox, opts)}`, state.flowVersion, () =>
      state.flowSpeeds(bbox, opts),
    );
    return sendCached(c, body, 30);
  });

  return app;
}
