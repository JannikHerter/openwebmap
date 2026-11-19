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

/** Active traffic events along the given route. */
export function useRouteIncidents(route: Route | undefined): TrafficEvent[] {
  const [events, setEvents] = useState<TrafficEvent[]>([]);

  useEffect(() => {
    setEvents([]);
    if (!route) return;
    const controller = new AbortController();
    const [w, s, e, n] = bboxOf(route.shape);
    fetchEvents([w - 0.01, s - 0.01, e + 0.01, n + 0.01], controller.signal)
      .then((data) => {
        const found: TrafficEvent[] = [];
        for (const f of data.features) {
          const event = { ...f.properties, geometry: f.geometry } as TrafficEvent;
          if (!event.active || event.kind === "roadworks") continue;
          if (eventOnRoute(event, route.shape)) found.push(event);
        }
        setEvents(found);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [route]);

  return events;
}
