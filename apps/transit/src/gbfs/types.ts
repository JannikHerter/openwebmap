// Types of the GBFS module: the public query API (Pickup, RentalInfo, …) and the normalised
// form of the parsed GBFS files. Names and semantics follow MOTIS' GBFS code
// (motis/src/gbfs, motis/include/motis/gbfs/data.h); deviations are noted where they happen.

import type { Credit } from "@openwebmap/shared/transit-attribution";

export type FormFactor =
  | "BICYCLE"
  | "CARGO_BICYCLE"
  | "CAR"
  | "MOPED"
  | "SCOOTER_STANDING"
  | "SCOOTER_SEATED"
  | "OTHER";

export type PropulsionType =
  | "HUMAN"
  | "ELECTRIC_ASSIST"
  | "ELECTRIC"
  | "COMBUSTION"
  | "COMBUSTION_DIESEL"
  | "HYBRID"
  | "PLUG_IN_HYBRID"
  | "HYDROGEN_FUEL_CELL";

/** NONE = free floating (GBFS "free_floating" and "hybrid"). */
export type ReturnConstraint = "NONE" | "ANY_STATION" | "ROUNDTRIP_STATION";

/** Where a rental starts: a free-floating vehicle (vehicle_status) or a station (station_status). */
export type PickupKind = "vehicle" | "station";

/** The MOTIS-shaped `rental` object of a leg, without from/toStationName (the caller adds those). */
export interface RentalInfo {
  providerId: string;
  providerGroupId: string;
  systemId: string;
  systemName: string;
  url?: string;
  rentalUriAndroid?: string;
  rentalUriIOS?: string;
  rentalUriWeb?: string;
  formFactor: FormFactor;
  propulsionType: PropulsionType;
  returnConstraint: ReturnConstraint;
}

/** Something a rental can start from. */
export interface Pickup {
  /** Our feed id from the feed list (MOTIS' providerId). */
  feedId: string;
  kind: PickupKind;
  lat: number;
  lon: number;
  /** "" when the feed has no vehicle types. */
  vehicleTypeId: string;
  formFactor: FormFactor;
  returnConstraint: ReturnConstraint;
  /** False when the return constraint is guessed (the vehicle type does not state one). */
  knownReturnConstraint: boolean;
  /** For kind "station" the station; for a vehicle parked at a station that station. */
  stationId?: string;
  stationName?: string;
  /** Current range of the vehicle if given, else the vehicle type's max range. */
  maxRangeMeters?: number;
  rental: RentalInfo;
  /** Great-circle distance from the query point. */
  distanceM: number;
}

export interface ReturnStation {
  feedId: string;
  stationId: string;
  name: string;
  lat: number;
  lon: number;
  distanceM: number;
}

export interface FeedStatus {
  feedId: string;
  systemName?: string;
  /** ISO time: the newest `last_updated` of the feed's files. */
  lastUpdate?: string;
  /** ISO time of its newest station or vehicle status with something in it. */
  liveAt?: string;
  /** Vehicles in vehicle_status / free_bike_status (0 when that file is stale). */
  vehicles: number;
  stations: number;
  zones: number;
  /**
   * The feed's station_status or vehicle status is older than allowed (MAX_STATUS_AGE_S):
   * its vehicles count as 0 and its stations are offered neither for pickups nor for returns.
   */
  stale?: true;
  /** A file with its rules hasn't been read yet: nothing of it is offered. */
  incomplete?: true;
  /** Nobody asked for a plan near it lately: its files are looked at a few times a day only. */
  idle?: true;
  error?: string;
}

/** One entry of the feed list file. */
export interface FeedConfig {
  id: string;
  url: string;
  /** Sent with every request to this feed: what its publisher asks for. */
  headers?: Record<string, string>;
  /** Whom to name for its data. */
  credit?: Credit;
  /** Where it is, a lower case ISO code. */
  country?: string;
  /** What the apps call it, where the feed only says its town. */
  name?: string;
  /** Its stations' num_docks_available is right: 0 means nothing can be returned there. */
  docks?: true;
  /** How often its publisher says the live files are made (s), where their ttl says something else. */
  everyS?: number;
  /** Bike systems with a checked system_id and individual station reports. */
  bikes?: {
    systemId: string;
    name: string;
    dublinRacks: boolean;
    freeBikes: boolean;
    hours?: { from: number; until: number; timeZone: string };
  };
}

// ---- normalised GBFS data (output of ./parse.ts) ----

export interface RentalUris {
  android?: string;
  ios?: string;
  web?: string;
}

export interface RentalApp {
  storeUri?: string;
  discoveryUri?: string;
}

export interface SystemInformation {
  /** "" when the feed does not give one (the feed id is used then). */
  systemId: string;
  name: string;
  shortName: string;
  operator: string;
  url: string;
  purchaseUrl: string;
  rentalApps: { android?: RentalApp; ios?: RentalApp };
}

export interface VehicleType {
  id: string;
  name: string;
  formFactor: FormFactor;
  propulsionType: PropulsionType;
  /** Undefined: the feed doesn't say (store.ts, returnRules). */
  returnConstraint?: ReturnConstraint;
  maxRangeMeters?: number;
}

/** Bounding box [minLon, minLat, maxLon, maxLat]. */
export type BBox = [number, number, number, number];

export interface Polygon {
  /** Rings (outer first, then holes) as flat [lon0, lat0, lon1, lat1, …], closed. */
  rings: Float64Array[];
  bbox: BBox;
}

export interface MultiPolygon {
  polygons: Polygon[];
  bbox: BBox;
}

export interface StationInformation {
  id: string;
  name: string;
  lat: number;
  lon: number;
  rentalUris?: RentalUris;
  /** Area in which vehicles may be returned to this station (GBFS station_area). */
  area?: MultiPolygon;
  isVirtual: boolean;
}

export interface StationStatus {
  /** ms since epoch. On systems with reliable station clocks, check this at query time too. */
  reportedAt?: number;
  id: string;
  /** num_vehicles_available (3.x) or num_bikes_available (1.x/2.x). */
  numVehiclesAvailable: number;
  /** vehicle_types_available; undefined when the feed has none. */
  vehicleTypesAvailable?: Array<{ vehicleTypeId: string; count: number }>;
  /** vehicle_docks_available; undefined when the feed has none. */
  vehicleDocksAvailable?: Array<{ vehicleTypeIds: string[]; count: number }>;
  /** num_docks_available, only of feeds where it can be believed (FeedConfig.docks). */
  numDocksAvailable?: number;
  isInstalled: boolean;
  isRenting: boolean;
  isReturning: boolean;
}

export interface VehicleStatus {
  reportedAt?: number;
  id: string;
  /** Undefined when the feed only gives a station_id (position = the station's). */
  lat?: number;
  lon?: number;
  /** "" when the feed doesn't give one. */
  vehicleTypeId: string;
  stationId?: string;
  /** The feed names a station it belongs to (home_station_id). */
  hasHome?: true;
  isReserved: boolean;
  isDisabled: boolean;
  rentalUris?: RentalUris;
  currentRangeMeters?: number;
}

export interface GeofencingRule {
  /** Empty: applies to all vehicle types. */
  vehicleTypeIds: string[];
  rideStartAllowed: boolean;
  rideEndAllowed: boolean;
  rideThroughAllowed: boolean;
  /** Undefined when the rule doesn't say. */
  stationParking?: boolean;
}

export interface GeofencingZone {
  name: string;
  geometry: MultiPolygon;
  rules: GeofencingRule[];
}

export interface GeofencingZones {
  zones: GeofencingZone[];
  globalRules: GeofencingRule[];
}

/** The envelope every GBFS file has. */
export interface GbfsFile<T> {
  /** ms since epoch */
  lastUpdated?: number;
  ttlS?: number;
  version?: string;
  data: T;
  /** Entries left out because they were invalid. */
  skipped: number;
}

export interface Discovery {
  /** File name → URL, e.g. "station_status" → "https://…" */
  feeds: Map<string, string>;
}

/** The parsed files of one feed (the latest good version of each). */
export interface ParsedFeed {
  /** A change of operator or terms disables even previously loaded files. */
  unverified?: boolean;
  checkedStations?: boolean;
  dublinRacks?: boolean;
  systemInformation?: SystemInformation;
  vehicleTypes?: VehicleType[];
  stationInformation?: StationInformation[];
  stationStatus?: StationStatus[];
  vehicleStatus?: VehicleStatus[];
  geofencingZones?: GeofencingZones;
  /** The files with rules that gbfs.json lists: without one of them the others can mislead. */
  rules?: string[];
  /** ms: newest last_updated of the files. */
  lastUpdated?: number;
  /** ms: how current station_status is (min of fetch time and its last_updated). */
  stationStatusAt?: number;
  /** ms: same for vehicle_status / free_bike_status. */
  vehicleStatusAt?: number;
}
