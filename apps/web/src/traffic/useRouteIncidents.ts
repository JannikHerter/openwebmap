import type { EventsResponse, TrafficEvent } from "@openwebmap/shared";
import { useEffect, useMemo, useState } from "react";
import type { Route } from "../directions/valhalla.ts";
import { bearingDeg, type LngLat, snapWithin } from "../lib/geo.ts";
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
export function routeEventMatcher(route: LngLat[]) {
  // Build once per batch, only if there are reports to check.
  let near: ReturnType<typeof snapWithin> | undefined;
  return ({ geometry }: Pick<TrafficEvent, "geometry">): boolean => {
    near ??= snapWithin(route, MAX_DISTANCE_M);
    if (geometry.type === "Point") return !!near(geometry.coordinates);
    const coords = geometry.coordinates;
    if (coords.length === 1) return !!near(coords[0] as LngLat);
    // Only the first and last points on the route determine the direction.
    for (let i = 0; i < coords.length - 1; i++) {
      const a = near(coords[i] as LngLat);
      if (!a) continue;
      const eventBearing = bearingDeg(coords[i] as LngLat, coords[i + 1] as LngLat);
      const routeBearing = bearingDeg(route[a.index] as LngLat, route[a.index + 1] as LngLat);
      if (angleDiff(eventBearing, routeBearing) >= 60) return false;
      for (let j = coords.length - 1; j > i; j--) {
        const b = near(coords[j] as LngLat);
        if (b) return b.alongM > a.alongM;
      }
      return false;
    }
    return false;
  };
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
function otherBaseline(a?: LngLat[], b?: LngLat[]): LngLat[] | undefined {
  if (!a || !b) return undefined;
  const same = a.length === b.length && a.every((p, i) => p[0] === b[i]?.[0] && p[1] === b[i]?.[1]);
  return same ? undefined : b;
}

interface Reports {
  line: LngLat[];
  at: number | undefined;
  tick: number;
  features?: EventsResponse["features"];
}

/** Keep a line's last good reports during a refresh, never across trips. */
function useReports(line: LngLat[] | undefined, at: number | undefined, tick: number) {
  const [reports, setReports] = useState<Reports>();
  useEffect(() => {
    setReports((last) => (last && last.line === line && last.at === at ? last : undefined));
    if (!line) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request =
      at === undefined
        ? fetchEventsAlong(line, { signal, activeOnly: true })
        : fetchPlannedAlong(line, at, signal);
    request
      .then(({ features }) => {
        if (!signal.aborted) setReports({ line, at, tick, features });
      })
      .catch(() => {
        // A scheduled trip must explicitly say when the lookup was incomplete.
        if (!signal.aborted && at !== undefined) setReports({ line, at, tick });
      });
    return () => controller.abort();
  }, [line, at, tick]);
  return reports && reports.line === line && reports.at === at ? reports : undefined;
}

/**
 * Active traffic events along the given route, and the closures it avoids. With `refreshMs`
 * (navigation) they are looked up again that often, keeping the last answer meanwhile.
 */
export function useRouteIncidents(route: Route | undefined, refreshMs?: number): RouteIncidents {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(() => setTick((n) => n + 1), refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs]);

  // A different comparison line can arrive much later. Neither its arrival nor a slow
  // or failed comparison should restart or hold up reports on the selected route.
  const shape = route?.shape;
  const at = route?.departAt;
  const baseline = useMemo(
    () => (at === undefined ? otherBaseline(shape, route?.baselineShape) : undefined),
    [shape, route?.baselineShape, at],
  );
  const current = useReports(shape, at, tick);
  const comparison = useReports(baseline, undefined, tick);
  const [shown, setShown] = useState<{
    shape: LngLat[];
    baseline: LngLat[] | undefined;
    at: number | undefined;
    result: RouteIncidents;
  }>();
  useEffect(() => {
    if (!current || !shape) {
      setShown(undefined);
      return;
    }
    if (current.tick !== tick) return;
    const matches = routeEventMatcher(shape);
    if (at !== undefined) {
      const planned = current.features
        ?.map((f) => ({ ...f.properties, geometry: f.geometry }))
        .filter(matches)
        .sort((a, b) => Number(b.kind === "closure") - Number(a.kind === "closure"));
      const result = planned ? { ...NONE, planned } : { ...NONE, plannedFailed: true };
      setShown({ shape, at, baseline, result });
      return;
    }
    const seen = new Set<string>();
    const onRoute: TrafficEvent[] = [];
    const avoided: TrafficEvent[] = [];
    const onBaseline = baseline && routeEventMatcher(baseline);
    // Only combine responses from the same refresh. An older response from the
    // comparison route can still contain a jam the selected route just cleared.
    const paired = comparison?.tick === tick;
    for (const reports of [current, paired ? comparison : undefined]) {
      for (const f of reports?.features ?? []) {
        const { id, active, kind } = f.properties;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!active || kind === "roadworks") continue;
        const event = { ...f.properties, geometry: f.geometry };
        if (matches(event)) onRoute.push(event);
        else if (event.blocking && onBaseline?.(event)) avoided.push(event);
      }
    }
    setShown((previous) => {
      // While waiting, keep only the closures already known to be avoided.
      const keep =
        baseline && !paired && previous?.shape === shape && previous.baseline === baseline
          ? previous.result.avoided.filter((e) => !seen.has(e.id))
          : [];
      return {
        shape,
        at,
        baseline,
        result: { onRoute, avoided: [...avoided, ...keep], planned: [] },
      };
    });
  }, [shape, baseline, current, comparison, at, tick]);
  return shown && shown.shape === shape && shown.at === at ? shown.result : NONE;
}
