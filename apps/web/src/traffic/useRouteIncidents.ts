import type { TrafficEvent } from "@openwebmap/shared";
import { useEffect, useRef, useState } from "react";
import type { Route } from "../directions/valhalla.ts";
import { bearingDeg, type LngLat, snapToLine } from "../lib/geo.ts";
import { fetchEventsAlong, fetchPlannedAlong } from "./api.ts";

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

/** The route without live traffic, when it differs (often it is the same route). */
function otherBaseline(route: Route): LngLat[] | undefined {
  const a = route.shape;
  const b = route.baselineShape;
  if (!b) return undefined;
  const same = a.length === b.length && a.every((p, i) => p[0] === b[i]?.[0] && p[1] === b[i]?.[1]);
  return same ? undefined : b;
}

/**
 * Active traffic events along the given route, and the closures it avoids. With `refreshMs`
 * (navigation) they are looked up again that often, keeping the last answer meanwhile.
 */
export function useRouteIncidents(route: Route | undefined, refreshMs?: number): RouteIncidents {
  const [result, setResult] = useState<RouteIncidents>(NONE);
  const [tick, setTick] = useState(0);
  const shown = useRef<Route | undefined>(undefined);

  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(() => setTick((n) => n + 1), refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` asks again for the same route
  useEffect(() => {
    // a refresh keeps what is shown until the answer is there; another route starts empty
    if (shown.current !== route) setResult(NONE);
    shown.current = route;
    if (!route) return;
    const controller = new AbortController();
    const at = route.departAt;
    const { signal } = controller;
    // only events near the route (and near the route it would be without live traffic, for
    // the closures avoided), not the whole area around it
    const request =
      at !== undefined
        ? fetchPlannedAlong(route.shape, at, signal)
        : Promise.all(
            [route.shape, ...(otherBaseline(route) ? [otherBaseline(route) as LngLat[]] : [])].map(
              (shape) => fetchEventsAlong(shape, { signal, activeOnly: true }),
            ),
          ).then((parts) => {
            const seen = new Set<string>();
            return {
              type: "FeatureCollection" as const,
              features: parts
                .flatMap((p) => p.features)
                .filter((f) => !seen.has(String(f.id)) && !!seen.add(String(f.id))),
            };
          });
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
  }, [route, tick]);

  return result;
}
