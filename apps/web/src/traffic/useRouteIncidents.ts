import type { TrafficEvent } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import type { Route } from "../directions/valhalla.ts";
import { bboxOf, bearingDeg, type LngLat, snapToLine } from "../lib/geo.ts";
import { fetchEvents } from "./api.ts";

const MAX_DISTANCE_M = 40;

function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Whether an event lies on the route and points in the same direction. */
export function eventOnRoute(event: Pick<TrafficEvent, "geometry">, route: LngLat[]): boolean {
  const coords: LngLat[] =
    event.geometry.type === "Point" ? [event.geometry.coordinates] : event.geometry.coordinates;
  const first = coords[0];
  const last = coords[coords.length - 1];
  if (!first || !last) return false;
  const a = snapToLine(route, first);
  if (!a || a.distanceM > MAX_DISTANCE_M) return false;
  if (coords.length < 2) return true;
  const b = snapToLine(route, last);
  if (!b || b.distanceM > MAX_DISTANCE_M) return false;
  // same driving direction (excludes the opposite carriageway)
  if (b.alongM <= a.alongM) return false;
  const eventBearing = bearingDeg(first, coords[1] as LngLat);
  const routeBearing = bearingDeg(route[a.index] as LngLat, route[a.index + 1] as LngLat);
  return angleDiff(eventBearing, routeBearing) < 60;
}

export interface RouteIncidents {
  /** Active events on the route itself (jams, accidents, penalized closures, ...). */
  onRoute: TrafficEvent[];
  /** Closures the route without live traffic would have used and this route avoids. */
  avoided: TrafficEvent[];
  /** For a trip planned ahead: roadworks and closures scheduled at its departure time. */
  planned: TrafficEvent[];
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
    fetchEvents([w - 0.01, s - 0.01, e + 0.01, n + 0.01], controller.signal, undefined, at)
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
      .catch(() => {});
    return () => controller.abort();
  }, [route]);

  return result;
}
