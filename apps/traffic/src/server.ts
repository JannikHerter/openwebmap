import { parseBBox, type SourcesResponse } from "@openwebmap/shared";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import type { LiveTrafficWriter } from "./live-traffic.ts";
import type { Matcher } from "./matcher.ts";
import type { TrafficState } from "./state.ts";

export function createApp(deps: {
  state: TrafficState;
  live: LiveTrafficWriter;
  matcher: Matcher;
}): Hono {
  const { state, live, matcher } = deps;
  const app = new Hono();

  app.use("*", cors({ origin: "*", allowMethods: ["GET"] }));
  app.use("*", compress());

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
    const activeOnly = c.req.query("active") === "1";
    // Zoomed out, the whole country is in view: only send what affects routes (a few hundred
    // instead of ~4,000 events incl. every roadworks site).
    const zoom = Number(c.req.query("zoom") ?? 14);
    const routingRelevantOnly = Number.isFinite(zoom) && zoom < 9;
    c.header("cache-control", "public, max-age=60");
    return c.json(state.events(bbox, { activeOnly, routingRelevantOnly }));
  });

  app.get("/v1/flow", (c) => {
    const bbox = parseBBox(c.req.query("bbox"));
    // Clients pass the zoom level; at low zoom only major roads are returned to keep
    // payloads small.
    const zoom = Number(c.req.query("zoom") ?? 14);
    const maxRoadClassRank = zoom < 8 ? 0 : zoom < 10 ? 1 : zoom < 11 ? 2 : zoom < 12 ? 4 : 99;
    c.header("cache-control", "public, max-age=60");
    return c.json(state.flow(bbox, { maxRoadClassRank }));
  });

  return app;
}
