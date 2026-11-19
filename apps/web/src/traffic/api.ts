import type { EventsResponse, FlowResponse, SourcesResponse } from "@openwebmap/shared";

const BASE = "/api/traffic/v1";

export async function fetchFlow(
  bbox: [number, number, number, number],
  zoom: number,
  signal?: AbortSignal,
): Promise<FlowResponse> {
  const res = await fetch(
    `${BASE}/flow?bbox=${bbox.map((n) => n.toFixed(4)).join(",")}&zoom=${Math.floor(zoom)}`,
    {
      ...(signal ? { signal } : {}),
    },
  );
  if (!res.ok) throw new Error(`traffic flow: HTTP ${res.status}`);
  return (await res.json()) as FlowResponse;
}

export async function fetchEvents(
  bbox?: [number, number, number, number],
  signal?: AbortSignal,
): Promise<EventsResponse> {
  const query = bbox ? `?bbox=${bbox.map((n) => n.toFixed(4)).join(",")}` : "";
  const res = await fetch(`${BASE}/events${query}`, { ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`traffic events: HTTP ${res.status}`);
  return (await res.json()) as EventsResponse;
}

export async function fetchSources(): Promise<SourcesResponse> {
  const res = await fetch(`${BASE}/sources`);
  if (!res.ok) throw new Error(`traffic sources: HTTP ${res.status}`);
  return (await res.json()) as SourcesResponse;
}
