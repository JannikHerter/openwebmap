import type {
  EventsResponse,
  FlowShapesResponse,
  FlowSpeedsResponse,
  SourcesResponse,
  TrafficSummaryResponse,
} from "@openwebmap/shared";
import {
  encodePolyline,
  type PackedFlowShapes,
  simplifyLine,
  unpackFlowShapes,
} from "@openwebmap/shared/polyline";
import { cumulative, densify, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { needsNewShapes } from "./flow.ts";

const BASE = "/api/traffic/v1";

const flowQuery = (bbox: [number, number, number, number], zoom: number) =>
  `bbox=${bbox.map((n) => n.toFixed(4)).join(",")}&zoom=${Math.floor(zoom)}`;

/** Road shapes of the measured segments; `fresh` revalidates instead of using the HTTP cache. */
async function fetchFlowShapes(
  bbox: [number, number, number, number],
  zoom: number,
  signal?: AbortSignal,
  fresh = false,
): Promise<FlowShapesResponse> {
  // as polylines: a third of the bytes and an eighth of the JSON of GeoJSON
  const res = await fetch(`${BASE}/flow/shapes?${flowQuery(bbox, zoom)}&format=polyline`, {
    signal: withTimeout(signal),
    ...(fresh ? { cache: "no-cache" as const } : {}),
  });
  if (!res.ok) throw new Error(`traffic flow shapes: HTTP ${res.status}`);
  return unpackFlowShapes((await res.json()) as PackedFlowShapes);
}

async function fetchFlowSpeeds(
  bbox: [number, number, number, number],
  zoom: number,
  signal?: AbortSignal,
  fresh = false,
): Promise<FlowSpeedsResponse> {
  const res = await fetch(`${BASE}/flow/speeds?${flowQuery(bbox, zoom)}`, {
    signal: withTimeout(signal),
    ...(fresh ? { cache: "no-cache" as const } : {}),
  });
  if (!res.ok) throw new Error(`traffic flow speeds: HTTP ${res.status}`);
  return (await res.json()) as FlowSpeedsResponse;
}

/** Match both halves of a flow update, even if the service reassigned ids between requests. */
export async function fetchFlow(
  bbox: [number, number, number, number],
  zoom: number,
  signal?: AbortSignal,
  known?: FlowShapesResponse,
) {
  let [shapes, speeds] = await Promise.all([
    known ?? fetchFlowShapes(bbox, zoom, signal),
    fetchFlowSpeeds(bbox, zoom, signal),
  ]);
  if (needsNewShapes(shapes, speeds)) {
    shapes = await fetchFlowShapes(bbox, zoom, signal, true);
    // The speeds can be the older cached response. Retry each half at most once.
    if (shapes.epoch !== speeds.epoch) speeds = await fetchFlowSpeeds(bbox, zoom, signal, true);
    if (shapes.epoch !== speeds.epoch) throw new Error("traffic flow: inconsistent segment ids");
  }
  return { shapes, speeds };
}

export async function fetchEvents(
  bbox?: [number, number, number, number],
  signal?: AbortSignal,
  zoom?: number,
  /** Roadworks and closures scheduled for this time (epoch ms) instead of the current view. */
  at?: number,
  /** Only what the map draws (no texts, thinned lines): see `fetchEvent` for the rest. */
  brief = false,
): Promise<EventsResponse> {
  const params = new URLSearchParams();
  if (bbox) params.set("bbox", bbox.map((n) => n.toFixed(4)).join(","));
  if (zoom !== undefined) params.set("zoom", String(Math.floor(zoom)));
  if (brief) params.set("brief", "1");
  // to the minute, so that trips planned for the same time share the HTTP cache
  if (at !== undefined) params.set("at", new Date(Math.floor(at / 60_000) * 60_000).toISOString());
  const query = params.size ? `?${params}` : "";
  const res = await fetch(`${BASE}/events${query}`, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`traffic events: HTTP ${res.status}`);
  return (await res.json()) as EventsResponse;
}

/** One event in full (title, texts, times), e.g. for the popup of a brief one. */
export async function fetchEvent(
  id: string,
  signal?: AbortSignal,
): Promise<EventsResponse["features"][number]> {
  const res = await fetch(`${BASE}/events/${encodeURIComponent(id)}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`traffic event: HTTP ${res.status}`);
  return (await res.json()) as EventsResponse["features"][number];
}

/** Up to this many points per request (the service takes 20,000 characters of polyline). */
const ALONG_POINTS = 1500;
/** Leave room below the 1,500 km limit for rounding each point to polyline5. */
const ALONG_METRES = 1_450_000;

function alongPieces(shape: LngLat[]): LngLat[][] {
  // Split long straights well below the limit. Equal steps in degrees have different
  // lengths, and the server indexes every grid cell in each segment's bounding box.
  const line = densify(simplifyLine(shape, 20), 10_000);
  const metres = cumulative(line);
  const pieces: LngLat[][] = [];
  let start = 0;
  while (start < line.length - 1) {
    const limit = (metres[start] as number) + ALONG_METRES;
    const stop = Math.min(line.length, start + ALONG_POINTS);
    let end = start + 1;
    while (end + 1 < stop && (metres[end + 1] as number) <= limit) end++;
    pieces.push(line.slice(start, end + 1));
    start = end; // share the boundary point so no part of the road goes unchecked
  }
  return pieces;
}

/**
 * Traffic events near a route, in full (the service checks each event against the line):
 * a 600 km trip needs a few kB of request, not the megabyte of its bounding box. The shape
 * is simplified to 20 m and sent in pieces if it is long.
 */
export async function fetchEventsAlong(
  shape: Array<[number, number]>,
  opts: { signal?: AbortSignal; activeOnly?: boolean; at?: number; withinM?: number } = {},
): Promise<EventsResponse> {
  const parts = await Promise.all(
    alongPieces(shape).map(async (piece) => {
      const params = new URLSearchParams({
        line: encodePolyline(piece, 5),
        within: String(opts.withinM ?? 100),
      });
      if (opts.activeOnly) params.set("active", "1");
      // to the minute, so that trips planned for the same time share the HTTP cache
      if (opts.at !== undefined)
        params.set("at", new Date(Math.floor(opts.at / 60_000) * 60_000).toISOString());
      const res = await fetch(`${BASE}/events/along?${params}`, {
        signal: withTimeout(opts.signal),
      });
      if (!res.ok) throw new Error(`traffic events along: HTTP ${res.status}`);
      return (await res.json()) as EventsResponse;
    }),
  );
  const seen = new Set<string>();
  const features = parts
    .flatMap((p) => p.features)
    .filter((f) => {
      const id = String(f.properties.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  return { type: "FeatureCollection", features };
}

/**
 * Roadworks and closures scheduled at `at` along a route. Throws if a piece can't be looked
 * up: an incomplete check must not read as "none".
 */
export function fetchPlannedAlong(
  shape: Array<[number, number]>,
  at: number,
  signal?: AbortSignal,
): Promise<EventsResponse> {
  return fetchEventsAlong(shape, { at, ...(signal ? { signal } : {}) });
}

export async function fetchSources(): Promise<SourcesResponse> {
  const res = await fetch(`${BASE}/sources`, { signal: withTimeout() });
  if (!res.ok) throw new Error(`traffic sources: HTTP ${res.status}`);
  return (await res.json()) as SourcesResponse;
}

/** Counts of what is going on in a view and its main reports (the start screen's area card). */
export async function fetchSummary(
  bbox: [number, number, number, number],
  center: [number, number],
  signal?: AbortSignal,
): Promise<TrafficSummaryResponse> {
  const query = `bbox=${bbox.map((n) => n.toFixed(4)).join(",")}&center=${center.join(",")}`;
  const res = await fetch(`${BASE}/summary?${query}`, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`traffic summary: HTTP ${res.status}`);
  return (await res.json()) as TrafficSummaryResponse;
}
