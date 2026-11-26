import type { TrafficEvent } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import type { Route } from "../directions/valhalla.ts";
import { bboxOf, bearingDeg, type LngLat, snapToLine } from "../lib/geo.ts";
import { fetchEvents, fetchPlannedAlong } from "./api.ts";

const MAX_DISTANCE_M = 40;

function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Whether an event lies on the route and points in the same direction. A closure the route
 * only partly uses (it joins or leaves the closed road midway) counts too: at least two of its
 * points on the route, in driving order.
 */
export function eventOnRoute(event: Pick<TrafficEvent, "geometry">, route: LngLat[]): boolean {
  const coords: LngLat[] =
    event.geometry.type === "Point" ? [event.geometry.coordinates] : event.geometry.coordinates;
  if (!coords.length) return false;
  const on = coords
    .map((p, i) => ({ i, snap: snapToLine(route, p) }))
    .filter((x) => x.snap && x.snap.distanceM <= MAX_DISTANCE_M);
  if (coords.length < 2) return on.length > 0;
  const a = on[0];
  const b = on[on.length - 1];
  if (!a?.snap || !b?.snap || a === b) return false;
  // same driving direction (excludes the opposite carriageway)
  if (b.snap.alongM <= a.snap.alongM) return false;
  const eventBearing = bearingDeg(coords[a.i] as LngLat, coords[a.i + 1] as LngLat);
  const routeBearing = bearingDeg(route[a.snap.index] as LngLat, route[a.snap.index + 1] as LngLat);
  return angleDiff(eventBearing, routeBearing) < 60;
}

export interface RouteIncidents {
  /** Active events on the route itself (jams, accidents, penalized closures, ...). */
  onRoute: TrafficEvent[];
  /** Closures the route without live traffic would have used and this route avoids. */
  avoided: TrafficEvent[];
  /** For a trip planned ahead: roadworks and closures scheduled at its departure time. */
  planned: TrafficEvent[];
  /** The schedule couldn't be looked up (all or part of the route). */
  plannedFailed?: boolean;
}

const NONE: RouteIncidents = { onRoute: [], avoided: [], planned: [] };

/** Active traffic events along the given route, and the closures it avoids. */
export function useRouteIncidents(route: Route | undefined): RouteIncidents {
  const [result, setResult] = useState<RouteIncidents>(NONE);

  useEffect(() => {
    setResult(NONE);
    if (!route) return;
    const controller = new AbortController();
    const shapes = route.baselineShape ? [route.shape, route.baselineShape] : [route.shape];
    const boxes = shapes.map(bboxOf);
    const w = Math.min(...boxes.map((b) => b[0]));
    const s = Math.min(...boxes.map((b) => b[1]));
    const e = Math.max(...boxes.map((b) => b[2]));
    const n = Math.max(...boxes.map((b) => b[3]));
    const at = route.departAt;
    // a trip planned ahead: its schedule along the route, in sections (long trips are large)
    const request =
      at !== undefined
        ? fetchPlannedAlong(route.shape, at, controller.signal)
        : fetchEvents([w - 0.01, s - 0.01, e + 0.01, n + 0.01], controller.signal);
    request
      .then((data) => {
        if (at !== undefined) {
          const planned = data.features
            .map((f) => ({ ...f.properties, geometry: f.geometry }) as TrafficEvent)
            .filter((event) => eventOnRoute(event, route.shape))
            .sort((a, b) => Number(b.kind === "closure") - Number(a.kind === "closure"));
          setResult({ ...NONE, planned });
          return;
        }
        const onRoute: TrafficEvent[] = [];
        const avoided: TrafficEvent[] = [];
        for (const f of data.features) {
          const event = { ...f.properties, geometry: f.geometry } as TrafficEvent;
          if (!event.active || event.kind === "roadworks") continue;
          if (eventOnRoute(event, route.shape)) onRoute.push(event);
          else if (
            event.blocking &&
            route.baselineShape &&
            eventOnRoute(event, route.baselineShape)
          ) {
            avoided.push(event);
          }
        }
        setResult({ onRoute, avoided, planned: [] });
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError" && at !== undefined)
          setResult({ ...NONE, plannedFailed: true });
      });
    return () => controller.abort();
  }, [route]);

  return result;
}
