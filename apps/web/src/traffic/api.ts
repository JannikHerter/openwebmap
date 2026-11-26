import type {
  EventsResponse,
  FlowShapesResponse,
  FlowSpeedsResponse,
  SourcesResponse,
} from "@openwebmap/shared";
import { type PackedFlowShapes, unpackFlowShapes } from "@openwebmap/shared/polyline";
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
  // as polylines: a third of the bytes and an eighth of the JSON of GeoJSON
  const res = await fetch(`${BASE}/flow/shapes?${flowQuery(bbox, zoom)}&format=polyline`, {
    signal: withTimeout(signal),
    ...(fresh ? { cache: "no-cache" as const } : {}),
  });
  if (!res.ok) throw new Error(`traffic flow shapes: HTTP ${res.status}`);
  return unpackFlowShapes((await res.json()) as PackedFlowShapes);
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

/** The service answers `at=` for at most 30 square degrees; sections stay well below. */
const SECTION_AREA = 16;

/**
 * Boxes along a route, each small enough for a planned-events lookup: a trip across the
 * region (Groningen → Passau) is one box of 50 square degrees, its sections a few each.
 */
export function sectionBoxes(
  shape: Array<[number, number]>,
  pad = 0.01,
): Array<[number, number, number, number]> {
  const boxes: Array<[number, number, number, number]> = [];
  let box: [number, number, number, number] | undefined;
  for (const [x, y] of shape) {
    const next: [number, number, number, number] = box
      ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
      : [x, y, x, y];
    if (box && (next[2] - next[0] + 2 * pad) * (next[3] - next[1] + 2 * pad) > SECTION_AREA) {
      boxes.push(box);
      box = [x, y, x, y];
    } else box = next;
  }
  if (box) boxes.push(box);
  return boxes.map(([w, s, e, n]) => [w - pad, s - pad, e + pad, n + pad]);
}

/**
 * Roadworks and closures scheduled at `at` along a route, in sections (see sectionBoxes).
 * Throws if a section can't be looked up: an incomplete check must not read as "none".
 */
export async function fetchPlannedAlong(
  shape: Array<[number, number]>,
  at: number,
  signal?: AbortSignal,
): Promise<EventsResponse> {
  const parts = await Promise.all(
    sectionBoxes(shape).map((b) => fetchEvents(b, signal, undefined, at)),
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
  return { ...(parts[0] ?? { type: "FeatureCollection" }), features } as EventsResponse;
}

export async function fetchSources(): Promise<SourcesResponse> {
  const res = await fetch(`${BASE}/sources`, { signal: withTimeout() });
  if (!res.ok) throw new Error(`traffic sources: HTTP ${res.status}`);
  return (await res.json()) as SourcesResponse;
}
