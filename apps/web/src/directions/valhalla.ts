import { decodePolyline6, type LngLat } from "../lib/geo.ts";
import { locale } from "../lib/i18n.ts";

export type TravelMode = "auto" | "bicycle" | "pedestrian";

export interface RouteOptions {
  avoidTolls: boolean;
  avoidHighways: boolean;
  avoidFerries: boolean;
}

export interface Maneuver {
  type: number;
  instruction: string;
  verbalPre?: string;
  verbalAlert?: string;
  verbalPost?: string;
  streetNames: string[];
  lengthM: number;
  timeS: number;
  beginShapeIndex: number;
  endShapeIndex: number;
  roundaboutExit?: number;
}

export interface Route {
  id: string;
  shape: LngLat[];
  maneuvers: Maneuver[];
  lengthM: number;
  timeS: number;
  /** Duration without live traffic, if it could be computed. */
  baselineTimeS?: number;
  hasToll: boolean;
  hasHighway: boolean;
  hasFerry: boolean;
  /** The most important street names along the route, for "via ..." labels. */
  via: string[];
}

interface ValhallaManeuver {
  type: number;
  instruction: string;
  verbal_pre_transition_instruction?: string;
  verbal_transition_alert_instruction?: string;
  verbal_post_transition_instruction?: string;
  street_names?: string[];
  length: number;
  time: number;
  begin_shape_index: number;
  end_shape_index: number;
  roundabout_exit_count?: number;
}

interface ValhallaTrip {
  legs: Array<{ shape: string; maneuvers: ValhallaManeuver[] }>;
  summary: {
    length: number;
    time: number;
    has_toll?: boolean;
    has_highway?: boolean;
    has_ferry?: boolean;
  };
}

interface ValhallaResponse {
  trip?: ValhallaTrip;
  alternates?: Array<{ trip: ValhallaTrip }>;
  error?: string;
  error_code?: number;
}

export class RoutingError extends Error {
  readonly noRoute: boolean;
  constructor(message: string, noRoute: boolean) {
    super(message);
    this.noRoute = noRoute;
  }
}

function toRoute(trip: ValhallaTrip, id: string): Route {
  const shape: LngLat[] = [];
  const maneuvers: Maneuver[] = [];
  for (const leg of trip.legs) {
    const offset = shape.length > 0 ? shape.length - 1 : 0;
    const legShape = decodePolyline6(leg.shape);
    shape.push(...(shape.length > 0 ? legShape.slice(1) : legShape));
    for (const m of leg.maneuvers) {
      // drop intermediate "arrive" maneuvers of via points except the last leg's
      const maneuver: Maneuver = {
        type: m.type,
        instruction: m.instruction,
        streetNames: m.street_names ?? [],
        lengthM: m.length * 1000,
        timeS: m.time,
        beginShapeIndex: m.begin_shape_index + offset,
        endShapeIndex: m.end_shape_index + offset,
      };
      if (m.verbal_pre_transition_instruction)
        maneuver.verbalPre = m.verbal_pre_transition_instruction;
      if (m.verbal_transition_alert_instruction)
        maneuver.verbalAlert = m.verbal_transition_alert_instruction;
      if (m.verbal_post_transition_instruction)
        maneuver.verbalPost = m.verbal_post_transition_instruction;
      if (m.roundabout_exit_count) maneuver.roundaboutExit = m.roundabout_exit_count;
      maneuvers.push(maneuver);
    }
  }

  // "via" = names of the longest stretches
  const byName = new Map<string, number>();
  for (const m of maneuvers) {
    const name = m.streetNames[0];
    if (name) byName.set(name, (byName.get(name) ?? 0) + m.lengthM);
  }
  const via = [...byName.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name]) => name);

  return {
    id,
    shape,
    maneuvers,
    lengthM: trip.summary.length * 1000,
    timeS: trip.summary.time,
    hasToll: !!trip.summary.has_toll,
    hasHighway: !!trip.summary.has_highway,
    hasFerry: !!trip.summary.has_ferry,
    via,
  };
}

function costingOptions(mode: TravelMode, options: RouteOptions, live: boolean) {
  if (mode === "auto") {
    return {
      auto: {
        use_tolls: options.avoidTolls ? 0 : 0.5,
        use_highways: options.avoidHighways ? 0 : 1,
        use_ferry: options.avoidFerries ? 0 : 0.5,
        // "current" = live traffic written by the traffic service into Valhalla
        speed_types: live
          ? ["freeflow", "constrained", "predicted", "current"]
          : ["freeflow", "constrained", "predicted"],
      },
    };
  }
  if (mode === "bicycle") return { bicycle: { use_ferry: options.avoidFerries ? 0 : 0.5 } };
  return { pedestrian: { use_ferry: options.avoidFerries ? 0 : 0.5 } };
}

async function request(
  waypoints: LngLat[],
  mode: TravelMode,
  options: RouteOptions,
  live: boolean,
  alternates: number,
  signal?: AbortSignal,
): Promise<ValhallaResponse> {
  const body = {
    locations: waypoints.map(([lon, lat], i) => ({
      lon,
      lat,
      type: i === 0 || i === waypoints.length - 1 ? "break" : "through",
    })),
    costing: mode,
    costing_options: costingOptions(mode, options, live),
    directions_options: { units: "kilometers", language: locale },
    // Only supported for routes without intermediate stops
    ...(waypoints.length === 2 && alternates > 0 ? { alternates } : {}),
    // type 0 = "leave now": enables live and time-dependent speeds
    ...(mode === "auto" ? { date_time: { type: 0 } } : {}),
  };
  const res = await fetch("/api/route/route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  let data: ValhallaResponse;
  try {
    data = (await res.json()) as ValhallaResponse;
  } catch {
    throw new RoutingError(`routing failed: HTTP ${res.status}`, false);
  }
  if (!res.ok || !data.trip) {
    // 442 = no path, 171 = no suitable edges near location
    const noRoute = data.error_code === 442 || data.error_code === 171 || data.error_code === 443;
    throw new RoutingError(data.error ?? `routing failed: HTTP ${res.status}`, noRoute);
  }
  return data;
}

export async function fetchRoutes(
  waypoints: LngLat[],
  mode: TravelMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<Route[]> {
  const [live, baseline] = await Promise.all([
    request(waypoints, mode, options, true, 2, signal),
    mode === "auto"
      ? request(waypoints, mode, options, false, 0, signal).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  const trips = [live.trip, ...(live.alternates ?? []).map((a) => a.trip)].filter(
    (t): t is ValhallaTrip => !!t,
  );
  const routes = trips.map((trip, i) => toRoute(trip, `r${i}`));
  const first = routes[0];
  if (first && baseline?.trip) {
    // Baseline route may differ; we only compare total times of the best routes.
    first.baselineTimeS = baseline.trip.summary.time;
  }
  return routes;
}
