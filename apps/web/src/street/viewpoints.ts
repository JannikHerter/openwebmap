import type { StreetPicture, StreetViewpointsResponse } from "@openwebmap/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { withTimeout } from "../lib/http.ts";
import { inCountries } from "../lib/region.ts";

export const DOT_ZOOM = 16;

/** Match Android's streetArea and the places cache. Only send the rounded centre. */
function viewpointsUrl(map: MapLibreMap): string | undefined {
  const zoom = map.getZoom();
  const { lng, lat } = map.getCenter();
  if (!navigator.onLine || zoom < DOT_ZOOM || !inCountries([lng, lat])) return;
  const close = zoom >= 18;
  const grid = close ? 2000 : 1000;
  const snap = (v: number) => Math.round(v * grid) / grid;
  return `/api/places/v1/street/viewpoints?lat=${snap(lat)}&lon=${snap(lng)}&close=${close ? 1 : 0}`;
}

/** Search once per settled area. A failed search keeps the previous dots until a retry. */
export function watchViewpoints(map: MapLibreMap, show: (pictures: StreetPicture[]) => void) {
  let current: string | undefined;
  let request: AbortController | undefined;
  let retry: number | undefined;
  const load = async (url: string, signal: AbortSignal, again: boolean) => {
    try {
      const res = await fetch(url, { signal: withTimeout(signal) });
      if (!res.ok) throw new Error(`viewpoints: HTTP ${res.status}`);
      const { pictures } = (await res.json()) as StreetViewpointsResponse;
      if (!signal.aborted) show(pictures);
    } catch {
      // The service remembers a failed search for a minute.
      if (!signal.aborted && again)
        retry = window.setTimeout(() => load(url, signal, false), 60_000);
    }
  };
  const update = () => {
    const url = viewpointsUrl(map);
    if (url === current) return;
    current = url;
    request?.abort();
    window.clearTimeout(retry);
    if (!url) return show([]);
    request = new AbortController();
    void load(url, request.signal, true);
  };
  update();
  map.on("moveend", update);
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    request?.abort();
    window.clearTimeout(retry);
    map.off("moveend", update);
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}
