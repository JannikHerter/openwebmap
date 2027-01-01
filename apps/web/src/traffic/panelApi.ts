import type { SourcesResponse, TrafficSummaryResponse } from "@openwebmap/shared";
import { withTimeout } from "../lib/http.ts";

// Only the panels need these requests. Keep them out of the map's first download.
const BASE = "/api/traffic/v1";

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
