import { type BBox, parseBBox, type SourcesResponse } from "@openwebmap/shared";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import type { LiveTrafficWriter } from "./live-traffic.ts";
import type { Matcher } from "./matcher.ts";
import type { TrafficState } from "./state.ts";

/**
 * The zoom used to decide what to send: the client's zoom, but never more than the bbox
 * width plausibly allows (a padded browser view at zoom z is ~360/2^(z-4) degrees wide).
 * Stops "whole country at zoom 14" requests from pulling every segment.
 */
export function effectiveZoom(requested: number, bbox: BBox | undefined): number {
  const zoom = Number.isFinite(requested) ? requested : 14;
  if (!bbox) return Math.min(zoom, 7);
  const width = Math.max(1e-6, bbox[2] - bbox[0]);
  return Math.min(zoom, Math.log2(360 / width) + 4);
}

export function createApp(deps: {
  state: TrafficState;
  live: LiveTrafficWriter;
  matcher: Matcher;
}): Hono {
  const { state, live, matcher } = deps;
  const app = new Hono();

  app.use("*", compress());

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
  app.get("/v1/flow/shapes", (c) => {
    const { bbox, zoom, opts } = flowView(c);
    if (c.req.query("bbox") !== undefined && !bbox) return c.json({ error: "bad bbox" }, 400);
    c.header("cache-control", "public, max-age=300");
    if (zoom < 7) return c.json({ type: "FeatureCollection", epoch: state.epoch, features: [] });
    return c.json(state.flowShapes(bbox, opts));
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
