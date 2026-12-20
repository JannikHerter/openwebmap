import type { TrafficEvent } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { bearingDeg, cumulative, type LngLat, lineLength, pointAlong } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { speechLocale, tSpeech } from "../lib/i18n.ts";
import type { TransitTime } from "../state.tsx";
import { fetchPlannedAlong } from "../traffic/api.ts";
import { routeEventMatcher } from "../traffic/useRouteIncidents.ts";
import {
  type ExcludedSpot,
  exclusionSpots,
  maxAlternativeTimeS,
  pickAlternatives,
  reweighed,
} from "./alternatives.ts";
import { DEFAULT_HIKE_DIFFICULTY, type WalkType } from "./hiking.ts";
import { isArrival } from "./maneuvers.ts";
import { adjustMotorwayTime } from "./motorway.ts";
import { post } from "./routeDetails.ts";

/** Modes Valhalla routes (street network). */
export type StreetMode = "auto" | "bicycle" | "pedestrian";
/** Travel modes of the directions panel; "transit" is routed by MOTIS (src/transit). */
export type TravelMode = StreetMode | "transit";

/** Vehicle for the "car" tab (motorised modes share live traffic). */
export type Vehicle = "car" | "motorcycle" | "scooter" | "truck";

/** Setting top_speed to 100 would raise the moped's default of 45 km/h. */
export function supportsEco(vehicle: Vehicle): boolean {
  return vehicle === "car" || vehicle === "motorcycle";
}

/** Bike profile; mapped to Valhalla's bicycle_type + cycling_speed. */
export type BikeType = "city" | "road" | "mountain" | "ebike";

export interface RouteOptions {
  avoidTolls: boolean;
  avoidHighways: boolean;
  avoidFerries: boolean;
  vehicle: Vehicle;
  /** null while a truck dimension needs correcting. Never route with a substitute. */
  truckHeightM: number | null;
  truckWeightT: number | null;
  bikeType: BikeType;
  wheelchair: boolean;
  walkType: WalkType;
  /** Hike only: the hardest SAC level allowed (`SAC_LEVELS`). */
  hikeDifficulty: number;
  /** On a trip planned ahead: route around closures scheduled for that time. */
  avoidPlanned: boolean;
  /** Public transport: shared bikes and scooters for the first/last stretch, or all the way. */
  sharing: boolean;
  /**
   * Public transport: local and regional transport only, no ICE, IC/EC, night trains or
   * long-distance coaches (tickets such as the Deutschlandticket).
   */
  regionalOnly: boolean;
  /**
   * Public transport: take your own bike along, only on trips that carry bikes (where a feed
   * doesn't say: by class of transport, docs/data-sources/transit.md#bikes).
   */
  bikeOnBoard: boolean;
  /**
   * Public transport: drive to a park-and-ride car park first (OSM park_ride), park and go on
   * by public transport; docs/data-sources/transit.md#park-and-ride.
   */
  parkRide: boolean;
  /** Car: range of an electric car on a full battery in km (0 = not electric). */
  evRangeKm: number;
  /** Car: drive at most 100 km/h, which saves fuel (or battery) on motorways. */
  eco: boolean;
  /** Personal speeds in km/h, kept on this device (never part of shared links). */
  speeds: Partial<Record<StreetMode, number>>;
}

export const SPEED_RANGE = {
  auto: { min: 60, max: 250 },
  bicycle: { min: 5, max: 60 },
  pedestrian: { min: 1, max: 25 },
};

export function speedApplies(mode: StreetMode, o: RouteOptions): boolean {
  if (mode === "auto") return o.vehicle === "car" && !o.eco;
  return mode !== "pedestrian" || !o.wheelchair;
}

export function routeSpeed(mode: StreetMode, o: RouteOptions): number | undefined {
  const speed = o.speeds?.[mode];
  const { min, max } = SPEED_RANGE[mode];
  return speedApplies(mode, o) && typeof speed === "number" && speed >= min && speed <= max
    ? speed
    : undefined;
}

/** The ranges shared by the web and Android trip links. */
export const TRUCK_HEIGHT = { min: 1.5, max: 5 };
export const TRUCK_WEIGHT = { min: 2, max: 60 };

export function truckDimension(value: number | null, { min, max }: { min: number; max: number }) {
  return typeof value === "number" && value >= min && value <= max ? value : null;
}

export function invalidTruck(mode: TravelMode, options: RouteOptions): boolean {
  return (
    mode === "auto" &&
    options.vehicle === "truck" &&
    (truckDimension(options.truckHeightM, TRUCK_HEIGHT) === null ||
      truckDimension(options.truckWeightT, TRUCK_WEIGHT) === null)
  );
}

export const DEFAULT_ROUTE_OPTIONS: RouteOptions = {
  avoidTolls: false,
  avoidHighways: false,
  avoidFerries: false,
  vehicle: "car",
  truckHeightM: 4,
  truckWeightT: 18,
  bikeType: "city",
  wheelchair: false,
  walkType: "walk",
  hikeDifficulty: DEFAULT_HIKE_DIFFICULTY,
  avoidPlanned: false,
  sharing: false,
  regionalOnly: false,
  bikeOnBoard: false,
  parkRide: false,
  evRangeKm: 0,
  eco: false,
  speeds: {},
};

/** Exit sign of a maneuver ("Exit 16 · A 3 · Oberhausen / Frankfurt"). */
export interface ManeuverSign {
  exitNumber?: string;
  branch: string[];
  toward: string[];
  /** Name of the junction/exit ("Kreuz Köln-Ost"). */
  name?: string;
}

export interface Maneuver {
  type: number;
  instruction: string;
  /** Arrival at a stop on the way (1 = the first stop); the trip goes on from there. */
  stop?: number;
  verbalPre?: string;
  verbalAlert?: string;
  verbalPost?: string;
  streetNames: string[];
  lengthM: number;
  timeS: number;
  beginShapeIndex: number;
  endShapeIndex: number;
  roundaboutExit?: number;
  sign?: ManeuverSign;
  /** On a motorway (Valhalla's `highway`). */
  highway?: boolean;
}

export interface Route {
  id: string;
  /** Valhalla costing the route was computed with (for follow-up requests). */
  costing: string;
  shape: LngLat[];
  maneuvers: Maneuver[];
  lengthM: number;
  timeS: number;
  /** Duration without live traffic, if it could be computed. */
  baselineTimeS?: number;
  /** A stretch could not be timed at the personal speed. Don't compare for traffic or rerouting. */
  speedIncomplete?: boolean;
  /** Shape of the best route *without* live traffic (to tell which closures we avoid). */
  baselineShape?: LngLat[];
  hasToll: boolean;
  /**
   * Part of the route is closed to cars at the chosen time (a pedestrian zone with delivery
   * hours): this is the route outside those hours.
   */
  timeRestricted?: boolean;
  /**
   * No way round a live closure (a road closed for roadworks, the only one to the
   * destination): this route passes it.
   */
  passesClosure?: boolean;
  hasHighway: boolean;
  hasFerry: boolean;
  /** The most important street names along the route, for "via ..." labels. */
  via: string[];
  /** Metres along each named road ("B31" → 21000), to tell similar routes apart. */
  roads?: Record<string, number>;
  /** Elevation profile (bike/walk), if the routing graph has elevation data. */
  elevation?: ElevationProfile;
  /** Departure (epoch ms) of a car trip planned ahead; unset = leaving now. */
  departAt?: number;
  /** Trip planned ahead with "route around planned closures": how many it avoids. */
  plannedAvoided?: number | "impossible";
  /** Part of the route's schedule couldn't be looked up: closures there may be missing. */
  plannedIncomplete?: boolean;
}

export interface ElevationProfile {
  /** Distance along the route of each sample, in metres. */
  distancesM: number[];
  heightsM: number[];
  ascentM: number;
  descentM: number;
}

/** Sample spacing for elevation profiles (Valhalla `elevation_interval`). */
const ELEVATION_INTERVAL_M = 30;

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
  highway?: boolean;
  end_shape_index: number;
  roundabout_exit_count?: number;
  sign?: {
    exit_number_elements?: SignElement[];
    exit_branch_elements?: SignElement[];
    exit_toward_elements?: SignElement[];
    exit_name_elements?: SignElement[];
  };
}

interface SignElement {
  text: string;
}

interface ValhallaTrip {
  speedIncomplete?: boolean;
  legs: Array<{
    shape: string;
    /** Omitted with directions_type: "none". */
    maneuvers?: ValhallaManeuver[];
    elevation?: number[];
    elevation_interval?: number;
    summary?: { length: number };
  }>;
  summary: {
    length: number;
    time: number;
    has_toll?: boolean;
    has_highway?: boolean;
    has_ferry?: boolean;
  };
}

interface ValhallaResponse {
  /** Set by us: the car route only exists outside the time restrictions in force now. */
  ignoredTime?: boolean;
  /** Set by us: the car route only exists through a live closure. */
  passesClosure?: boolean;
  trip?: ValhallaTrip;
  alternates?: Array<{ trip: ValhallaTrip }>;
  error?: string;
  error_code?: number;
}

export class RoutingError extends Error {
  readonly noRoute: boolean;
  /** Longer than the router allows for this mode (e.g. walking more than 100 km). */
  readonly tooFar: boolean;
  constructor(message: string, noRoute: boolean, tooFar = false) {
    super(message);
    this.noRoute = noRoute;
    this.tooFar = tooFar;
  }
}

function toSign(sign: ValhallaManeuver["sign"]): ManeuverSign | undefined {
  if (!sign) return undefined;
  // the same road can be listed twice ("B 75", "B 75"): once is enough
  const texts = (els?: SignElement[]) => [
    ...new Set((els ?? []).map((e) => e.text).filter(Boolean)),
  ];
  const out: ManeuverSign = {
    branch: texts(sign.exit_branch_elements).slice(0, 3),
    toward: texts(sign.exit_toward_elements).slice(0, 3),
  };
  const exitNumber = texts(sign.exit_number_elements)[0];
  if (exitNumber) out.exitNumber = exitNumber;
  const name = texts(sign.exit_name_elements)[0];
  if (name) out.name = name;
  return out.exitNumber || out.name || out.branch.length || out.toward.length ? out : undefined;
}

/** Median of 5 neighbouring samples (150 m at our interval): removes one- or two-sample spikes. */
export function smoothHeights(heights: number[]): number[] {
  return heights.map((_, i) => {
    const window = heights.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b);
    return window[Math.floor(window.length / 2)] ?? heights[i] ?? 0;
  });
}

/**
 * Climb and descent with a small hysteresis, so 1 m DEM noise on flat land doesn't add up to
 * "200 m climbing".
 */
export function climb(heights: number[], thresholdM = 3): { ascentM: number; descentM: number } {
  let ascentM = 0;
  let descentM = 0;
  let ref = heights[0];
  for (const h of heights) {
    if (ref === undefined) break;
    const d = h - ref;
    if (d >= thresholdM) {
      ascentM += d;
      ref = h;
    } else if (d <= -thresholdM) {
      descentM -= d;
      ref = h;
    }
  }
  return { ascentM: Math.round(ascentM), descentM: Math.round(descentM) };
}

function toElevation(trip: ValhallaTrip): ElevationProfile | undefined {
  const distancesM: number[] = [];
  const heightsM: number[] = [];
  let offset = 0;
  const total = trip.summary.length * 1000;
  for (const [index, leg] of trip.legs.entries()) {
    const interval = leg.elevation_interval ?? ELEVATION_INTERVAL_M;
    // -500 (or less) = no elevation data for that point
    if (!leg.elevation?.length || leg.elevation.some((h) => !(h > -400))) return undefined;
    // The last sample is at the stop, often less than a full interval away. Use the
    // trip total at the destination since individual leg lengths can round separately.
    const end =
      index === trip.legs.length - 1
        ? total
        : Math.min(total, offset + (leg.summary?.length ?? 0) * 1000);
    leg.elevation.forEach((h, i, samples) => {
      distancesM.push(i === samples.length - 1 ? end : Math.min(end, offset + i * interval));
      heightsM.push(h);
    });
    offset = end;
  }
  if (heightsM.length < 2 || total <= 0) return undefined;
  // DEM spikes (bridges over a valley read as the valley floor) and noise on flat land would
  // add up to "125 m climbing" between Amsterdam and Utrecht
  return { distancesM, heightsM, ...climb(smoothHeights(heightsM), 5) };
}

/** Consecutive legs share their meeting point. */
function appendLeg(shape: LngLat[], encoded: string) {
  const points = decodePolyline(encoded, 6);
  shape.push(...(shape.length ? points.slice(1) : points));
}

/** Comparisons and closure lookups use only the line and totals. */
function routeSummary(trip: ValhallaTrip) {
  const shape: LngLat[] = [];
  for (const leg of trip.legs) appendLeg(shape, leg.shape);
  return {
    shape,
    lengthM: trip.summary.length * 1000,
    timeS: trip.summary.time,
    speedIncomplete: trip.speedIncomplete,
  };
}

function toRoute(trip: ValhallaTrip, id: string, costing: string): Route {
  const shape: LngLat[] = [];
  const maneuvers: Maneuver[] = [];
  trip.legs.forEach((leg, legIndex) => {
    const lastLeg = legIndex === trip.legs.length - 1;
    const offset = shape.length > 0 ? shape.length - 1 : 0;
    appendLeg(shape, leg.shape);
    if (!leg.maneuvers) throw new RoutingError("route missing instructions", false);
    for (const m of leg.maneuvers) {
      const maneuver: Maneuver = {
        type: m.type,
        instruction: m.instruction,
        streetNames: m.street_names ?? [],
        lengthM: m.length * 1000,
        timeS: m.time,
        beginShapeIndex: m.begin_shape_index + offset,
        endShapeIndex: m.end_shape_index + offset,
      };
      if (m.highway) maneuver.highway = true;
      if (m.verbal_pre_transition_instruction)
        maneuver.verbalPre = m.verbal_pre_transition_instruction;
      if (m.verbal_transition_alert_instruction)
        maneuver.verbalAlert = m.verbal_transition_alert_instruction;
      if (m.verbal_post_transition_instruction)
        maneuver.verbalPost = m.verbal_post_transition_instruction;
      if (m.roundabout_exit_count) maneuver.roundaboutExit = m.roundabout_exit_count;
      const sign = toSign(m.sign);
      if (sign) maneuver.sign = sign;
      // the end of a leg before the last is a stop, not "you have arrived at your destination"
      // (navigation announces stops itself)
      if (!lastLeg && isArrival(m.type)) {
        maneuver.instruction = tSpeech("arriveAtStop", { n: legIndex + 1 });
        delete maneuver.verbalPre;
        delete maneuver.verbalAlert;
        delete maneuver.verbalPost;
        maneuver.stop = legIndex + 1;
      }
      maneuvers.push(maneuver);
    }
  });

  // "via" = names of the longest stretches
  const byName = new Map<string, number>();
  for (const m of maneuvers) {
    const name = m.streetNames[0];
    if (name) byName.set(name, (byName.get(name) ?? 0) + m.lengthM);
  }
  const roads: Record<string, number> = {};
  for (const [name, m] of byName) roads[labelName(name)] = (roads[labelName(name)] ?? 0) + m;
  const via = Object.entries(roads)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name]) => name);

  const elevation = toElevation(trip);
  return {
    ...(elevation ? { elevation } : {}),
    id,
    costing,
    shape,
    maneuvers,
    lengthM: trip.summary.length * 1000,
    timeS: trip.summary.time,
    ...(trip.speedIncomplete && { speedIncomplete: true }),
    hasToll: !!trip.summary.has_toll,
    hasHighway: !!trip.summary.has_highway,
    hasFerry: !!trip.summary.has_ferry,
    via,
    roads,
  };
}

const VEHICLE_COSTING: Record<Vehicle, string> = {
  car: "auto",
  motorcycle: "motorcycle",
  scooter: "motor_scooter",
  truck: "truck",
};

/** Valhalla costing for a travel mode + profile. */
export function costingFor(mode: StreetMode, options: RouteOptions): string {
  if (mode === "auto") return VEHICLE_COSTING[options.vehicle] ?? "auto";
  return mode;
}

/** Whether a costing is motorised (live traffic, speed limits, lanes). */
export function isMotorised(costing: string): boolean {
  return costing !== "bicycle" && costing !== "pedestrian";
}

// Valhalla bicycle types: Road 25 km/h, Hybrid ("city") 18, Cross 20, Mountain 16 by default
const BIKE: Record<BikeType, Record<string, unknown>> = {
  city: { bicycle_type: "Hybrid" },
  road: { bicycle_type: "Road", use_roads: 0.6 },
  mountain: { bicycle_type: "Mountain", avoid_bad_surfaces: 0 },
  // pedelecs assist up to 25 km/h; hills matter much less
  ebike: { bicycle_type: "Hybrid", cycling_speed: 22, use_hills: 0.8 },
};

/** Valhalla `costing_options` for a request (exported for isochrones and stop optimisation). */
export function costingOptions(mode: StreetMode, options: RouteOptions, live: boolean) {
  // Older history entries may lack newer options
  const o = { ...DEFAULT_ROUTE_OPTIONS, ...options };
  const ferry = o.avoidFerries ? 0 : 0.5;
  if (mode === "auto") {
    const costing = costingFor(mode, o);
    const vehicle: Record<string, unknown> = {
      use_tolls: o.avoidTolls ? 0 : 0.5,
      // Valhalla's neutral default; 1 made it leave and rejoin motorways at exits
      // (Berlin → Hamburg on the A24) to stay "on the motorway" by its cost model
      use_highways: o.avoidHighways ? 0 : 0.5,
      use_ferry: ferry,
      // "current" = live traffic written by the traffic service into Valhalla
      speed_types: live
        ? ["freeflow", "constrained", "predicted", "current"]
        : ["freeflow", "constrained", "predicted"],
    };
    // fuel-saving: Valhalla plans (and times) the trip at no more than 100 km/h
    if (o.eco && supportsEco(o.vehicle)) vehicle.top_speed = 100;
    if (o.vehicle === "truck") {
      if (invalidTruck(mode, o)) throw new RangeError("Invalid truck dimensions");
      vehicle.height = o.truckHeightM;
      vehicle.weight = o.truckWeightT;
    }
    return { [costing]: vehicle };
  }
  const speed = routeSpeed(mode, o);
  if (mode === "bicycle")
    return {
      bicycle: { use_ferry: ferry, ...BIKE[o.bikeType], ...(speed && { cycling_speed: speed }) },
    };
  if (o.wheelchair) return { pedestrian: { use_ferry: ferry, type: "wheelchair" } };
  return {
    pedestrian: {
      use_ferry: ferry,
      // Valhalla otherwise weighs the road and the parallel footway equally.
      walkway_factor: 0.75,
      sidewalk_factor: 0.85,
      use_tracks: 0.8,
      ...(speed && { walking_speed: speed }),
      ...(o.walkType === "hike" ? hiking(o) : {}),
    },
  };
}

/**
 * A hike: mountain paths up to the chosen SAC level (Valhalla's default is T1), forest and
 * field tracks rather than roads, and climbs taken as they come. `use_hills` only changes
 * which way is chosen, not the walking time (Valhalla slows down on steep slopes either way).
 */
function hiking(o: RouteOptions): Record<string, unknown> {
  return {
    max_hiking_difficulty: clamp(Math.round(o.hikeDifficulty), 1, 6),
    use_hills: 0.8,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

const MAX_TRACK_POINTS = 1500;
/** Valhalla's default limit is 50; a planned trip rarely meets more than a few closures. */
const MAX_EXCLUDED = 20;
/**
 * A truck's stop that only low or closed roads lead to (Berlin Hbf: its car park, 2 m high,
 * and a closed forecourt): the stop on a road nearby a truck may use, and not in a tunnel
 * (a ramp under the station). Valhalla allows up to 200 m (service_limits.max_radius).
 */
const TRUCK_NEARBY = { radius: 150, search_filter: { exclude_tunnel: true } };

/**
 * Valhalla reads `date_time` as local time at the start of the route. All countries we
 * cover share one time zone, whatever zone the browser is in.
 */
export function valhallaDateTime(ms: number): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(ms)
    .replace(" ", "T");
}

/** type 0 = leave now (live and time-dependent speeds), 1 = depart at, 2 = arrive by. */
function dateTime(when: TransitTime | undefined) {
  if (when?.time === undefined) return { type: 0 };
  return { type: when.arriveBy ? 2 : 1, value: valhallaDateTime(when.time) };
}

async function request(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  live: boolean,
  detail: "summary" | "single" | "alternates",
  signal?: AbortSignal,
  when?: TransitTime,
  exclude: ExcludedSpot[] = [],
  timed = true,
  /** On "no path now" (time restrictions), ask again without the time. */
  untimedRetry = true,
  /**
   * `weights`: costing options over the chosen ones (`reweighed`). `elevation`: the heights
   * along a bike or walking route (always with alternates: those are routes to show).
   * `nearby`: a truck's stops on a road nearby (`TRUCK_NEARBY`). `throughClosures`: live
   * closures don't stop the route (it still keeps the jams).
   */
  extra: {
    weights?: Record<string, unknown>;
    elevation?: boolean;
    nearby?: boolean;
    throughClosures?: boolean;
    walkCandidate?: boolean;
  } = {},
): Promise<ValhallaResponse> {
  const costing = costingFor(mode, options);
  const costingOpts: Record<string, unknown> = costingOptions(mode, options, live);
  if (extra.weights || extra.throughClosures)
    costingOpts[costing] = {
      ...(costingOpts[costing] as object),
      ...extra.weights,
      ...(extra.throughClosures && { ignore_closures: true }),
    };
  const body = {
    locations: waypoints.map(([lon, lat]) => ({
      lon,
      lat,
      // stops are stops: a leg ends there (with its own arrival step), and turning round is
      // allowed (a stop in a dead end). "through" would route past it, and Valhalla's
      // "break_through" makes the leg but forbids the U-turn
      type: "break",
      ...(extra.nearby ? TRUCK_NEARBY : {}),
    })),
    costing,
    costing_options: costingOpts,
    directions_options: { units: "kilometers", language: speechLocale },
    // Keep the exact path and time, skip generating and sending the turns.
    ...(detail === "summary" ? { directions_type: "none" } : {}),
    ...(exclude.length ? { exclude_locations: exclude } : {}),
    // Only supported for routes without intermediate stops
    ...(waypoints.length === 2 && detail === "alternates" ? { alternates: 2 } : {}),
    ...(mode === "auto" && timed ? { date_time: dateTime(when) } : {}),
    // hills matter for bikes and on foot: elevation profile in the route details
    ...(mode !== "auto" && (detail === "alternates" || extra.elevation)
      ? { elevation_interval: ELEVATION_INTERVAL_M }
      : {}),
  };
  const res = await fetch("/api/route/route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: withTimeout(signal),
  });
  let data: ValhallaResponse;
  try {
    data = (await res.json()) as ValhallaResponse;
  } catch {
    throw new RoutingError(`routing failed: HTTP ${res.status}`, false);
  }
  // a truck's stop that only low or closed roads lead to: from and to a road nearby. Before
  // the try without the time below (which tries nearby again itself)
  if (data.error_code === 442 && costing === "truck" && !extra.nearby) {
    const nearby = await request(
      waypoints,
      mode,
      options,
      live,
      detail,
      signal,
      when,
      exclude,
      timed,
      false,
      { ...extra, nearby: true },
    ).catch(() => undefined);
    if (nearby?.trip) return nearby;
  }
  // the only way there is closed (roadworks on the one road into a village): the way through
  // the closure, still timed with today's jams, and said so. Before the try without the time,
  // which would ignore the closure too, but say "at this hour"
  if (
    data.error_code === 442 &&
    mode === "auto" &&
    timed &&
    live &&
    untimedRetry &&
    !extra.throughClosures
  ) {
    const through = await request(
      waypoints,
      mode,
      options,
      live,
      detail,
      signal,
      when,
      exclude,
      true,
      false,
      { ...extra, throughClosures: true },
    ).catch(() => undefined);
    if (through?.trip) return { ...through, passesClosure: true };
  }
  // a start or destination in a pedestrian zone only open to cars at certain hours: no path
  // now. The route outside those hours, with a note, beats "no route found".
  if (data.error_code === 442 && mode === "auto" && timed && untimedRetry) {
    const untimed = await request(
      waypoints,
      mode,
      options,
      live,
      detail,
      signal,
      when,
      exclude,
      false,
      true,
      extra,
    ).catch(() => undefined);
    if (untimed?.trip) return { ...untimed, ignoredTime: true };
  }
  if (!res.ok || !data.trip) {
    // 442 = no path, 171 = no suitable edges near location
    const noRoute = data.error_code === 442 || data.error_code === 171 || data.error_code === 443;
    // 154 = path distance exceeds the limit for this costing (scripts/data/valhalla-limits.sh)
    throw new RoutingError(
      data.error ?? `routing failed: HTTP ${res.status}`,
      noRoute,
      data.error_code === 154,
    );
  }
  if (mode === "pedestrian" && detail !== "summary" && (!exclude.length || extra.walkCandidate)) {
    const deadline = withTimeout(signal, 5000);
    const [spots, ...others] = await Promise.all(
      [data.trip, ...(data.alternates ?? []).map((a) => a.trip)].map((t) => roadSpots(t, deadline)),
    );
    signal?.throwIfAborted();
    data.alternates = data.alternates?.filter((_, i) => others[i]?.length === 0);
    if (extra.walkCandidate && spots?.length !== 0) return { alternates: data.alternates };
    if (spots?.length) {
      const limit = maxAlternativeTimeS(data.trip.summary.time);
      const suitable = (t: ValhallaTrip) =>
        t.summary.time <= limit && !(options.wheelchair && tripHasSteps(t));
      // One attempt. Keep the original if this cuts off a stop or makes a long detour.
      const next = await request(
        waypoints,
        mode,
        options,
        live,
        detail,
        withTimeout(signal, 5000),
        when,
        spots,
        timed,
        untimedRetry,
        { ...extra, walkCandidate: true },
      ).catch(() => undefined);
      signal?.throwIfAborted();
      if (next?.trip && suitable(next.trip)) return next;
      for (const choices of [next?.alternates, data.alternates]) {
        const found = choices?.find((a) => suitable(a.trip));
        if (found) return { trip: found.trip, alternates: choices?.filter((a) => a !== found) };
      }
    }
  }
  const speed = mode === "auto" && routeSpeed(mode, options);
  if (speed) {
    await Promise.all(
      [data.trip, ...(data.alternates ?? []).map((a) => a.trip)].map((trip) =>
        adjustMotorwayTime(trip, speed, live, signal),
      ),
    );
  }
  return data;
}

const B_ROAD = /^B ?\d+[a-z]?$/;

/** Check walks mentioning a Bundesstraße against the exact route. A name alone can't
 * distinguish a stretch without a mapped sidewalk from a town street with one. */
async function roadSpots(
  trip: ValhallaTrip,
  signal?: AbortSignal,
): Promise<ExcludedSpot[] | undefined> {
  const spots: ExcludedSpot[] = [];
  for (const leg of trip.legs) {
    if (!leg.maneuvers?.some((m) => m.street_names?.some((n) => B_ROAD.test(n)))) continue;
    type Edge = {
      names?: string[];
      use: string;
      sidewalk: string;
      length: number;
      begin_shape_index: number;
      end_shape_index: number;
    };
    const trace = await post<{ edges: Edge[] }>(
      "trace_attributes",
      {
        encoded_polyline: leg.shape,
        costing: "pedestrian",
        shape_match: "edge_walk",
        filters: {
          action: "include",
          attributes: [
            "edge.names",
            "edge.use",
            "edge.sidewalk",
            "edge.length",
            "edge.begin_shape_index",
            "edge.end_shape_index",
          ],
        },
      },
      signal,
    ).catch(() => undefined);
    if (!trace?.edges?.length) return undefined;
    const shape = decodePolyline(leg.shape, 6);
    for (const e of trace.edges) {
      // Leave short links at crossings alone. Exclude inside each edge, away from junctions.
      if (
        e.use !== "road" ||
        e.sidewalk !== "none" ||
        e.length < 0.04 ||
        !e.names?.some((n) => B_ROAD.test(n))
      )
        continue;
      const line = shape.slice(e.begin_shape_index, e.end_shape_index + 1);
      if (line.length < 2) continue;
      const cum = cumulative(line);
      const [lon, lat] = pointAlong(line, cum, (cum.at(-1) ?? 0) / 2).point;
      spots.push({ lon, lat });
      if (spots.length === MAX_EXCLUDED) return spots;
    }
  }
  return spots;
}

/** Roads along an imported track (map matching). Long tracks are thinned for the request. */
export async function fetchTrackRoute(
  track: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<Route> {
  const step = Math.max(1, Math.ceil(track.length / MAX_TRACK_POINTS));
  const shape = track.filter((_, i) => i % step === 0 || i === track.length - 1);
  const res = await fetch("/api/route/trace_route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shape: shape.map(([lon, lat]) => ({ lon, lat })),
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, false),
      shape_match: "map_snap",
      directions_options: { units: "kilometers", language: speechLocale },
      // on foot and by bike with heights: a Stage's time is DIN 33466 (outing.ts tourDuration)
      ...(mode !== "auto" ? { elevation_interval: ELEVATION_INTERVAL_M } : {}),
    }),
    signal: withTimeout(signal),
  });
  const data = (await res.json().catch(() => ({}))) as ValhallaResponse;
  if (!res.ok || !data.trip) {
    throw new RoutingError(data.error ?? `track: HTTP ${res.status}`, res.status === 400);
  }
  const speed = mode === "auto" && routeSpeed(mode, options);
  if (speed) await adjustMotorwayTime(data.trip, speed, false, signal);
  return toRoute(data.trip, "track", costingFor(mode, options));
}

/**
 * Spots along a scheduled closure for Valhalla's `exclude_locations`, in its driving
 * direction: a quarter, half and three quarters in, since one spot only excludes the road it
 * snaps to and a closure can run over several.
 */
export function closureSpots(event: Pick<TrafficEvent, "geometry">): ExcludedSpot[] {
  if (event.geometry.type === "Point") {
    const [lon, lat] = event.geometry.coordinates;
    return [{ lon, lat }];
  }
  const line = event.geometry.coordinates;
  if (line.length < 2) return [];
  const picks = new Set(
    [0.25, 0.5, 0.75].map((f) => Math.min(line.length - 2, Math.floor((line.length - 1) * f))),
  );
  return [...picks].flatMap((i) => {
    const a = line[i];
    const b = line[i + 1];
    if (!a || !b) return [];
    return [{ lon: a[0], lat: a[1], heading: Math.round(bearingDeg(a, b)), heading_tolerance: 45 }];
  });
}

/** Valhalla maneuver types a wheelchair can't take (elevators, type 39, are fine). */
const STEPS = new Set([40, 41]); // steps, escalator

/**
 * Valhalla's wheelchair profile still takes escalators (and sometimes steps): route again
 * around them, a few times. If there's no way round, the route keeps them and says so.
 */
async function withoutSteps(
  first: ValhallaResponse,
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  exclude: ExcludedSpot[],
  signal?: AbortSignal,
  when?: TransitTime,
): Promise<ValhallaResponse> {
  let best = first;
  const avoided = [...exclude];
  for (let round = 0; round < 3; round++) {
    const spots: ExcludedSpot[] = [];
    for (const leg of best.trip?.legs ?? []) {
      const shape = decodePolyline(leg.shape, 6);
      for (const m of leg.maneuvers ?? []) {
        const at = STEPS.has(m.type) ? shape[m.begin_shape_index] : undefined;
        if (at) spots.push({ lon: at[0], lat: at[1] });
      }
    }
    if (!spots.length || avoided.length + spots.length > MAX_EXCLUDED) return best;
    avoided.push(...spots);
    // the route shown instead: with its heights
    const next = await request(
      waypoints,
      mode,
      options,
      true,
      "single",
      signal,
      when,
      avoided,
      true,
      true,
      {
        elevation: true,
      },
    ).catch(() => undefined);
    if (!next?.trip) return best;
    best = next;
  }
  return best;
}

function tripHasSteps(trip: ValhallaTrip): boolean {
  return trip.legs.some((leg) => leg.maneuvers?.some((m) => STEPS.has(m.type)));
}

/** Whether a route still has steps or escalators (no step-free way was found). */
export function hasSteps(route: Pick<Route, "maneuvers">): boolean {
  return route.maneuvers.some((m) => STEPS.has(m.type));
}

/**
 * Closures scheduled at the trip's time that the normal route would run into. The new route
 * can meet others, so this looks a few times.
 */
async function closuresToAvoid(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  time: number,
  when: TransitTime | undefined,
  signal?: AbortSignal,
): Promise<{ spots: ExcludedSpot[]; closures: number; incomplete?: boolean }> {
  const spots = new Map<string, ExcludedSpot>();
  let incomplete = false;
  const closures = new Set<string>();
  for (let round = 0; round < 3 && spots.size < MAX_EXCLUDED; round++) {
    const data = await request(waypoints, mode, options, false, "summary", signal, when, [
      ...spots.values(),
    ]).catch(() => undefined);
    if (!data?.trip) break;
    const { shape } = routeSummary(data.trip);
    // what is scheduled when the car is on the road: for "arrive by", the departure
    const at = when?.arriveBy ? time - data.trip.summary.time * 1000 : time;
    const events = await fetchPlannedAlong(shape, at, signal).catch((err: unknown) => {
      if ((err as Error).name === "AbortError") throw err;
      incomplete = true;
      return undefined;
    });
    let added = 0;
    const matches = routeEventMatcher(shape);
    for (const f of events?.features ?? []) {
      // only what the router would enforce then, not display-only reports
      if (!f.properties.routable || closures.has(String(f.properties.id))) continue;
      if (!matches(f)) continue;
      const found = closureSpots({ geometry: f.geometry });
      for (const [i, spot] of found.entries()) spots.set(`${f.properties.id}#${i}`, spot);
      if (found.length) {
        closures.add(String(f.properties.id));
        added += 1;
      }
    }
    if (!added) break;
  }
  return {
    spots: [...spots.values()].slice(0, MAX_EXCLUDED),
    closures: closures.size,
    ...(incomplete ? { incomplete } : {}),
  };
}

/**
 * One route with live traffic and nothing else (no alternatives, no extras): navigation asks
 * for it now and then, to see whether today's traffic makes another way faster.
 */
export async function fetchLiveRoute(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
  /** A drive planned for a time (an Outing's): no live traffic, the usual one then. */
  when?: TransitTime,
  /** With the heights along a bike or walking route (a designed Tour's DIN 33466 time). */
  elevation = false,
): Promise<Route> {
  const planned = when?.time !== undefined;
  const data = await request(
    waypoints,
    mode,
    options,
    !planned,
    "single",
    signal,
    when,
    [],
    true,
    true,
    {
      elevation,
    },
  );
  if (!data.trip) throw new RoutingError("no route", true);
  const route = toRoute(data.trip, `live-${Date.now()}`, costingFor(mode, options));
  // only found by ignoring the time of day or a closure: navigation never switches to such a
  // route unasked
  if (data.ignoredTime) route.timeRestricted = true;
  if (data.passesClosure) route.passesClosure = true;
  return route;
}

export async function fetchRoutes(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
  when?: TransitTime,
  /**
   * Given: the routes come back as soon as the router has them, and again with the time
   * without traffic and road labels once those are there. Otherwise all at once.
   */
  onEnriched?: (routes: Route[]) => void,
  /**
   * Routes without stops: when the router gives only one route, look for more ourselves
   * (directions/alternatives.ts). They come with the extras, after the routes.
   */
  findMore = false,
): Promise<Route[]> {
  // today's jams and closures say nothing about a later trip
  const plannedTime = mode === "auto" ? when?.time : undefined;
  const planned = plannedTime !== undefined;
  const avoid =
    plannedTime !== undefined && options.avoidPlanned
      ? await closuresToAvoid(waypoints, mode, options, plannedTime, when, signal)
      : { spots: [], closures: 0 };
  const exclude = avoid.spots;
  // closures that can't be avoided (the only way in): the normal route, and say so
  let avoidFailed = false;
  const main = exclude.length
    ? request(waypoints, mode, options, !planned, "single", signal, when, exclude).catch((err) => {
        if (!(err instanceof RoutingError) || !err.noRoute) throw err;
        avoidFailed = true;
        return request(waypoints, mode, options, !planned, "alternates", signal, when);
      })
    : request(waypoints, mode, options, !planned, "alternates", signal, when);
  // the comparison without live traffic is extra: it must not hold up the route itself
  const baselineRequest =
    mode === "auto" && !planned
      ? request(waypoints, mode, options, false, "summary", signal).catch(() => undefined)
      : Promise.resolve(undefined);
  let live = await main;
  signal?.throwIfAborted();
  if (mode === "pedestrian" && options.wheelchair)
    live = await withoutSteps(live, waypoints, mode, options, exclude, signal, when);
  const trips = [live.trip, ...(live.alternates ?? []).map((a) => a.trip)].filter(
    (t): t is ValhallaTrip => !!t,
  );
  const costing = costingFor(mode, options);
  // wheelchair: an alternative over steps or an escalator is no alternative
  const usable =
    mode === "pedestrian" && options.wheelchair
      ? trips.filter((trip, i) => i === 0 || !tripHasSteps(trip))
      : trips;
  const routes = usable.map((trip, i) => toRoute(trip, `r${i}`, costing));
  const marked = (route: Route): Route => {
    if (live.ignoredTime) route.timeRestricted = true;
    if (live.passesClosure) route.passesClosure = true;
    if (plannedTime !== undefined) {
      route.departAt = when?.arriveBy ? plannedTime - route.timeS * 1000 : plannedTime;
      if (options.avoidPlanned) route.plannedAvoided = avoidFailed ? "impossible" : avoid.closures;
      if (avoid.incomplete) route.plannedIncomplete = true;
    }
    return route;
  };
  routes.forEach(marked);

  /** Better "via" labels from the actual roads (best effort). */
  const withVia = async (route: Route, trip: ValhallaTrip | undefined): Promise<Route> => {
    const leg = trip?.legs.length === 1 ? trip.legs[0] : undefined;
    // trace_attributes is limited to 200 km (service_limits.trace): maneuver labels
    if (!leg || route.lengthM > 195_000) return route;
    const along = await roadsAlong(leg.shape, costing, signal).catch(() => undefined);
    return along?.via.length ? { ...route, via: along.via, roads: along.roads } : route;
  };
  /** The time without traffic and the labels. */
  const enrich = async (): Promise<Route[]> => {
    const [baseline, labelled] = await Promise.all([
      baselineRequest,
      Promise.all(routes.map((route, i) => withVia(route, usable[i]))),
    ]);
    if (signal?.aborted) return routes;
    // an answer that can't be read is no baseline (it must not hold up the rest)
    let baselineRoute: ReturnType<typeof routeSummary> | undefined;
    try {
      baselineRoute = baseline?.trip ? routeSummary(baseline.trip) : undefined;
    } catch {
      baselineRoute = undefined;
    }
    const base = baselineRoute && readable(baselineRoute) ? baselineRoute : undefined;
    return labelled.map((route, i) => {
      // the baseline may take another road; only the best routes' total times are compared
      if (i > 0 || !base) return route;
      return {
        ...route,
        baselineShape: base.shape,
        ...(!route.speedIncomplete && !base.speedIncomplete && { baselineTimeS: base.timeS }),
      };
    });
  };
  // not for a route that only exists outside the time restrictions, nor when planned closures
  // are avoided (only those along the best route were looked up), nor when the router gave
  // a choice itself (over 500 km: more long searches for little)
  const more =
    findMore &&
    waypoints.length === 2 &&
    !(plannedTime !== undefined && options.avoidPlanned) &&
    !live.ignoredTime &&
    !live.passesClosure &&
    routes.length === 1
      ? moreAlternatives(routes, waypoints, mode, options, !planned, when, signal)
          .then((found) =>
            Promise.all(
              found.map(({ trip, ...route }, i) =>
                withVia(marked({ ...route, id: `r${routes.length + i}` }), trip),
              ),
            ),
          )
          .catch(() => [])
      : Promise.resolve([]);
  const enriched = enrich().catch(() => routes);
  if (!onEnriched) {
    const [labelled, extra] = await Promise.all([enriched, more]);
    return distinctVia([...labelled, ...extra]);
  }
  // An accepted alternative is usable even if the primary route's labels or its
  // comparison without traffic are still pending. Keep the same ids and order whichever
  // finishes first so selecting an alternative while waiting keeps that choice.
  let current = routes;
  let additional: Route[] = [];
  const publish = () => {
    if (!signal?.aborted) onEnriched(distinctVia([...current, ...additional]));
  };
  void enriched.then((ready) => {
    current = ready;
    publish();
  });
  void more.then((found) => {
    if (!found.length) return;
    additional = found;
    publish();
  });
  return distinctVia(routes);
}

/** A route with a line, a length and a time to compare (a summary without them is none). */
function readable(route: Pick<Route, "shape" | "lengthM" | "timeS">): boolean {
  return (
    route.shape.length >= 2 &&
    Number.isFinite(route.lengthM) &&
    route.lengthM > 0 &&
    Number.isFinite(route.timeS) &&
    route.timeS > 0
  );
}

/**
 * Alternatives Valhalla didn't give: the best route asked again with one of its spots
 * excluded, and bike and walking trips also weighed another way (`reweighed`), a few
 * requests in parallel; the answers that are a real choice (`pickAlternatives`). Returns the
 * trips to add.
 */
async function moreAlternatives(
  listed: Route[],
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  live: boolean,
  when: TransitTime | undefined,
  signal?: AbortSignal,
): Promise<Array<Route & { trip: ValhallaTrip }>> {
  const best = listed[0];
  if (!best) return [];
  const wheelchair = mode === "pedestrian" && options.wheelchair;
  // wheelchair: steps the best route couldn't go round (withoutSteps tried); a probe that
  // doesn't avoid them won't either
  if (wheelchair && hasSteps(best)) return [];
  // (no second try without the time: such an answer is no alternative now)
  const ask = (exclude: ExcludedSpot[], weights?: Record<string, unknown>) =>
    request(waypoints, mode, options, live, "single", signal, when, exclude, true, false, {
      elevation: true,
      walkCandidate: true,
      ...(weights ? { weights } : {}),
    }).catch(() => undefined);
  const answers = await Promise.all([
    ...exclusionSpots(best, undefined, mode).map((spot) => ask([spot])),
    ...reweighed(mode).map((weights) => ask([], weights)),
  ]);
  // Some probes may have finished just before the user changed the trip. Decoding
  // and comparing those long shapes would block the request they actually want.
  if (signal?.aborted) return [];
  const costing = costingFor(mode, options);
  const candidates = answers.flatMap((data) => {
    // only possible outside the time restrictions in force: no alternative now
    if (!data?.trip || data.ignoredTime) return [];
    // an answer that can't be read leaves the others
    try {
      // wheelchair: an alternative over steps or an escalator is no alternative
      if (wheelchair && tripHasSteps(data.trip)) return [];
      const route = toRoute(data.trip, "candidate", costing);
      return readable(route) ? [{ ...route, trip: data.trip }] : [];
    } catch {
      return [];
    }
  });
  return pickAlternatives(listed, candidates, mode);
}

const REF = /^(A|B|E|N|L|K|S|St|R|M) ?\d+[a-z]?$/;

/** A road's name as the labels write it: "B 31" → "B31". */
function labelName(name: string): string {
  return REF.test(name) ? name.replace(" ", "") : name;
}

const sameLabel = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/**
 * Labels that tell the routes apart: an alternative labelled like an earlier route ("via
 * B31, B33" twice) leads with the road it has most of to itself ("via B27, B31"), when that
 * is at least 1 km and 5 % of it. Earlier routes keep their labels. Pure, unit-tested.
 */
export function distinctVia<R extends Pick<Route, "via" | "roads" | "lengthM">>(routes: R[]): R[] {
  const out: R[] = [];
  for (const route of routes) {
    if (!route.roads || !out.some((o) => sameLabel(o.via, route.via))) {
      out.push(route);
      continue;
    }
    let own: string | undefined;
    let most = Math.max(1000, 0.05 * route.lengthM);
    for (const [name, m] of Object.entries(route.roads)) {
      // European route numbers double the national ones (see pickVia)
      if (/^E ?\d/.test(name)) continue;
      const elsewhere = Math.max(0, ...out.map((o) => o.roads?.[name] ?? 0));
      if (m - elsewhere >= most) {
        own = name;
        most = m - elsewhere;
      }
    }
    const via = own ? [own, ...route.via.filter((n) => n !== own)].slice(0, 2) : route.via;
    out.push(out.some((o) => sameLabel(o.via, via)) ? route : { ...route, via });
  }
  return out;
}

/** Picks the most important roads for a "via …" label from per-road lengths. */
export function pickVia(lengthByName: Map<string, number>, total: number): string[] {
  const entries = [...lengthByName.entries()].sort((a, b) => b[1] - a[1]);
  // European route numbers (E 35) duplicate the national ref (A 3) — use them only if alone
  const national = entries.filter(([name]) => !/^E ?\d/.test(name));
  const pool = national.length ? national : entries;
  return pool
    .filter(([, len], i) => i === 0 || len >= total * 0.1)
    .slice(0, 2)
    .map(([name]) => labelName(name));
}

/**
 * Lengths of the named roads along a route shape (edge-walk over the exact Valhalla shape).
 * Maneuver street names are not enough: Valhalla folds long "stay on" stretches into one
 * maneuver named after the street where it begins (e.g. "K 4" for 26 km of A 57).
 */
async function roadsAlong(encodedShape: string, costing: string, signal?: AbortSignal) {
  const res = await fetch("/api/route/trace_attributes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      encoded_polyline: encodedShape,
      shape_match: "walk_or_snap",
      costing,
      filters: { attributes: ["edge.names", "edge.length"], action: "include" },
    }),
    signal: withTimeout(signal),
  });
  if (!res.ok) return undefined;
  const data = (await res.json()) as { edges?: Array<{ names?: string[]; length?: number }> };
  const byName = new Map<string, number>();
  let total = 0;
  for (const e of data.edges ?? []) {
    const len = e.length ?? 0;
    total += len;
    // prefer the road number (A 57) over a street name when an edge has both
    const names = e.names ?? [];
    const name = names.find((n) => REF.test(n)) ?? names[0];
    if (name) byName.set(name, (byName.get(name) ?? 0) + len);
  }
  // edge lengths are kilometres
  const roads: Record<string, number> = {};
  for (const [name, km] of byName)
    roads[labelName(name)] = (roads[labelName(name)] ?? 0) + km * 1000;
  return { via: pickVia(byName, total), roads };
}

/**
 * Valhalla's `max_distance` per costing (scripts/data/valhalla-limits.sh): the sum of the
 * straight-line distances between the waypoints.
 */
const COSTING_LIMIT_M: Record<string, number | undefined> = {
  auto: 1_500_000,
  truck: 1_500_000,
  motorcycle: 1_500_000,
  motor_scooter: 300_000,
  bicycle: 300_000,
  pedestrian: 300_000,
};

/** The router's distance limit for a mode in metres ("at most 300 km as the crow flies"). */
export function routeLimitM(mode: StreetMode, options: RouteOptions): number {
  // every costing is listed; an unknown one gets the car's limit
  return COSTING_LIMIT_M[costingFor(mode, options)] ?? 1_500_000;
}

/** Travel time for one of the other mode tabs. The selected tab uses its full route. */
export async function fetchModeDuration(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
  when?: TransitTime,
): Promise<number | null> {
  // Beyond the router's limit for this mode it answers 400 anyway.
  if (lineLength(waypoints) > routeLimitM(mode, options)) return null;
  const result = await request(
    waypoints,
    mode,
    options,
    when?.time === undefined,
    "summary",
    signal,
    when,
  );
  return result.trip?.summary.time ?? null;
}

/**
 * Best order of the intermediate stops (start and destination stay fixed), via Valhalla's
 * optimized_route. Returns the waypoint indices in the new order.
 */
export async function optimizeStopOrder(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<number[]> {
  const res = await fetch("/api/route/optimized_route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      locations: waypoints.map(([lon, lat]) => ({ lon, lat })),
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, true),
    }),
    signal: withTimeout(signal),
  });
  const data = (await res.json().catch(() => ({}))) as {
    trip?: { locations?: Array<{ original_index?: number }> };
  };
  const order = (data.trip?.locations ?? []).map((l) => l.original_index);
  if (
    !res.ok ||
    order.length !== waypoints.length ||
    order.some((i) => i === undefined) ||
    new Set(order).size !== waypoints.length
  ) {
    throw new RoutingError(`optimisation failed: HTTP ${res.status}`, false);
  }
  return order as number[];
}
