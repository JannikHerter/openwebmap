import { type BBox, parseBBox, type SourcesResponse } from "@openwebmap/shared";
import { clientKey, RateLimiter } from "@openwebmap/shared/limits";
import { packFlowShapes } from "@openwebmap/shared/polyline";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import type { LiveTrafficWriter } from "./live-traffic.ts";
import type { Matcher } from "./matcher.ts";
import { flowPrecision, type TrafficState } from "./state.ts";

/**
 * The zoom used to decide what to send: the client's zoom, but never more than the bbox
 * width plausibly allows (a padded browser view at zoom z is ~360/2^(z-4) degrees wide).
 * Stops "whole country at zoom 14" requests from pulling every segment.
 */
export function effectiveZoom(requested: number, bbox: BBox | undefined): number {
  const zoom = Number.isFinite(requested) ? requested : 14;
  if (!bbox) return Math.min(zoom, 7);
  // the larger side (a tall box is as much data as a wide one), against a wide screen with
  // the client's padding
  const width = bbox[2] - bbox[0];
  const height = bbox[3] - bbox[1];
  const span = Math.max(1e-6, width, height * 1.6);
  // more than a browser shows at street level (~0.7 square degrees at zoom 12, padded):
  // motorway and trunk detail at most, whatever zoom is asked for
  const cap = width * height > 2 ? 9 : Number.POSITIVE_INFINITY;
  return Math.min(zoom, Math.log2(360 / span) + 4, cap);
}

/** A trip planned ahead asks for its own area; Köln → München is about 20 square degrees. */
const MAX_PLANNED_AREA = 30;

export function createApp(deps: {
  state: TrafficState;
  live: LiveTrafficWriter;
  matcher: Matcher;
  limiter?: RateLimiter;
}): Hono {
  const { state, live, matcher } = deps;
  const app = new Hono();

  app.use("*", compress());

  // per client, like the places service (map moves come in bursts of three requests)
  const limiter = deps.limiter ?? new RateLimiter(180, 3);
  app.use("/v1/*", async (c, next) => {
    const remote = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming?.socket?.remoteAddress;
    if (!limiter.take(clientKey(c.req.header("x-client-ip"), remote)))
      return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    await next();
  });

  /**
   * An ETag of the body: when a poll brought nothing new for this view (road shapes nearly
   * always, events often), browsers and a CDN revalidate for a few bytes.
   */
  app.use("/v1/events", etag({ weak: true }));
  app.use("/v1/flow/*", etag({ weak: true }));

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/v1/sources", (c) => {
    const body: SourcesResponse & { matcher: typeof matcher.stats; liveTrafficError?: string } = {
      sources: state.statuses(),
      liveTraffic: {
        enabled: live.status.enabled,
        edgesWithTraffic: live.status.edgesWithTraffic,
        closedEdges: live.status.closedEdges,
        ...(live.status.lastWriteAt ? { lastWriteAt: live.status.lastWriteAt } : {}),
      },
      matcher: matcher.stats,
      ...(live.status.error ? { liveTrafficError: live.status.error } : {}),
    };
    return c.json(body);
  });

  app.get("/v1/events", (c) => {
    const bbox = parseBBox(c.req.query("bbox"));
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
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
    return c.json(
      state.events(bbox, { activeOnly, routingRelevantOnly: zoomedOut, pointsOnly: zoomedOut }),
    );
  });

  /** What to send for a view: fewer road classes and thinner lines when zoomed out. */
  const flowView = (c: { req: { query: (k: string) => string | undefined } }) => {
    const bbox = parseBBox(c.req.query("bbox"));
    const zoom = effectiveZoom(Number(c.req.query("zoom") ?? 14), bbox);
    const maxRoadClassRank = zoom < 9 ? 0 : zoom < 10 ? 1 : zoom < 11 ? 2 : zoom < 12 ? 4 : 99;
    // drop vertices closer than ~1 screen pixel at this zoom
    const simplifyM = zoom < 9 ? 300 : zoom < 10 ? 150 : zoom < 12 ? 40 : zoom < 14 ? 10 : 0;
    return { bbox, zoom, opts: { maxRoadClassRank, simplifyM } };
  };

  // Shapes and speeds are separate: the shapes are most of the bytes and hardly change, so a
  // client downloads them once per view and then only the speeds (a few % of the size).
  // `format=polyline` sends them as encoded polylines (`PackedFlowShapes`), about a third of
  // the gzipped size of GeoJSON and an eighth of the JSON to parse.
  app.get("/v1/flow/shapes", (c) => {
    const { bbox, zoom, opts } = flowView(c);
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
    c.header("cache-control", "public, max-age=300");
    const shapes =
      zoom < 7
        ? { type: "FeatureCollection" as const, epoch: state.epoch, features: [] }
        : state.flowShapes(bbox, opts);
    if (c.req.query("format") === "polyline")
      return c.json(packFlowShapes(shapes, flowPrecision(opts.simplifyM)));
    return c.json(shapes);
  });

  app.get("/v1/flow/speeds", (c) => {
    const { bbox, zoom, opts } = flowView(c);
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
    c.header("cache-control", "public, max-age=30");
    if (zoom < 7) return c.json({ epoch: state.epoch, speeds: [], measuredAt: {} });
    return c.json(state.flowSpeeds(bbox, opts));
  });

  return app;
}
