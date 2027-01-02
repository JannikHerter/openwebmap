import type { TrafficEvent } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { loadPlan } from "../engine/core.ts";
import {
  bearingDeg,
  cumulative,
  distanceM,
  type LngLat,
  lineLength,
  pointAlong,
} from "../lib/geo.ts";
import {
  checkShare,
  REQUEST_TIMEOUT_MS,
  savesData,
  slowConnection,
  withTimeout,
} from "../lib/http.ts";
import { speechLocale, tSpeech } from "../lib/i18n.ts";
import { foreign, listInBothScripts, namesInBothScripts, spokenNames } from "../lib/latin.ts";
import { type CountryAt, hasOurRoads, inClosedArea, loadCountryAt } from "../lib/region.ts";
import { drivesOnLeft, signsInMph } from "../lib/roadRules.ts";
import { servedRegion } from "../lib/servedRegion.ts";
import { loadZones } from "../lib/zone.ts";
import type { TransitTime } from "../state.tsx";
import { fetchEventsAlong } from "../traffic/api.ts";
import { closedRoadsOn, type PlannedLeg, plannedClosedRoadsOn } from "../traffic/routeEvents.ts";
import type { VehicleKind } from "../transit/motis.ts";
import {
  type ExcludedSpot,
  exclusionSpots,
  maxAlternativeTimeS,
  pickAlternatives,
  reweighed,
} from "./alternatives.ts";
import type { CarFuel } from "./fuel.ts";
import { DEFAULT_HIKE_DIFFICULTY, type WalkType } from "./hiking.ts";
import { withoutKinks } from "./kinks.ts";
import { adjustMotorwayTime } from "./motorway.ts";
import { SharedSearch } from "./sharedSearch.ts";
import { CUT_OFF_M, MISSED_STOP_M, NO_ROAD_M, post } from "./trace.ts";
import { isFixed, staysS, type TripTime, tripTimes, waits } from "./visits.ts";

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
  excludedModes: VehicleKind[];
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
  /**
   * Public transport: say how sure the arrival is (docs/data-sources/transit.md, "Chances"). Never
   * part of shared links.
   */
  chances: boolean;
  /** Car: range of an electric car on a full battery in km (0 = not electric). */
  evRangeKm: number;
  /** Percent in its battery at the start: today's, so not remembered (`storeRouteOptions`). */
  evStartPct: number;
  /** Percent that must be left at every charger and at the destination. */
  evReservePct: number;
  /** Of the chosen own vehicle (`vehicles.ts`), never part of shared links: 0 = not known. */
  evBatteryKwh: number;
  /** Its fastest charging. */
  evMaxKw: number;
  evPlugs: EvPlug[];
  /** The id of the own vehicle these options came from ("": any). */
  ownVehicle: string;
  /** For local estimates only. An electric range takes precedence. */
  carFuel: CarFuel;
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

export type EvPlug = "type2" | "ccs" | "chademo";

/** Steps of five: nobody knows their battery better. The links take the same ones. */
const fives = (from: number, to: number) =>
  Array.from({ length: (to - from) / 5 + 1 }, (_, i) => from + i * 5);
export const EV_START_PCT = fives(10, 100);
export const EV_RESERVE_PCT = fives(5, 50);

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
  excludedModes: [],
  bikeOnBoard: false,
  parkRide: false,
  chances: false,
  evRangeKm: 0,
  evStartPct: 100,
  evReservePct: 20,
  evBatteryKwh: 0,
  evMaxKw: 0,
  // the plug every electric car sold in Europe takes
  evPlugs: ["ccs"],
  ownVehicle: "",
  carFuel: "petrol",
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
  /** Where people drive on the left: roundabouts go clockwise. */
  driveOnLeft?: boolean;
  sign?: ManeuverSign;
  /** On a motorway (Valhalla's `highway`). */
  highway?: boolean;
}

type MphStretches = Array<[from: number, to: number]>;

/** Whether the signs say miles per hour on the shape's segment that starts at `index`. */
export function mphAt(stretches: MphStretches | undefined, index: number): boolean {
  return !!stretches?.some(([from, to]) => index >= from && index < to);
}

export interface Route {
  id: string;
  /** Valhalla costing the route was computed with (for follow-up requests). */
  costing: string;
  shape: LngLat[];
  maneuvers: Maneuver[];
  lengthM: number;
  timeS: number;
  /** One slot per leg, even when a summary is missing. */
  legTimesS?: Array<number | undefined>;
  /** Duration without live traffic, if it could be computed. */
  baselineTimeS?: number;
  /** A stretch could not be timed at the personal speed. Don't compare for traffic or rerouting. */
  speedIncomplete?: boolean;
  /** Shape of the best route *without* live traffic (to tell which closures we avoid). */
  baselineShape?: LngLat[];
  /** Repeat this drive with live speeds and only the closure constraint lifted. */
  closureComparison?: {
    waypoints: LngLat[];
    options: RouteOptions;
    nearby?: number[] | undefined;
  };
  hasToll: boolean;
  crossesBorder: boolean;
  /** The countries it goes through ("de"), if the router says. */
  countries?: string[];
  /** On a route through several: where its roads with names in other alphabets are. */
  roadCountries?: Record<string, string>;
  /** Where the signs say miles per hour: stretches of the shape, by index. */
  mph?: MphStretches;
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
  /** Some feeds had not reached the router when it chose these roads. */
  trafficIncomplete?: boolean;
  /** A car's stops (their indexes) that only a road nearby can stand in for. */
  nearbyStops?: number[];
  /** Ends where avoiding steps needed an adjacent path. The entrance or floor may differ. */
  wheelchairEnds?: number[];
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
  /** The driving intervals of a planned route, excluding time at stops. */
  plannedLegs?: PlannedLeg[];
  /** Trip planned ahead with "route around planned closures": how many it avoids. */
  plannedAvoided?: number | "impossible";
  /** Part of the route's schedule couldn't be looked up: closures there may be missing. */
  plannedLookupFailed?: boolean;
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

export interface ValhallaManeuver {
  type: number;
  instruction: string;
  verbal_pre_transition_instruction?: string;
  verbal_transition_alert_instruction?: string;
  verbal_post_transition_instruction?: string;
  /** `verbal_pre_transition_instruction` ends with the next turn ("Then …"). */
  verbal_multi_cue?: boolean;
  /** Degrees from north on the road before and after the turn. */
  bearing_before?: number;
  bearing_after?: number;
  street_names?: string[];
  /** where the street changes its name after the turn */
  begin_street_names?: string[];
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

interface LegSummary {
  length: number;
  time?: number;
  admins?: { country_code: string }[];
  admin_crossings?: {
    from_admin_index: number;
    to_admin_index: number;
    begin_shape_index: number;
    end_shape_index: number;
  }[];
}

export interface ValhallaTrip {
  speedIncomplete?: boolean;
  /** Distances from the requested stops, measured in `request` while checking for closures. */
  gapsM?: number[];
  wheelchairEnds?: number[];
  legs: Array<{
    shape: string;
    /** Omitted with directions_type: "none". */
    maneuvers?: ValhallaManeuver[];
    elevation?: number[];
    elevation_interval?: number;
    summary?: LegSummary;
    /** Set by us: the roads of a walk's leg (`busyRoads`), which its labels need too. */
    edges?: WalkedEdge[];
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
  missingTraffic?: string[];
  /** Set by us: the car route only exists outside the time restrictions in force now. */
  ignoredTime?: boolean;
  /** Set by us: the car route only exists through a live closure. */
  passesClosure?: boolean;
  /** Set by us: a car's stops (their indexes) that only a road nearby can stand in for. */
  nearby?: number[];
  /** Set by us: a sidewalk check, or the way round it asked for, got no answer. */
  unchecked?: boolean;
  /** Set by us: how many stretches of busy road without a sidewalk the walk keeps. */
  busyRoads?: number;
  trip?: ValhallaTrip;
  alternates?: Array<{ trip: ValhallaTrip }>;
  error?: string;
  error_code?: number;
}

export class RoutingError extends Error {
  readonly noRoute: boolean;
  /** Longer than the router allows for this mode (e.g. walking more than 100 km). */
  readonly tooFar: boolean;
  /** The limit the router named with it: less than `routeLimitM` while it has no lower bounds. */
  readonly limitM: number | undefined;
  constructor(message: string, noRoute: boolean, tooFar = false) {
    super(message);
    this.noRoute = noRoute;
    this.tooFar = tooFar;
    // "Path distance exceeds the max distance limit: 1500000 meters without lower bounds …"
    this.limitM = (tooFar && Number(/limit: (\d+) meters/.exec(message)?.[1])) || undefined;
  }
}

/** Throws when a stop is in a closed area; false (no wait) where there is nothing to look up. */
function refuseClosed(stops: LngLat[]): false | Promise<void> {
  const closed = inClosedArea(stops);
  if (!closed) return false;
  return closed.then((is) => {
    if (is) throw new RoutingError("a stop is in a closed area", true);
  });
}

/** The names that a maneuver's instruction may have in it. */
const namesOf = (m?: ValhallaManeuver): string[] => [
  ...(m?.street_names ?? []),
  ...(m?.begin_street_names ?? []),
  ...Object.values(m?.sign ?? {}).flatMap((els) => (els ?? []).map((e) => e.text)),
];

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
  return points;
}

/** Comparisons and closure lookups use only the line and totals. */
function routeSummary(trip: ValhallaTrip, ends?: number[]) {
  const shape: LngLat[] = [];
  for (const leg of trip.legs) {
    appendLeg(shape, leg.shape);
    ends?.push(shape.length - 1);
  }
  return {
    shape,
    lengthM: trip.summary.length * 1000,
    timeS: trip.summary.time,
    speedIncomplete: trip.speedIncomplete,
  };
}

/** The countries' borders, for trips on which the graph leaves a country blank. Without them the
 * route lacks its border note, and turns there count as driven on the right. */
async function bordersFor(trips: (ValhallaTrip | undefined)[]): Promise<CountryAt | undefined> {
  const blank = trips.some((trip) =>
    // `toRoute` reports an answer without legs
    trip?.legs?.some((leg) => leg.summary?.admins?.some((a) => !a.country_code)),
  );
  return blank ? loadCountryAt() : undefined;
}

/** Points looked up on a stretch without a country. */
const STRETCH_SAMPLES = 40;

/**
 * The countries along a leg, each from a point of its shape on (undefined: not known). Some
 * graphs leave a country blank (Austria on Zürich–Bregenz): that stretch is looked up in the
 * borders. A stretch is in one country, so the one most of it is in: right at a border a few
 * points can come out on the wrong side.
 */
function countriesAlong(
  summary: LegSummary | undefined,
  points: LngLat[],
  countryAt?: CountryAt,
): Array<{ start: number; country: string | undefined }> {
  const admins = summary?.admins ?? [];
  const found: Array<{ start: number; country: string | undefined }> = [];
  const crossings = summary?.admin_crossings ?? [];
  for (let i = 0; i <= crossings.length; i++) {
    const entry = crossings[i - 1];
    const exit = crossings[i];
    const admin = admins[entry?.to_admin_index ?? exit?.from_admin_index ?? 0];
    const start = entry?.end_shape_index ?? 0;
    const stretch = { start, country: admin?.country_code.toLowerCase() || undefined };
    found.push(stretch);
    if (!countryAt || !admin || admin.country_code) continue;
    const end = exit?.begin_shape_index ?? points.length - 1;
    if (start < 0 || end >= points.length) continue;
    const step = Math.max(1, Math.floor((end - start) / STRETCH_SAMPLES));
    const count = new Map<string, number>();
    for (let j = start; j <= end; j += step) {
      const code = countryAt(points[j] as LngLat);
      if (code) count.set(code, (count.get(code) ?? 0) + 1);
    }
    const [most] = [...count].sort((a, b) => b[1] - a[1]);
    if (most) stretch.country = most[0];
  }
  return found;
}

function toRoute(
  trip: ValhallaTrip,
  id: string,
  costing: string,
  countryAt?: CountryAt,
  when?: TripTime,
): Route {
  const ends: number[] | undefined = when?.time !== undefined ? [] : undefined;
  const shape: LngLat[] = [];
  const maneuvers: Maneuver[] = [];
  const mph: MphStretches = [];
  // All areas visited, including trips that leave a country and come back; the start's first.
  const countries = new Set<string>();
  const byName = new Map<string, number>();
  const roadCountries: Record<string, string> = {};
  trip.legs.forEach((leg, legIndex) => {
    const lastLeg = legIndex === trip.legs.length - 1;
    const offset = shape.length > 0 ? shape.length - 1 : 0;
    const points = appendLeg(shape, leg.shape);
    ends?.push(shape.length - 1);
    const along = countriesAlong(leg.summary, points, countryAt);
    for (const [i, { start, country }] of along.entries()) {
      if (country) countries.add(country);
      if (signsInMph(country))
        mph.push([start + offset, (along[i + 1]?.start ?? points.length - 1) + offset]);
    }
    for (const { country_code } of leg.summary?.admins ?? [])
      if (country_code) countries.add(country_code.toLowerCase());
    if (!leg.maneuvers) throw new RoutingError("route missing instructions", false);
    const turns = isMotorised(costing) ? withoutKinks(leg.maneuvers) : leg.maneuvers;
    for (const [i, m] of turns.entries()) {
      // a stretch nobody knows the country of (the British bases on Cyprus) is like the last one's
      const { country } = along.findLast((s) => s.country && s.start <= m.begin_shape_index) ?? {};
      const names = m.street_names ?? [];
      const sign = toSign(m.sign);
      const { branch = [], toward = [] } = sign ?? {};
      // an instruction may name the next turn's street too: "Then …", "Enter X and take the exit onto Y"
      const named = [m, turns[i + 1]].flatMap(namesOf);
      const spoken = m.verbal_pre_transition_instruction ?? m.instruction;
      const maneuver: Maneuver = {
        type: m.type,
        instruction: namesInBothScripts(m.instruction, named, country),
        streetNames: listInBothScripts(names, country),
        lengthM: m.length * 1000,
        timeS: m.time,
        beginShapeIndex: m.begin_shape_index + offset,
        endShapeIndex: m.end_shape_index + offset,
      };
      if (m.highway) maneuver.highway = true;
      if (m.verbal_pre_transition_instruction || foreign.test(spoken))
        maneuver.verbalPre = spokenNames(spoken, named, country);
      if (m.verbal_transition_alert_instruction)
        maneuver.verbalAlert = spokenNames(m.verbal_transition_alert_instruction, named, country);
      if (m.verbal_post_transition_instruction)
        maneuver.verbalPost = spokenNames(m.verbal_post_transition_instruction, named, country);
      if (m.roundabout_exit_count) maneuver.roundaboutExit = m.roundabout_exit_count;
      if (drivesOnLeft(country)) maneuver.driveOnLeft = true;
      if (sign)
        maneuver.sign = {
          ...sign,
          branch: listInBothScripts(branch, country),
          toward: listInBothScripts(toward, country),
        };
      // the end of a leg before the last is a stop, not "you have arrived at your destination"
      // (navigation announces stops itself)
      if (!lastLeg && isArrival(m.type)) {
        if (id === "track") continue; // a gap in a trace is not a stop
        maneuver.instruction = tSpeech("arriveAtStop", { n: legIndex + 1 });
        delete maneuver.verbalPre;
        delete maneuver.verbalAlert;
        delete maneuver.verbalPost;
        maneuver.stop = legIndex + 1;
      }
      maneuvers.push(maneuver);
      const [road] = names;
      if (road && country && foreign.test(road)) roadCountries[labelName(road)] = country;
      if (road) byName.set(road, (byName.get(road) ?? 0) + maneuver.lengthM);
    }
  });

  // "via" = names of the longest stretches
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
    legTimesS: id === "track" ? [trip.summary.time] : trip.legs.map(({ summary }) => summary?.time),
    ...(ends && when && { plannedLegs: plannedLegs(trip, ends, when) }),
    ...(trip.speedIncomplete && { speedIncomplete: true }),
    ...(trip.wheelchairEnds && { wheelchairEnds: trip.wheelchairEnds }),
    hasToll: !!trip.summary.has_toll,
    crossesBorder: countries.size > 1,
    ...(countries.size && { countries: [...countries] }),
    ...(countries.size > 1 && Object.keys(roadCountries).length && { roadCountries }),
    ...(mph.length && { mph }),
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

/**
 * From this far on (straight line) a bike or walking search can take seconds: Valhalla has no
 * road hierarchy for either, so the work grows with the area. Measured for 35 / 70 / 150 km by
 * bike: 0.4 / 1.6 / 5 s on a desktop, about twice that on openwebmap.org.
 */
const LONG_SEARCH_M = 40_000;

/** Whether the router can take seconds for this trip (never by car). */
export function isLongSearch(mode: StreetMode, waypoints: LngLat[]): boolean {
  return mode !== "auto" && lineLength(waypoints) > LONG_SEARCH_M;
}

/** Valhalla's default limit is 50; a planned trip rarely meets more than a few closures. */
const MAX_EXCLUDED = 20;
/**
 * A stop the vehicle can't get to, because the road nearest to it is too low or closed (a car
 * to the Stephansdom in Vienna: a driveway 1.5 m high; a truck to Berlin Hbf: its car park,
 * 2 m high, and a closed forecourt): the stop on a road nearby it may use, and not in a tunnel
 * (a ramp under the station) or on a motorway. Valhalla allows up to 200 m
 * (service_limits.max_radius).
 */
const NEARBY = {
  radius: 150,
  search_filter: { exclude_tunnel: true, exclude_ramp: true, max_road_class: "primary" },
};

function stopSearch(nearby = false, passing = false) {
  return {
    ...(nearby ? { radius: NEARBY.radius } : {}),
    // A stop far from every road would be put on a ferry line, however far away: 6 km across
    // Tenerife without its roads were 2,626 km, to Huelva and back.
    search_filter: {
      ...(passing ? {} : { exclude_ferry: true }),
      ...(nearby ? NEARBY.search_filter : {}),
    },
  };
}

/**
 * Valhalla reads `date_time` as local time without a zone: at the start for a departure, at the
 * destination for an arrival, whatever zone the browser is in.
 */
export function valhallaDateTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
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
function dateTime(when: TransitTime | undefined, waypoints: LngLat[]) {
  const { time, arriveBy } = when ?? {};
  if (time === undefined) return { type: 0 };
  const place = (arriveBy ? waypoints.at(-1) : waypoints[0]) as LngLat;
  const zones = loadZones([place]);
  const on = (zoneAt: (p: LngLat) => string) => ({
    type: arriveBy ? 2 : 1,
    value: valhallaDateTime(time, zoneAt(place)),
  });
  return zones instanceof Promise ? zones.then(on) : on(zones);
}

/**
 * From this far on (straight line) a bike or walking search can need longer than the usual
 * deadline: Valhalla has no road hierarchy for either, so the work grows with the area. One
 * ride at a time on openwebmap.org (2026-12-21): 3 s for 130 km, 7 to 13 s for 150 to 255 km,
 * 13 to 16 s for 294 km, and longer while others search. The usual deadline ended those rides
 * with "Try again", or left the Bike tab without its time. With the router's lower bounds
 * (ADR 0023) a ride takes a fraction of that, but may be half as far again.
 */
const SLOW_SEARCH_M = 100_000;
/** The longest ride took 16 s alone: nearly three times that. */
const SLOW_SEARCH_TIMEOUT_MS = 45_000;

/** How long the router may take for a route: longer for a far ride or walk, never by car. */
export function routeTimeoutMs(mode: StreetMode, waypoints: LngLat[]): number {
  return mode !== "auto" && lineLength(waypoints) > SLOW_SEARCH_M
    ? SLOW_SEARCH_TIMEOUT_MS
    : REQUEST_TIMEOUT_MS;
}

async function request(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  live: boolean,
  detail: "summary" | "departure" | "single" | "alternates" | "place",
  signal?: AbortSignal,
  when?: TripTime,
  exclude: ExcludedSpot[] = [],
  timed = true,
  /** On "no path now" (time restrictions), ask again without the time. */
  untimedRetry = true,
  /**
   * `weights`: costing options over the chosen ones (`reweighed`). `elevation`: the heights
   * along a bike or walking route (always with alternates: those are routes to show).
   * `nearby`: the stops (their indexes) to put on a road nearby (`NEARBY`). `throughClosures`:
   * live closures don't stop the route (it still keeps the jams).
   */
  extra: {
    weights?: Record<string, unknown>;
    elevation?: boolean | undefined;
    nearby?: number[] | undefined;
    /** A path right beside the steps at these ends (`withoutSteps`). */
    wheelchairEnds?: number[];
    throughClosures?: boolean;
    /** Only walks with at most this many stretches of busy road (`busyRoads`). */
    maxBusyRoads?: number;
    /** The direction the car drives in at the start. */
    headingDeg?: number | undefined;
    /** Nobody is waiting for it: a long search (`isLongSearch`) leaves the router to others. */
    speculative?: boolean;
    /** The first waypoint is where the user is on the way, not a stop: no reason to refuse. */
    underway?: boolean | undefined;
    /** The first and the last waypoint are points of a route (`tripTime`), not stops. */
    alongRoute?: boolean;
    /** Keep the turn at each numbered junction in one continuous leg. */
    via?: (trip: ValhallaTrip) => void;
  } = {},
): Promise<ValhallaResponse> {
  const refused = refuseClosed(extra.underway ? waypoints.slice(1) : waypoints);
  if (refused) await refused;
  // (they can be on a ferry)
  const passing = (i: number) =>
    i === 0 ? extra.underway || extra.alongRoute : extra.alongRoute && i === waypoints.length - 1;
  const costing = costingFor(mode, options);
  const costingOpts: Record<string, unknown> = costingOptions(mode, options, live);
  if (extra.weights || extra.throughClosures)
    costingOpts[costing] = {
      ...(costingOpts[costing] as object),
      ...extra.weights,
      ...(extra.throughClosures && { ignore_closures: true }),
    };
  const time = mode === "auto" && timed ? dateTime(when, waypoints) : undefined;
  // no wait where there is nothing to wait for: the shown route is asked for first
  const date_time = time instanceof Promise ? await time : time;
  const body = {
    locations: waypoints.map(([lon, lat], i) => ({
      lon,
      lat,
      // a moving car: the road in its direction is preferred, so the route doesn't begin with a
      // U-turn or on the opposite carriageway (as the Android app asks)
      ...(i === 0 && extra.headingDeg !== undefined
        ? { heading: Math.round(extra.headingDeg) % 360, heading_tolerance: 60 }
        : {}),
      // stops are stops: a leg ends there (with its own arrival step), and turning round is
      // allowed (a stop in a dead end). "through" would route past it, and Valhalla's
      // "break_through" makes the leg but forbids the U-turn
      type: extra.via && i > 0 && i < waypoints.length - 1 ? "via" : "break",
      // the clock of the next leg moves on by it: that leg gets the usual traffic of then, and
      // today's jams fade out as they do along a long drive (Valhalla: within an hour)
      ...(date_time && when?.waitsS?.[i] ? { waiting: when.waitsS[i] } : {}),
      ...stopSearch(extra.nearby?.includes(i), passing(i)),
      ...(extra.wheelchairEnds?.includes(i) && { radius: STEP_SEARCH_M }),
    })),
    costing,
    costing_options: costingOpts,
    directions_options: { units: "kilometers", language: speechLocale },
    // Keep the exact path and time, skip generating and sending the turns.
    ...(detail === "summary" ||
    detail === "departure" ||
    (detail === "place" && !(mode === "pedestrian" && options.wheelchair))
      ? { directions_type: "none" }
      : {}),
    // The border notice, for the routes Directions shows.
    ...(detail === "single" || detail === "alternates" ? { admin_crossings: true } : {}),
    ...(exclude.length ? { exclude_locations: exclude } : {}),
    // Only supported for routes without intermediate stops
    ...(waypoints.length === 2 &&
    (detail === "alternates" || (detail === "summary" && extra.throughClosures))
      ? { alternates: 2 }
      : {}),
    ...(date_time ? { date_time } : {}),
    // hills matter for bikes and on foot: elevation profile in the route details
    ...(mode !== "auto" && (detail === "alternates" || extra.elevation)
      ? { elevation_interval: ELEVATION_INTERVAL_M }
      : {}),
  };
  const background = extra.speculative && isLongSearch(mode, waypoints);
  const res = await fetch("/api/route/route", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(background && {
        // the gateway lets fewer of the slowest run at once
        "x-owm-lane": lineLength(waypoints) > SLOW_SEARCH_M ? "background-far" : "background",
      }),
    },
    body: JSON.stringify(body),
    // in the background it may first wait for its turn at the gateway (infra/caddy/Caddyfile)
    signal: withTimeout(
      signal,
      background ? SLOW_SEARCH_TIMEOUT_MS : routeTimeoutMs(mode, waypoints),
    ),
  });
  checkShare(res);
  let data: ValhallaResponse;
  try {
    data = (await res.json()) as ValhallaResponse;
  } catch {
    throw new RoutingError(`routing failed: HTTP ${res.status}`, false);
  }
  // A later departure on other terms would answer a different question, and the place card
  // can't show Directions' warnings. Don't retry through closures, outside opening hours, or
  // to a road nearby.
  if ((detail === "departure" || detail === "place") && data.error_code === 442)
    throw new RoutingError("No path", true);
  const fallback = async (through: ValhallaResponse) => {
    const deadline = withTimeout(signal, 5000);
    const detour = await avoidOtherClosures(through, waypoints, deadline, (spots) =>
      request(
        waypoints,
        mode,
        options,
        live,
        "single",
        deadline,
        when,
        [...exclude, ...spots],
        true,
        false,
        {
          ...extra,
          throughClosures: true,
        },
      ).catch(noPath),
    ).catch(() => undefined);
    signal?.throwIfAborted();
    return { ...(detour ?? through), passesClosure: true };
  };
  if (data.error_code === 442 && mode === "auto" && !extra.via) {
    const again = (withTime: boolean, more: typeof extra, retry = false) =>
      request(waypoints, mode, options, live, detail, signal, when, exclude, withTime, retry, {
        ...extra,
        ...more,
      }).catch(noPath);
    // a truck's stop that only low or closed roads lead to: from and to a road nearby. Before
    // the tries below (which try nearby again themselves)
    if (costing === "truck" && !extra.nearby && !(extra.throughClosures && exclude.length)) {
      const nearby = await again(timed, { nearby: waypoints.map((_, i) => i) });
      if (nearby?.trip) return nearby;
    }
    if (timed && untimedRetry) {
      // without the time, Valhalla ignores opening hours and live closures. It also says "no
      // path" in milliseconds then, instead of seconds: first, to know if there is any way
      const untimed = await again(false, {});
      if (untimed?.trip) {
        // the only way there is closed (roadworks on the one road into a village): the way
        // through the closure, still timed with today's jams, and said so
        if (live && !extra.throughClosures) {
          const through = await again(true, { throughClosures: true }).catch(() => undefined);
          if (through?.trip) return fallback(through);
        }
        // a start or destination in a pedestrian zone only open to cars at certain hours: no
        // path now. The route outside those hours, with a note, beats "no route found".
        return { ...untimed, ignoredTime: true };
      }
      // never any way for a car: from and to a road nearby. Not round `exclude`: a stop behind
      // a planned closure stays, and the route says the closure can't be avoided
      if (costing !== "truck" && !extra.nearby && !exclude.length) {
        const nearby = await unreachableStops(waypoints, mode, options, extra.underway, signal);
        const moved = nearby && (await again(true, { nearby }, true));
        if (moved?.trip) return { ...moved, nearby };
      }
    }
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
  if (mode === "auto" && live) {
    const missing = res.headers.get("X-Owm-Traffic-Missing");
    if (missing && missing !== "none") data.missingTraffic = missing.split(",");
  }
  // Check every answer, including a walk around a busy road, before choosing it.
  extra.via?.(data.trip);
  const missed = extra.via ? [] : missedBy(waypoints, data.trip);
  data.trip.gapsM = missed;
  // The same closure can also come back as a route from the far side of it, without a word: the
  // router moves a stop that hardly any roads can be reached from to the nearest road that leads on.
  if (mode === "auto" && live && timed && untimedRetry && !extra.throughClosures) {
    if (missed.some((m) => m >= CUT_OFF_M)) {
      const through = await request(
        waypoints,
        mode,
        options,
        live,
        detail,
        withTimeout(signal, 5000),
        when,
        exclude,
        timed,
        false,
        { ...extra, throughClosures: true },
      ).catch(() => undefined);
      signal?.throwIfAborted();
      const reached = through?.trip && missedBy(waypoints, through.trip);
      if (reached && missed.some((m, i) => m >= CUT_OFF_M && (reached[i] ?? m) <= m / 2)) {
        // (the place card can't show the warning)
        if (detail === "place") throw new RoutingError("No path", true);
        return fallback(through);
      }
    }
  }
  // (only the ends: a round trip's points on its circle can be at sea, any way near them will do)
  const roadless = waypoints.filter(
    (_, i) =>
      (i === 0 || i === waypoints.length - 1) && !passing(i) && (missed[i] ?? 0) >= NO_ROAD_M,
  );
  if (roadless.length) {
    const countryAt = await loadCountryAt();
    if (countryAt && roadless.some((p) => !hasOurRoads(p, countryAt)))
      throw new RoutingError("no road near a stop", true);
  }
  // (not for estimates of the time, nor a long walk: a second search takes seconds there, and
  // never came out clean)
  const allowed = extra.maxBusyRoads;
  if (
    mode === "pedestrian" &&
    (detail === "single" || detail === "alternates") &&
    !isLongSearch(mode, waypoints) &&
    (!exclude.length || allowed !== undefined)
  ) {
    const deadline = withTimeout(signal, 5000);
    const original = data.alternates ?? [];
    const checks = await Promise.all(
      [data.trip, ...original.map((a) => a.trip)].map((t) => busyRoads(t, deadline)),
    );
    signal?.throwIfAborted();
    // no answer must not cost anyone a route: it counts as fine
    data.unchecked = checks.includes(undefined);
    const [spots = [], ...others] = checks;
    data.busyRoads = spots.length;
    const upTo = (most: number) => original.filter((_, i) => (others[i]?.length ?? 0) <= most);
    data.alternates = upTo(allowed ?? spots.length);
    if (allowed !== undefined && spots.length > allowed)
      return { alternates: data.alternates, unchecked: data.unchecked };
    // One attempt. With more than this none ever came out clean: only MAX_EXCLUDED can be left out.
    if (allowed === undefined && spots.length && spots.length <= 3 * MAX_EXCLUDED) {
      const limit = maxAlternativeTimeS(data.trip.summary.time);
      const next = await request(
        waypoints,
        mode,
        options,
        live,
        detail,
        withTimeout(signal, 5000),
        when,
        spots.slice(0, MAX_EXCLUDED),
        timed,
        untimedRetry,
        { ...extra, maxBusyRoads: 0 },
      ).catch((err) => {
        if (!(err instanceof RoutingError && err.noRoute)) data.unchecked = true;
        return undefined;
      });
      signal?.throwIfAborted();
      data.unchecked ||= next?.unchecked ?? false;
      // Keep the original if this cuts off a stop or makes a long detour.
      const ways = [...(next?.trip ? [{ trip: next.trip }] : []), ...(next?.alternates ?? [])];
      for (const choices of [ways, upTo(0)]) {
        const found = choices.find(
          ({ trip }) => trip.summary.time <= limit && !(options.wheelchair && tripHasSteps(trip)),
        );
        if (found)
          return {
            trip: found.trip,
            alternates: choices.filter((a) => a !== found),
            unchecked: data.unchecked,
          };
      }
    }
  }
  const speed = mode === "auto" && routeSpeed(mode, options);
  if (speed) {
    // Live directions share the work with the comparison without traffic, which a planned trip
    // doesn't have. Stop previews while driving ask for several routes at once, and the check for
    // a faster way runs in the background: those match one leg at a time.
    const parallel = when?.time !== undefined ? 4 : detail === "single" ? 1 : 2;
    await Promise.all(
      [data.trip, ...(data.alternates ?? []).map((a) => a.trip)].map((trip) =>
        adjustMotorwayTime(trip, speed, live, signal, parallel),
      ),
    );
  }
  return data;
}

interface WalkedEdge {
  names?: string[];
  use?: string;
  sidewalk?: string;
  road_class?: string;
  speed_limit?: number | string;
  /** km */
  length?: number;
  begin_shape_index?: number;
  end_shape_index?: number;
}

const BUSY = new Set(["trunk", "primary", "secondary"]);

/**
 * The middle of each stretch where a walk follows a busy road without a mapped sidewalk.
 * Not where the limit is 50 or less: in towns a missing tag says little about the pavement
 * (docs/architecture.md, with the measurements). Undefined: no answer.
 */
async function busyRoads(
  trip: ValhallaTrip,
  signal?: AbortSignal,
): Promise<ExcludedSpot[] | undefined> {
  const inLeg = async (leg: ValhallaTrip["legs"][number]) => {
    const spots: ExcludedSpot[] = [];
    const trace = await post<{ edges?: WalkedEdge[] }>(
      "trace_attributes",
      {
        encoded_polyline: leg.shape,
        costing: "pedestrian",
        shape_match: "walk_or_snap",
        filters: {
          action: "include",
          attributes: [
            "edge.names",
            "edge.use",
            "edge.sidewalk",
            "edge.road_class",
            "edge.speed_limit",
            "edge.length",
            "edge.begin_shape_index",
            "edge.end_shape_index",
          ],
        },
      },
      signal,
    ).catch(() => undefined);
    if (!trace?.edges?.length) return undefined;
    leg.edges = trace.edges;
    const shape = decodePolyline(leg.shape, 6);
    for (const e of trace.edges) {
      // Leave short links at crossings alone. Exclude inside each edge, away from junctions.
      if (e.use !== "road" || e.sidewalk !== "none" || (e.length ?? 0) < 0.04) continue;
      if (!BUSY.has(e.road_class ?? "")) continue;
      if (typeof e.speed_limit === "number" && e.speed_limit > 0 && e.speed_limit <= 50) continue;
      const line = shape.slice(e.begin_shape_index, (e.end_shape_index ?? 0) + 1);
      if (line.length < 2) continue;
      const cum = cumulative(line);
      const [lon, lat] = pointAlong(line, cum, (cum.at(-1) ?? 0) / 2).point;
      spots.push({ lon, lat });
    }
    return spots;
  };
  const legs = await Promise.all(trip.legs.map(inLeg));
  return legs.every((spots) => !!spots) ? legs.flat() : undefined;
}

/** How far from each stop the trip starts, stops or ends (straight line). */
function missedBy(waypoints: LngLat[], trip: ValhallaTrip): number[] {
  const lines = trip.legs.map((leg) => decodePolyline(leg.shape, 6));
  return waypoints.map((stop, i) => {
    const at = i === 0 ? lines[0]?.[0] : lines[i - 1]?.at(-1);
    return at ? distanceM(stop, at) : 0;
  });
}

/**
 * Only the router's "no path" is an answer to go on from. A lost connection says nothing about
 * the stops: it must not move one, nor be told as "no route found".
 */
function noPath(err: unknown): undefined {
  if (!(err instanceof RoutingError) || !err.noRoute) throw err;
}

/**
 * The stops a car never gets to or away from: the fewest (their indexes) that have to be on a
 * road nearby (`NEARBY`) for a route to exist. Undefined when there is none even so. The other
 * stops stay: free to choose, the router starts 70 m from the door to save a minute. Asked
 * without the time, so a stop that is only closed now counts as reachable and gets its note.
 */
async function unreachableStops(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  underway: boolean | undefined,
  signal?: AbortSignal,
  checkOriginal = false,
): Promise<number[] | undefined> {
  const found = (nearby: number[]) =>
    request(
      waypoints,
      mode,
      // (whether there is a route, not how long it takes)
      { ...options, speeds: {} },
      false,
      "summary",
      signal,
      undefined,
      [],
      false,
      false,
      { nearby, underway },
    ).catch(noPath);
  // Ordinary routing already tried the exact stops without time restrictions. Optimisation
  // hasn't: if that trip works, there's no reason to widen the search at any stop.
  if (checkOriginal && (await found([]))) return undefined;
  const all = waypoints.map((_, i) => i);
  if (!(await found(all))) return undefined;
  let stops = all;
  for (const i of all) {
    const fewer = stops.filter((n) => n !== i);
    if (fewer.length && (await found(fewer))) stops = fewer;
  }
  return stops;
}

/** A via allows a U-turn and keeps its instruction. Matching the line as a track can cut it off. */
export async function fetchJunctionRoute(
  points: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<Route> {
  const { junctionTrip } = await import("../trip/junctionRoute.ts");
  const trip = await junctionTrip(points, (part, via) =>
    request(part, mode, options, false, "single", signal, undefined, [], false, false, {
      via,
      elevation: true,
    }),
  );
  return toRoute(trip, "track", costingFor(mode, options), await bordersFor([trip]));
}

/** Roads along an imported track (map matching). Long tracks are thinned for the request. */
export async function fetchTrackRoute(
  track: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<Route> {
  // (in between it may lead through one)
  const refused = refuseClosed([track[0], track.at(-1)].filter((p) => p !== undefined));
  if (refused) await refused;
  const { trackShape, connectTrace, coversTrack } = await import("./track.ts");
  const shape = trackShape(track);
  const res = await fetch("/api/route/trace_route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shape: shape.map(([lon, lat]) => ({ lon, lat })),
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, false),
      shape_match: "map_snap",
      admin_crossings: true,
      directions_options: { units: "kilometers", language: speechLocale },
      // on foot and by bike with heights: a Stage's time is DIN 33466 (outing.ts tourDuration)
      ...(mode !== "auto" ? { elevation_interval: ELEVATION_INTERVAL_M } : {}),
    }),
    signal: withTimeout(signal),
  });
  checkShare(res);
  const data = (await res.json().catch(() => ({}))) as ValhallaResponse;
  if (!res.ok || !data.trip) {
    throw new RoutingError(data.error ?? `track: HTTP ${res.status}`, res.status === 400);
  }
  const trip = await connectTrace(shape, data.trip, data.alternates ?? [], async (ends) => {
    const { trip: link } = await request(
      ends,
      mode,
      mode === "auto" ? { ...options, speeds: {} } : options,
      false,
      "single",
      signal,
      undefined,
      [],
      false,
      false,
      { elevation: mode !== "auto" },
    );
    if (
      link?.legs.length !== 1 ||
      !link.legs[0]?.shape ||
      link.summary.length > 5 ||
      missedBy(ends, link).some((m) => m > 20)
    )
      return;
    return link;
  });
  if (!trip) throw new RoutingError("Disconnected track", true);
  const speed = mode === "auto" && routeSpeed(mode, options);
  if (speed) await adjustMotorwayTime(trip, speed, false, signal);
  const route = toRoute(trip, "track", costingFor(mode, options), await bordersFor([trip]));
  if (!coversTrack(shape, route.shape)) throw new RoutingError("Incomplete track", true);
  return route;
}

/**
 * Spots along a closure for Valhalla's `exclude_locations`, in its driving direction: a
 * quarter, half and three quarters in, since one spot only excludes the road it snaps to and a
 * closure can run over several. On the closed roads where they are known: the published line can
 * be on the other carriageway or drawn in reverse.
 */
export function closureSpots(
  event: Pick<TrafficEvent, "geometry" | "closedRoads">,
): ExcludedSpot[] {
  if (event.closedRoads?.length) {
    return event.closedRoads.flatMap((road) => {
      const coordinates = decodePolyline(road, 6);
      // The first vertex can be a junction. Excluding it can also close the approach.
      const metres = cumulative(coordinates);
      return [0.25, 0.5, 0.75].map((f) => {
        const {
          point: [lon, lat],
          index,
        } = pointAlong(coordinates, metres, f * (metres.at(-1) ?? 0));
        const heading =
          Math.round(bearingDeg(coordinates[index] as LngLat, coordinates[index + 1] as LngLat)) %
          360;
        return { lon, lat, heading, heading_tolerance: 45 };
      });
    });
  }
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

/**
 * Valhalla can only lift all live closures at once. Put the others back as exclusions,
 * allowing one report at a time. Try at most twice, starting by the stops most likely
 * to be cut off. Never trade a closure for a stop on the far side of it.
 */
async function avoidOtherClosures(
  through: ValhallaResponse,
  waypoints: LngLat[],
  signal: AbortSignal,
  ask: (spots: ExcludedSpot[]) => Promise<ValhallaResponse | undefined>,
) {
  if (!through.trip) return;
  const { shape } = routeSummary(through.trip);
  const { features } = await fetchEventsAlong(shape, { activeOnly: true, signal });
  const spotsOn = (line: LngLat[]) => {
    const roadsOn = closedRoadsOn(line);
    return (event: TrafficEvent) => {
      const closedRoads = roadsOn(event);
      return closedRoads ? closureSpots({ ...event, closedRoads }) : [];
    };
  };
  const closures = features
    .filter(({ properties: p }) => p.kind === "closure" && p.active && p.blocking && !p.advisory)
    .map(({ properties, geometry }) => ({ ...properties, geometry }));
  const onRoute = spotsOn(shape);
  const groups = [];
  for (const event of closures) {
    const spots = onRoute(event);
    if (!spots.length) continue;
    const distance = Math.min(
      ...spots.flatMap(({ lon, lat }) => waypoints.map((stop) => distanceM([lon, lat], stop))),
    );
    groups.push({ event, spots, distance });
  }
  if (groups.length < 2) return;
  const missed = missedBy(waypoints, through.trip);
  groups.sort((a, b) => a.distance - b.distance);
  for (const allowed of groups.slice(0, 2)) {
    const others = groups.filter((g) => g !== allowed);
    const next = await ask(others.flatMap((g) => g.spots).slice(0, MAX_EXCLUDED));
    if (!next?.trip) continue;
    const line = routeSummary(next.trip);
    if (!readable(line)) continue;
    if (missedBy(waypoints, next.trip).some((m, i) => m > Math.max(MISSED_STOP_M, missed[i] ?? 0)))
      continue;
    const stillOn = spotsOn(line.shape);
    if (!closures.some((event) => event !== allowed.event && stillOn(event).length)) return next;
  }
}

/** Keep the arrival check here so routing doesn't load the turn icons with the first map. */
export function isArrival(type: number): boolean {
  return type === 4 || type === 5 || type === 6;
}

/** Valhalla maneuver types a wheelchair can't take (elevators, type 39, are fine). */
const STEPS = new Set([40, 41]); // steps, escalator
/** Only a path right beside the steps. A car's 150 m search could pick a different entrance. */
const STEP_SEARCH_M = 5;

/** Radius only adds candidates. Check where each leg really went before dropping the warning. */
function reachesSameStops(
  trip: ValhallaTrip,
  previous: LngLat[][],
  waypoints: LngLat[],
  ends: number[],
): boolean {
  const same = (i: number, before?: LngLat, after?: LngLat) => {
    const pin = waypoints[i];
    if (!before || !after || !pin) return false;
    if (!ends.includes(i)) return before[0] === after[0] && before[1] === after[1];
    return distanceM(before, after) <= STEP_SEARCH_M && distanceM(pin, after) <= STEP_SEARCH_M;
  };
  if (
    trip.legs.length !== waypoints.length - 1 ||
    trip.legs.length !== previous.length ||
    tripHasSteps(trip)
  )
    return false;
  if (!(trip.summary?.length > 0 && trip.summary.time > 0)) return false;
  return trip.legs.every((leg, i) => {
    const line = decodePolyline(leg.shape, 6);
    const arrival = leg.maneuvers?.at(-1);
    return (
      line.length >= 2 &&
      leg.maneuvers?.[0]?.begin_shape_index === 0 &&
      leg.maneuvers.every((m) => m.type > 0 && m.instruction) &&
      !!arrival &&
      isArrival(arrival.type) &&
      arrival.begin_shape_index === line.length - 1 &&
      same(i, previous[i]?.[0], line[0]) &&
      same(i + 1, previous[i]?.at(-1), line.at(-1))
    );
  });
}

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
  underway?: boolean,
): Promise<ValhallaResponse> {
  let best = first;
  const avoided = [...exclude];
  const ask = (wheelchairEnds?: number[]) =>
    request(
      waypoints,
      mode,
      options,
      true,
      "single",
      wheelchairEnds ? withTimeout(signal, 5000) : signal,
      when,
      avoided,
      true,
      true,
      {
        elevation: true,
        underway,
        ...(wheelchairEnds && { wheelchairEnds, weights: { elevator_penalty: 0 } }),
      },
    );
  for (let round = 0; round < 3; round++) {
    const trip = best.trip;
    if (!trip || !tripHasSteps(trip)) return best;
    const lines: LngLat[][] = [];
    const spots: ExcludedSpot[] = [];
    const ends = new Set<number>();
    for (const [i, leg] of trip.legs.entries()) {
      const shape = decodePolyline(leg.shape, 6);
      lines.push(shape);
      for (const m of leg.maneuvers ?? []) {
        const at = STEPS.has(m.type) ? shape[m.begin_shape_index] : undefined;
        if (!at) continue;
        spots.push({ lon: at[0], lat: at[1] });
        if (
          i === 0 &&
          m.begin_shape_index === 0 &&
          distanceM(at, waypoints[0] as LngLat) <= STEP_SEARCH_M
        )
          ends.add(0);
        if (
          i === trip.legs.length - 1 &&
          m.end_shape_index === shape.length - 1 &&
          distanceM(shape.at(-1) as LngLat, waypoints.at(-1) as LngLat) <= STEP_SEARCH_M
        )
          ends.add(waypoints.length - 1);
      }
    }
    if (!spots.length || avoided.length + spots.length > MAX_EXCLUDED) return best;
    avoided.push(...spots);
    try {
      const next = await ask();
      if (!next.trip) return best;
      best = next;
    } catch (error) {
      // Excluding the very way the pin snapped to can leave no path. Once, let the
      // same pin find a path beside it, without penalising lifts over escalators.
      if (!(error instanceof RoutingError && error.noRoute) || !ends.size || signal?.aborted)
        return best;
      const wheelchairEnds = [...ends];
      const nearby = await ask(wheelchairEnds).catch(() => undefined);
      if (!nearby?.trip || !reachesSameStops(nearby.trip, lines, waypoints, wheelchairEnds))
        return best;
      nearby.trip.wheelchairEnds = wheelchairEnds;
      return nearby;
    }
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

/** Each detour has its own leg durations, and a wait until a time on the clock can change too. */
function plannedLegs(trip: ValhallaTrip, ends: number[], when: TripTime): PlannedLeg[] {
  const legs =
    trip.legs.length > 1
      ? knownLegs({ legTimesS: trip.legs.map((leg) => leg.summary?.time) })
      : undefined;
  const times = tripTimes(legs ?? [trip.summary.time], when.visits ?? [], when, Date.now());
  return times.slice(1).map(({ arrive }, i) => ({
    endIndex: (legs ? ends[i] : ends.at(-1)) as number,
    leave: times[i]?.leave ?? arrive,
    arrive,
  }));
}

/**
 * Closures scheduled at the trip's time that the normal route would run into. The new route
 * can meet others, so this looks a few times.
 */
async function closuresToAvoid(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  when: TripTime,
  signal?: AbortSignal,
): Promise<{
  spots: ExcludedSpot[];
  closures: number;
  incomplete?: boolean;
  nearby?: number[];
  /** The way round these spots that met no other closure: the route to show. */
  checked?: ValhallaResponse;
}> {
  const spots = new Map<string, ExcludedSpot>();
  let incomplete = false;
  let nearby: number[] | undefined;
  let checked: ValhallaResponse | undefined;
  const closures = new Set<string>();
  for (let round = 0; round < 3 && spots.size < MAX_EXCLUDED; round++) {
    const exclude = [...spots.values()];
    const data = await request(
      waypoints,
      mode,
      options,
      false,
      // a way round closures is the route itself if it meets no other: with its turns
      exclude.length ? "single" : "summary",
      signal,
      when,
      exclude,
      true,
      true,
      { nearby },
    ).catch(() => undefined);
    if (!data?.trip) break;
    // (a request round closures doesn't look for these stops itself)
    nearby ??= data.nearby;
    const ends: number[] = [];
    const { shape } = routeSummary(data.trip, ends);
    const events = await fetchEventsAlong(shape, { signal }).catch((err: unknown) => {
      if ((err as Error).name === "AbortError") throw err;
      incomplete = true;
      return undefined;
    });
    const roadsOn = plannedClosedRoadsOn(shape, plannedLegs(data.trip, ends, when));
    for (const f of events?.features ?? []) {
      // only what the router would enforce then, not display-only reports
      if (!f.properties.routable) continue;
      const closedRoads = roadsOn({ ...f.properties, geometry: f.geometry });
      if (!closedRoads) continue;
      const found = closureSpots({ geometry: f.geometry, closedRoads });
      if (found.length) closures.add(String(f.properties.id));
      // the way round can come back onto a closure from its other end
      for (const spot of found)
        spots.set(`${f.properties.id}#${spot.lon},${spot.lat},${spot.heading}`, spot);
    }
    if (spots.size > exclude.length) continue;
    signal?.throwIfAborted();
    // Asking again would bring the same answer. Not when a lookup failed: then it may help.
    if (exclude.length && events && !data.ignoredTime && !data.trip.speedIncomplete) checked = data;
    break;
  }
  return {
    spots: [...spots.values()].slice(0, MAX_EXCLUDED),
    closures: closures.size,
    ...(incomplete ? { incomplete } : {}),
    ...(nearby ? { nearby } : {}),
    ...(checked ? { checked } : {}),
  };
}

/** Without countries on the route we can't rule out a missing feed. */
function trafficIncomplete(route: Route, data: ValhallaResponse): boolean {
  const missing = data.missingTraffic;
  return (
    !!missing &&
    (missing.includes("*") ||
      !route.countries?.length ||
      route.countries.some((c) => missing.includes(c)))
  );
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
  /** A drive planned for a time (an Outing's): no live traffic, the usual one then. And the
   * seconds at its stops. */
  when?: TripTime,
  /** `elevation`: with the heights along a bike or walking route (a designed Tour's DIN 33466
   * time). `underway`: from where the user is on the way, as in `request`. */
  { elevation, underway }: { elevation?: boolean; underway?: boolean } = {},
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
    { elevation, underway },
  );
  if (!data.trip) throw new RoutingError("no route", true);
  const borders = await bordersFor([data.trip]);
  const route = toRoute(data.trip, `live-${Date.now()}`, costingFor(mode, options), borders);
  // only found by ignoring the time of day or a closure: navigation never switches to such a
  // route unasked
  if (data.ignoredTime) route.timeRestricted = true;
  if (data.passesClosure) route.passesClosure = true;
  if (trafficIncomplete(route, data)) route.trafficIncomplete = true;
  if (data.nearby) route.nearbyStops = data.nearby;
  return route;
}

/** A quick return to a bike or walking route while comparing modes. Never extended on use. */
export function recentRoute(requested: number, now: number): boolean {
  return now >= requested && now - requested < 60_000;
}

/** Even a successful trace can end partway along the line. Allow for rounding as in motorway.ts. */
export function coversRoute(lengthM: number, tracedM: number): boolean {
  return tracedM > 0 && Math.abs(tracedM - lengthM) <= Math.max(10, lengthM * 0.01);
}

/**
 * The ride behind the Bike tab's time, as long as the tab shows it. It doesn't get old: the
 * request carries no time, and live traffic and closures don't change a ride (of 306 live
 * closures 200 changed the way by car, none the way by bike).
 */
const tabRide = new SharedSearch<ValhallaResponse>();

/** Everything that can differ between two requests for a ride. */
function rideKey(waypoints: LngLat[], options: RouteOptions): string {
  return JSON.stringify([waypoints, costingOptions("bicycle", options, true)]);
}

/**
 * The ride behind the Bike tab's time, now that the tab is open. Nobody was waiting for that
 * search, so a long one may still be queued at the gateway (`speculative`): `ask` in the
 * normal way too then, take the first answer and cancel the other search.
 */
function openTabRide(
  waypoints: LngLat[],
  options: RouteOptions,
  ask: (signal?: AbortSignal) => Promise<ValhallaResponse>,
  signal?: AbortSignal,
): Promise<ValhallaResponse> | undefined {
  const answered = new AbortController();
  const until = signal ? AbortSignal.any([signal, answered.signal]) : answered.signal;
  const timed = tabRide.take(rideKey(waypoints, options), until);
  if (!timed) return undefined;
  // "no route" is an answer. Anything else gets the try a new request would have had.
  const otherwise = (other: () => Promise<ValhallaResponse>) => (err: unknown) => {
    signal?.throwIfAborted();
    if (err instanceof RoutingError && err.noRoute) throw err;
    return other();
  };
  if (timed.done || !isLongSearch("bicycle", waypoints))
    return timed.answer.catch(otherwise(() => ask(signal)));
  const unqueued = ask(until);
  return Promise.race([
    timed.answer.catch(otherwise(() => unqueued)),
    unqueued.catch(otherwise(() => timed.answer)),
  ]).finally(() => answered.abort());
}

/** The trip changed, was refreshed or closed: its Bike tab needs a new answer. */
export function forgetTabRide() {
  tabRide.forget();
}

interface RouteUpdates {
  /** Show the router's answer immediately, then add labels and alternatives as they arrive. */
  onEnriched?: (routes: Route[]) => void;
  /** With no stops and only one answer, look for more ourselves (alternatives.ts). */
  findMore?: boolean;
  /** Only a finished walk or ride with all its details can answer another tab switch. */
  onReusable?: (routes: Route[]) => void;
  /** Opening the Bike tab shows the route its time came from. */
  openTab?: boolean;
  /** Asked while driving: the car's direction of travel. */
  headingDeg?: number | undefined;
  /** While navigating: from where the user is, which may be a road through a closed area. */
  underway?: boolean;
}

export async function fetchThroughClosures(
  { waypoints, options, nearby }: NonNullable<Route["closureComparison"]>,
  signal: AbortSignal,
) {
  const data = await request(
    waypoints,
    "auto",
    // Only the path matters. Skip retiming motorways for a personal driving speed.
    { ...options, speeds: {} },
    true,
    "summary",
    signal,
    undefined,
    [],
    true,
    false,
    // the same trip: from and to the same roads nearby
    { nearby, throughClosures: true },
  );
  const probe = data.trip && routeSummary(data.trip);
  return probe && readable(probe) ? probe.shape : undefined;
}

/** The route's time per leg, if the router gave all of them. */
function knownLegs({ legTimesS = [] }: Pick<Route, "legTimesS">): number[] | undefined {
  const known = legTimesS.filter((s) => s !== undefined);
  return known.length && known.length === legTimesS.length ? known : undefined;
}

/** When a route is at each waypoint (`tripTimes`), if the router said how long each leg takes. */
export function routeTimes(route: Route, when: TripTime | undefined, now: number) {
  const legsS = knownLegs(route);
  return legsS && tripTimes(legsS, when?.visits ?? [], when ?? { arriveBy: false }, now);
}

/** The last drive with stops: changing a time there needs no request to know its legs. */
let lastLegs: { trip: string; legsS: number[] } | undefined;
const legsKey = (waypoints: LngLat[], options: RouteOptions) =>
  JSON.stringify([waypoints, costingOptions("auto", options, true), routeSpeed("auto", options)]);

/**
 * How long the car stands at each stop, for the router: one request then plans every leg from
 * its own departure. A stay is known. The wait until a chosen time depends on when the car gets
 * there: known from the last answer for the same trip, else (`ask`) from one short request.
 */
async function withWaits(
  waypoints: LngLat[],
  options: RouteOptions,
  when: TripTime,
  signal: AbortSignal | undefined,
  ask: boolean,
): Promise<TripTime> {
  const visits = when.visits ?? [];
  const stays = { ...when, waitsS: staysS(visits) };
  // (`visits` has the times to be there by only where they move a departure: state.tsx `visitsOf`)
  if (!visits.some(isFixed)) return stays;
  let legsS = lastLegs?.trip === legsKey(waypoints, options) ? lastLegs.legsS : undefined;
  if (!legsS && ask) {
    const live = when.time === undefined;
    const answer = await request(waypoints, "auto", options, live, "summary", signal, stays).catch(
      () => undefined,
    );
    signal?.throwIfAborted();
    legsS = knownLegs({ legTimesS: answer?.trip?.legs.map((leg) => leg.summary?.time) });
  }
  return legsS ? { ...when, waitsS: waits(tripTimes(legsS, visits, when, Date.now())) } : stays;
}

export async function fetchRoutes(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
  trip?: TripTime,
  { onEnriched, findMore, onReusable, openTab, headingDeg, underway }: RouteUpdates = {},
): Promise<Route[]> {
  const when =
    mode === "auto" && trip?.visits
      ? await withWaits(waypoints, options, trip, signal, findMore !== false)
      : trip;
  // today's jams and closures say nothing about a later trip
  const plannedTime = mode === "auto" ? when?.time : undefined;
  const planned = plannedTime !== undefined;
  const avoid =
    mode === "auto" && when?.time !== undefined && options.avoidPlanned
      ? await closuresToAvoid(waypoints, mode, options, when, signal)
      : { spots: [], closures: 0 };
  const exclude = avoid.spots;
  // closures that can't be avoided (the only way in): the normal route, and say so
  let avoidFailed = false;
  const ask = (cancel = signal) =>
    request(waypoints, mode, options, !planned, "alternates", cancel, when, [], true, true, {
      headingDeg,
      underway,
    });
  const ready =
    openTab && mode === "bicycle" ? openTabRide(waypoints, options, ask, signal) : undefined;
  const main = exclude.length
    ? (avoid.checked ??
      request(waypoints, mode, options, !planned, "single", signal, when, exclude, true, true, {
        nearby: avoid.nearby,
      }).catch((err) => {
        if (!(err instanceof RoutingError) || !err.noRoute) throw err;
        avoidFailed = true;
        return ask();
      }))
    : (ready ?? ask());
  // the comparison without live traffic is extra: it must not hold up the route itself
  const baselineRequest =
    mode === "auto" && !planned
      ? request(waypoints, mode, options, false, "summary", signal, when, [], true, true, {
          headingDeg,
          underway,
        }).catch(() => undefined)
      : Promise.resolve(undefined);
  let live = await main;
  signal?.throwIfAborted();
  if (mode === "pedestrian" && options.wheelchair)
    live = await withoutSteps(live, waypoints, mode, options, exclude, signal, when, underway);
  const trips = [live.trip, ...(live.alternates ?? []).map((a) => a.trip)].filter(
    (t): t is ValhallaTrip => !!t,
  );
  const costing = costingFor(mode, options);
  // wheelchair: an alternative over steps or an escalator is no alternative
  const usable =
    mode === "pedestrian" && options.wheelchair
      ? trips.filter((trip, i) => i === 0 || !tripHasSteps(trip))
      : trips;
  const borders = await bordersFor(usable);
  signal?.throwIfAborted();
  const routes = usable.map((trip, i) =>
    toRoute(trip, `r${i}`, costing, borders, planned ? when : undefined),
  );
  const marked = (route: Route): Route => {
    if (live.ignoredTime) route.timeRestricted = true;
    if (live.passesClosure) route.passesClosure = true;
    if (trafficIncomplete(route, live)) route.trafficIncomplete = true;
    if (live.nearby) route.nearbyStops = live.nearby;
    if (plannedTime !== undefined) {
      route.departAt =
        route.plannedLegs?.[0]?.leave ??
        (when?.arriveBy ? plannedTime - route.timeS * 1000 : plannedTime);
      if (options.avoidPlanned) route.plannedAvoided = avoidFailed ? "impossible" : avoid.closures;
      if (avoid.incomplete) route.plannedLookupFailed = true;
    }
    return route;
  };
  routes.forEach(marked);
  const legsS = routes[0] && knownLegs(routes[0]);
  if (legsS && mode === "auto" && waypoints.length > 2)
    lastLegs = { trip: legsKey(waypoints, options), legsS };

  // A missing label or failed probe doesn't stop us showing the other results now.
  // Give it another chance the next time this tab opens.
  let complete = !live.unchecked && trips.length === 1 + (live.alternates?.length ?? 0);
  const incomplete = () => {
    complete = false;
  };
  /** Better "via" labels from the actual roads (best effort). */
  const withVia = async (route: Route, trip: ValhallaTrip | undefined): Promise<Route> => {
    const leg = trip?.legs.length === 1 ? trip.legs[0] : undefined;
    // trace_attributes is limited to 200 km (service_limits.trace): maneuver labels
    if (!leg || route.lengthM > 195_000) return route;
    const along = await roadsAlong(leg, costing, signal).catch(() => undefined);
    if (!along || !coversRoute(route.lengthM, along.lengthM)) incomplete();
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
      if (i > 0 || !base || route.trafficIncomplete) return route;
      return {
        ...route,
        baselineShape: base.shape,
        ...(!route.timeRestricted &&
          !route.passesClosure &&
          !baseline?.ignoredTime &&
          !route.speedIncomplete &&
          !base.speedIncomplete && {
            closureComparison: { waypoints, options, nearby: live.nearby },
          }),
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
    !routes[0]?.trafficIncomplete &&
    routes.length === 1
      ? moreAlternatives(
          routes,
          waypoints,
          mode,
          options,
          !planned,
          when,
          signal,
          live.nearby,
          live.busyRoads ?? 0,
          incomplete,
        )
          .then((found) =>
            Promise.all(
              found.map(({ trip, ...route }, i) =>
                withVia(marked({ ...route, id: `r${routes.length + i}` }), trip),
              ),
            ),
          )
          .catch(() => {
            incomplete();
            return [];
          })
      : Promise.resolve([]);
  const enriched = enrich().catch(() => {
    incomplete();
    return routes;
  });
  const finished = (shown: Route[]) => {
    if (!onReusable || !complete || signal?.aborted || mode === "auto") return;
    // A failed search for a step-free way can still return a route with a warning.
    if (mode === "pedestrian" && options.wheelchair && shown.some(hasSteps)) return;
    if (shown.length && shown.every(completeDirections)) onReusable(shown);
  };
  if (!onEnriched) {
    const [labelled, extra] = await Promise.all([enriched, more]);
    const shown = distinctVia([...labelled, ...extra]);
    finished(shown);
    return shown;
  }
  // An accepted alternative is usable even if the primary route's labels or its
  // comparison without traffic are still pending. Keep the same ids and order whichever
  // finishes first so selecting an alternative while waiting keeps that choice.
  let current: Route[] | undefined;
  let additional: Route[] | undefined;
  let shown = distinctVia(routes);
  const publish = (changed: boolean) => {
    if (signal?.aborted) return;
    if (changed) {
      shown = distinctVia([...(current ?? routes), ...(additional ?? [])]);
      onEnriched(shown);
    }
    if (!current || !additional) return;
    finished(shown);
  };
  void enriched.then((ready) => {
    current = ready;
    publish(true);
  });
  void more.then((found) => {
    additional = found;
    publish(found.length > 0);
  });
  return shown;
}

function completeDirections(route: Route): boolean {
  return (
    readable(route) &&
    !!route.elevation &&
    isArrival(route.maneuvers.at(-1)?.type ?? 0) &&
    route.maneuvers.every((m) => m.instruction)
  );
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
  signal: AbortSignal | undefined,
  /** The best route's stops on a road nearby: the alternatives' too. */
  nearby: number[] | undefined,
  /** An alternative to a walk takes no more of these than the best route does. */
  busy: number | undefined,
  incomplete: () => void,
): Promise<Array<Route & { trip: ValhallaTrip }>> {
  const best = listed[0];
  if (!best || (mode === "bicycle" && lineLength(waypoints) > FAR_RIDE_M)) return [];
  const wheelchair = mode === "pedestrian" && options.wheelchair;
  // A probe that snaps back to the same steps won't avoid them either.
  if (wheelchair && (hasSteps(best) || best.wheelchairEnds)) return [];
  // (the shared code, loaded with the first trip; without it there are the router's routes only)
  const core = await loadPlan().catch(incomplete);
  if (!core || signal?.aborted) return [];
  // (no second try without the time: such an answer is no alternative now)
  const ask = (exclude: ExcludedSpot[], weights?: Record<string, unknown>) =>
    request(waypoints, mode, options, live, "single", signal, when, exclude, true, false, {
      elevation: true,
      maxBusyRoads: busy,
      nearby,
      ...(weights ? { weights } : {}),
      speculative: true,
    }).catch((error) => {
      // Excluding the only way across a river can legitimately leave no other path.
      if (!(error instanceof RoutingError && error.noRoute)) incomplete();
      return undefined;
    });
  const answers = await Promise.all([
    ...exclusionSpots(core, best, mode).map((spot) => ask([spot])),
    ...reweighed(mode).map((weights) => ask([], weights)),
  ]);
  const borders = await bordersFor(answers.map((data) => data?.trip));
  // Some probes may have finished just before the user changed the trip. Decoding
  // and comparing those long shapes would block the request they actually want.
  if (signal?.aborted) return [];
  const costing = costingFor(mode, options);
  const candidates = answers.flatMap((data) => {
    if (data?.unchecked) incomplete();
    // only possible outside the time restrictions in force: no alternative now
    if (!data?.trip || data.ignoredTime) return [];
    // an answer that can't be read leaves the others
    try {
      // wheelchair: an alternative over steps or an escalator is no alternative
      if (wheelchair && tripHasSteps(data.trip)) return [];
      const route = toRoute(
        data.trip,
        "candidate",
        costing,
        borders,
        mode === "auto" ? when : undefined,
      );
      if (trafficIncomplete(route, data)) return [];
      if (readable(route)) return [{ ...route, trip: data.trip }];
      incomplete();
      return [];
    } catch {
      incomplete();
      return [];
    }
  });
  return pickAlternatives(core, listed, candidates, mode);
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
async function roadsAlong(
  leg: ValhallaTrip["legs"][number],
  costing: string,
  signal?: AbortSignal,
) {
  let { edges } = leg;
  if (!edges) {
    const res = await fetch("/api/route/trace_attributes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        encoded_polyline: leg.shape,
        shape_match: "walk_or_snap",
        costing,
        filters: { attributes: ["edge.names", "edge.length"], action: "include" },
      }),
      signal: withTimeout(signal),
    });
    if (!res.ok) return undefined;
    edges = ((await res.json()) as { edges?: WalkedEdge[] }).edges;
  }
  const byName = new Map<string, number>();
  let total = 0;
  for (const e of edges ?? []) {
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
  return { via: pickVia(byName, total), roads, lengthM: total * 1000 };
}

/**
 * Valhalla's `max_distance` per costing (scripts/data/valhalla-limits.sh): the sum of the
 * straight-line distances between the waypoints. Cars, trucks and motorcycles have the region's.
 */
const COSTING_LIMIT_M: Record<string, number | undefined> = {
  motor_scooter: 300_000,
  bicycle: 450_000,
  pedestrian: 300_000,
};
/**
 * A ride beyond this is a search of seconds even with the router's lower bounds (ADR 0023), so
 * only someone who opens the Bike tab gets one, without the extra searches for alternatives. The
 * router refuses it when the bounds don't fit (`required_beyond` in valhalla-limits.sh): they
 * are made for Valhalla's speeds of the four bikes (km/h) and help from 0.85 to 1.4 times that.
 */
const FAR_RIDE_M = 300_000;
const BIKE_KPH: Record<BikeType, number> = { city: 18, ebike: 22, road: 25, mountain: 16 };

/** The router's distance limit for a mode in metres ("at most 300 km as the crow flies"). */
export function routeLimitM(mode: StreetMode, options: RouteOptions): number {
  const usual = BIKE_KPH[options.bikeType] ?? BIKE_KPH.city;
  const speed = (mode === "bicycle" && routeSpeed(mode, options)) || usual;
  if (speed < 0.85 * usual || speed > 1.4 * usual) return FAR_RIDE_M;
  return COSTING_LIMIT_M[costingFor(mode, options)] ?? servedRegion().roadLimitM;
}

/** One trip leaving now, without alternatives or the traffic comparison. */
export async function fetchPlaceDuration(
  from: LngLat,
  to: LngLat,
  mode: StreetMode,
  options: RouteOptions,
  signal: AbortSignal | undefined,
  meeting = false,
): Promise<number | null> {
  if (distanceM(from, to) > routeLimitM(mode, options) || invalidTruck(mode, options)) return null;
  const { trip } = await request(
    [from, to],
    mode,
    options,
    true,
    "place",
    signal,
    undefined,
    [],
    true,
    !meeting,
  );
  const leg = trip?.legs[0];
  if (!trip || !leg?.shape || !Number.isFinite(trip.summary.time) || trip.summary.time <= 0)
    return null;
  // A meeting time must reach both pins even by car. There's no warning about the last metres.
  if (meeting || mode !== "auto") {
    const shape = decodePolyline(leg.shape, 6);
    const end = shape.at(-1);
    if (
      !shape[0] ||
      !end ||
      distanceM(from, shape[0]) >= MISSED_STOP_M ||
      distanceM(to, end) >= MISSED_STOP_M
    )
      return null;
    if (
      mode === "pedestrian" &&
      options.wheelchair &&
      (!leg.maneuvers?.length || tripHasSteps(trip))
    )
      return null;
  }
  return trip.summary.time;
}

/**
 * One timed estimate for the comparison, without live traffic, alternatives or retries.
 * `nearby`: the selected route's stops on a road nearby, the later trips' too.
 */
export async function fetchDepartureDuration(
  waypoints: LngLat[],
  options: RouteOptions,
  time: number,
  signal: AbortSignal,
  nearby?: number[],
  waitsS?: number[],
): Promise<number | null> {
  const { trip } = await request(
    waypoints,
    "auto",
    options,
    false,
    "departure",
    withTimeout(signal, 5000),
    { time, arriveBy: false, ...(waitsS && { waitsS }) },
    [],
    true,
    false,
    { nearby },
  );
  const seconds = trip?.summary.time;
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/**
 * From this far on (straight line) the router needs a third of a second and more for a ride,
 * up to several on openwebmap.org (`SLOW_SEARCH_M`). Then the Bike tab's time comes with its whole
 * route, so opening the tab doesn't search again. Nearer, the search takes about 0.1 s and the
 * 3 to 15 kB more would be spent on every trip across town. Not for walks: with alternatives
 * their search takes up to four times as long, and the tab's time would wait for it.
 */
const WHOLE_RIDE_M = 20_000;

/** Keep the indices of missed stops with the time, including after a tab switch. */
export interface ModeTime {
  seconds: number;
  missed?: number[];
}

/** Travel time for one of the other mode tabs. The selected tab uses its full route. */
export async function fetchModeDuration(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
  when?: TransitTime,
  /** The tab that is open. */
  selected?: TravelMode,
): Promise<ModeTime | null> {
  // Beyond the router's limit for this mode it answers 400 anyway.
  const distanceM = lineLength(waypoints);
  if (distanceM > routeLimitM(mode, options)) return null;
  if (mode === "bicycle" && distanceM > FAR_RIDE_M) return null;
  const ask = (detail: "summary" | "alternates", signal?: AbortSignal) =>
    request(
      waypoints,
      mode,
      options,
      when?.time === undefined,
      detail,
      signal,
      when,
      [],
      true,
      true,
      {
        speculative: true,
      },
    );
  // A drive is found well before such a ride, so the larger answer doesn't compete with it.
  // A walk or train connection may still be on its way. On a slow connection the tab's time
  // would come a second later.
  const whole =
    mode === "bicycle" &&
    selected === "auto" &&
    distanceM >= WHOLE_RIDE_M &&
    !savesData() &&
    !slowConnection();
  const { trip } = whole
    ? await tabRide.ask(rideKey(waypoints, options), (signal) => ask("alternates", signal), signal)
    : await ask("summary", signal);
  if (!trip || !Number.isFinite(trip.summary.time)) return null;
  // Even a summary has each leg's line. Reuse its end points without decoding it again.
  const missed = trip.gapsM?.flatMap((gap, i) => (gap >= MISSED_STOP_M ? [i] : []));
  return { seconds: trip.summary.time, missed };
}

/**
 * Seconds for a trip through these points, the first and the last one of a route, on roads open now. Throws when there is no such way:
 * a time through a closure would need the note that says so.
 */
export async function tripTime(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  live: boolean,
  signal?: AbortSignal,
): Promise<number | null> {
  const result = await request(
    waypoints,
    mode,
    options,
    live,
    "summary",
    signal,
    undefined,
    [],
    true,
    false,
    { alongRoute: true },
  );
  return result.trip?.summary.time ?? null;
}

/** Router limit for one matrix request (scripts/data/valhalla-limits.sh). */
export const MAX_MATRIX_PAIRS = 100;

/**
 * Seconds from each source to each target; null where the router found no way. It misses some a
 * route finds, to and from the service areas of motorways above all. Detours start and end on
 * the route (possibly on a ferry) and leave part of this connection's share to routes (ADR 0030).
 */
export async function travelTimes(
  sources: LngLat[],
  targets: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  live: boolean,
  signal?: AbortSignal,
  detour = false,
): Promise<Array<Array<number | null>>> {
  const at = ([lon, lat]: LngLat) => ({ lon, lat, ...(!detour && stopSearch()) });
  const res = await fetch("/api/route/sources_to_targets", {
    method: "POST",
    headers: { "content-type": "application/json", ...(detour && { "x-owm-lane": "background" }) },
    body: JSON.stringify({
      sources: sources.map(at),
      targets: targets.map(at),
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, live),
    }),
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`travel times: HTTP ${res.status}`);
  type Point = { lon: number; lat: number };
  type Cell = {
    time?: number | null;
    begin_lon?: number;
    begin_lat?: number;
    end_lon?: number;
    end_lat?: number;
  };
  const data = (await res.json()) as {
    sources_to_targets: Cell[][];
    sources?: Point[];
    targets?: Point[];
  };
  const rows = data.sources_to_targets;
  if (detour) return rows.map((row) => row.map((cell) => cell.time ?? null));
  if (rows.length !== sources.length || rows.some((row) => row.length !== targets.length))
    throw new Error("Incomplete meeting matrix");
  // The driving matrix gives the actual road per pair. On foot and by bike it can give only
  // the road per pin. Don't count a trip to a distant road as reaching the meeting place.
  const reached = (pin: LngLat, lon?: number, lat?: number) =>
    lon != null && lat != null && distanceM(pin, [lon, lat]) < MISSED_STOP_M;
  return sources.map((from, i) =>
    targets.map((to, j) => {
      const cell = rows[i]?.[j];
      if (cell?.time == null || !Number.isFinite(cell.time) || cell.time < 0) return null;
      const start = data.sources?.[i];
      const end = data.targets?.[j];
      return reached(from, cell.begin_lon ?? start?.lon, cell.begin_lat ?? start?.lat) &&
        reached(to, cell.end_lon ?? end?.lon, cell.end_lat ?? end?.lat)
        ? cell.time
        : null;
    }),
  );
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
  const costing = costingFor(mode, options);
  async function ask(nearby: number[] = []) {
    const res = await fetch("/api/route/optimized_route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locations: waypoints.map(([lon, lat], i) => ({
          lon,
          lat,
          ...stopSearch(nearby.includes(i)),
        })),
        costing,
        costing_options: costingOptions(mode, options, true),
      }),
      signal: withTimeout(signal),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error_code?: number;
      trip?: { locations?: Array<{ original_index?: number }> };
    };
    return { res, data };
  }
  let { res, data } = await ask();
  if (data.error_code === 442 && mode === "auto" && costing !== "truck") {
    const nearby = await unreachableStops(waypoints, mode, options, false, signal, true);
    if (nearby) ({ res, data } = await ask(nearby));
  }
  const order = (data.trip?.locations ?? []).map((l) => l.original_index);
  if (
    !res.ok ||
    order.length !== waypoints.length ||
    order[0] !== 0 ||
    order.at(-1) !== waypoints.length - 1 ||
    order.some((i) => i === undefined || !waypoints[i]) ||
    new Set(order).size !== waypoints.length
  ) {
    throw new RoutingError(`optimisation failed: HTTP ${res.status}`, false);
  }
  return order as number[];
}
