import type {
  EventsResponse,
  FlowShapesResponse,
  FlowSpeedsResponse,
  SourcesResponse,
} from "@openwebmap/shared";
import { withTimeout } from "../lib/http.ts";

const BASE = "/api/traffic/v1";

const flowQuery = (bbox: [number, number, number, number], zoom: number) =>
  `bbox=${bbox.map((n) => n.toFixed(4)).join(",")}&zoom=${Math.floor(zoom)}`;

/** Road shapes of the measured segments; `fresh` revalidates instead of using the HTTP cache. */
export async function fetchFlowShapes(
  bbox: [number, number, number, number],
  zoom: number,
  signal?: AbortSignal,
  fresh = false,
): Promise<FlowShapesResponse> {
  const res = await fetch(`${BASE}/flow/shapes?${flowQuery(bbox, zoom)}`, {
    signal: withTimeout(signal),
    ...(fresh ? { cache: "no-cache" as const } : {}),
  });
  if (!res.ok) throw new Error(`traffic flow shapes: HTTP ${res.status}`);
  return (await res.json()) as FlowShapesResponse;
}

export async function fetchFlowSpeeds(
  bbox: [number, number, number, number],
  zoom: number,
  signal?: AbortSignal,
): Promise<FlowSpeedsResponse> {
  const res = await fetch(`${BASE}/flow/speeds?${flowQuery(bbox, zoom)}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`traffic flow speeds: HTTP ${res.status}`);
  return (await res.json()) as FlowSpeedsResponse;
}

export async function fetchEvents(
  bbox?: [number, number, number, number],
  signal?: AbortSignal,
  zoom?: number,
  /** Roadworks and closures scheduled for this time (epoch ms) instead of the current view. */
  at?: number,
): Promise<EventsResponse> {
  const params = new URLSearchParams();
  if (bbox) params.set("bbox", bbox.map((n) => n.toFixed(4)).join(","));
  if (zoom !== undefined) params.set("zoom", String(Math.floor(zoom)));
  // to the minute, so that trips planned for the same time share the HTTP cache
  if (at !== undefined) params.set("at", new Date(Math.floor(at / 60_000) * 60_000).toISOString());
  const query = params.size ? `?${params}` : "";
  const res = await fetch(`${BASE}/events${query}`, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`traffic events: HTTP ${res.status}`);
  return (await res.json()) as EventsResponse;
}

export async function fetchSources(): Promise<SourcesResponse> {
  const res = await fetch(`${BASE}/sources`, { signal: withTimeout() });
  if (!res.ok) throw new Error(`traffic sources: HTTP ${res.status}`);
  return (await res.json()) as SourcesResponse;
}
