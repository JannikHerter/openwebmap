import type { VehicleKind } from "../transit/motis.ts";
import type { CarFuel } from "./fuel.ts";
import { DEFAULT_HIKE_DIFFICULTY, type WalkType } from "./hiking.ts";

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
