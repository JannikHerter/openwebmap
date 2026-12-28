// The GBFS data of all feeds, and the queries the router uses.
//
// The store keeps a feed's parsed files packed (packed.ts). A plan asks for the systems near its
// ends (near()): buildSystem() turns their files into immutable GbfsSystems with a grid index,
// and the plan gets a GbfsView of them, one consistent version of each for all its queries.
// Built systems stay, the least recently used ones go when they are too many. One that is
// there when the poller brings new files is rebuilt right away, so the systems plans use
// are always ready.
//
// What can be rented (MOTIS motis/src/gbfs/osr_mapping.cc map_stations / map_vehicles):
// - a station: installed, is_renting and vehicles available; one pickup per vehicle type with
//   a count > 0 in vehicle_types_available. Stations are not checked against geofencing
//   (MOTIS doesn't either).
// - a vehicle (vehicle_status / free_bike_status): not reserved, not disabled, a known vehicle
//   type, and ride start and ride through allowed by geofencing where it stands. Of the vehicles
//   parked at a station one per vehicle type is offered, and only where the station itself
//   doesn't offer that type already (many feeds list docked bikes in both files).
// Return constraint of a vehicle type without one in the feed, which is most feeds (returnRules):
// a feed with stations means that its vehicles go back to one, unless its geofencing says
// where they may stand outside (station_parking false). MOTIS lets every vehicle that is listed
// on its own end anywhere (get_vehicle_type): with docked bikes in that list, that is wrong.
// Vehicles with a home station, and cars at stations, are taken to go back where they were.
// Stations accept returns when is_returning (and installed) and, if the station lists
// vehicle_docks_available, that list has free docks for the vehicle type. A feed without
// station_status accepts returns at all stations (MOTIS); when its station_status is stale,
// no station is offered, neither for pickups nor for returns. A station without a free dock takes
// none, where the feed's numbers can be believed (FeedConfig.docks).
// A system is only offered once every file with rules that its gbfs.json lists was read: without
// its zones or stations, its vehicles would seem to be allowed to stay anywhere.

import { setTimeout as delay, setImmediate } from "node:timers/promises";
import { distanceLonLatM, EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { Limiter } from "../valhalla.ts";
import { bboxContains, endAllowed, Geofence, multiPolygonContains } from "./geofence.ts";
import {
  type Area,
  areaTouches,
  DROP_EVERY_S,
  type FeedTimes,
  type FeedUpdate,
  MAX_STATUS_AGE_S,
  PARTS,
  type PackedPart,
  type Part,
  unpack,
} from "./packed.ts";
import type {
  BBox,
  FeedStatus,
  FormFactor,
  ParsedFeed,
  Pickup,
  PickupKind,
  RentalApp,
  RentalInfo,
  RentalUris,
  ReturnConstraint,
  ReturnStation,
  StationInformation,
  StationStatus,
  VehicleStatus,
  VehicleType,
} from "./types.ts";

/** Feeds without vehicle types: everything is a human-powered bicycle (like MOTIS). */
const DEFAULT_TYPE: VehicleType = {
  id: "",
  name: "",
  formFactor: "BICYCLE",
  propulsionType: "HUMAN",
};

const CELL_DEG = 0.01; // ≈1.1 km north–south
const RAD = Math.PI / 180;
/** Grid cell entries of all station areas of a feed; areas beyond are checked linearly. */
const MAX_AREA_CELL_ENTRIES = 200_000;
/** GbfsStoreOptions.maxWaitMs */
const MAX_WAIT_MS = 4000;
/** Feeds without a recent look at them may have vehicles this much further away. */
const COLD_MARGIN_DEG = 0.05;
/**
 * Unpacked size of the files whose systems stay built; as objects they are about twice that. Oslo's
 * five systems alone have 14 MB: with 16 MB each city pushed the last one's systems out.
 */
const MAX_BUILT_BYTES = 32e6;
/** Building a system lets other requests through after this long. */
const SLICE_MS = 5;
/** Stations or vehicles between two looks at the clock. */
const STEP = 64;

function cellKey(row: number, col: number): number {
  return (row + 20_000) * 100_000 + (col + 40_000);
}

/**
 * Half the height and width in degrees of the lat/lon box around a circle of radiusM, for the
 * haversine distance of distanceLonLatM (exact on the sphere, plus a hair against rounding). A
 * circle around a pole covers all longitudes (dLon 360).
 */
export function circleBox(lat: number, radiusM: number): { dLat: number; dLon: number } {
  const delta = Math.min(Math.PI, Math.max(0, radiusM) / EARTH_RADIUS_M);
  const dLat = delta / RAD + 1e-9;
  const x = Math.sin(Math.min(delta, Math.PI / 2)) / Math.cos(Math.min(90, Math.abs(lat)) * RAD);
  const dLon = !(x < 1) || delta >= Math.PI / 2 ? 360 : Math.asin(x) / RAD + 1e-9;
  return { dLat, dLon };
}

/** Points in a regular lat/lon grid; radius queries visit only the overlapping cells. */
class PointGrid<T> {
  private readonly cells = new Map<number, T[]>();
  size = 0;

  add(lat: number, lon: number, item: T): void {
    const k = cellKey(Math.floor(lat / CELL_DEG), Math.floor(lon / CELL_DEG));
    const list = this.cells.get(k);
    if (list) list.push(item);
    else this.cells.set(k, [item]);
    this.size++;
  }

  /** Calls fn for every item in the cells overlapping the circle's bounding box. */
  candidates(lat: number, lon: number, radiusM: number, fn: (item: T) => void): void {
    if (this.size === 0) return;
    const { dLat, dLon } = circleBox(lat, radiusM);
    const r0 = Math.floor((lat - dLat) / CELL_DEG);
    const r1 = Math.floor((lat + dLat) / CELL_DEG);
    const c0 = Math.floor((lon - dLon) / CELL_DEG);
    const c1 = Math.floor((lon + dLon) / CELL_DEG);
    // a huge circle: visiting every list is cheaper than looking up (mostly empty) cells
    if (dLon >= 180 || (r1 - r0 + 1) * (c1 - c0 + 1) > this.cells.size) {
      for (const list of this.cells.values()) for (const item of list) fn(item);
      return;
    }
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.cells.get(cellKey(r, c));
        if (list) for (const item of list) fn(item);
      }
    }
  }
}

/** Items with a bounding box, in every grid cell the box overlaps (up to a budget). */
class BBoxGrid {
  private readonly cells = new Map<number, number[]>();
  /** Items beyond the budget, checked for every point. */
  private readonly overflow: number[] = [];
  private entries = 0;

  add(b: BBox, item: number): void {
    const r0 = Math.floor(b[1] / CELL_DEG);
    const r1 = Math.floor(b[3] / CELL_DEG);
    const c0 = Math.floor(b[0] / CELL_DEG);
    const c1 = Math.floor(b[2] / CELL_DEG);
    const n = (r1 - r0 + 1) * (c1 - c0 + 1);
    if (!(n > 0)) return;
    if (this.entries + n > MAX_AREA_CELL_ENTRIES) {
      if (this.overflow.at(-1) !== item) this.overflow.push(item);
      return;
    }
    this.entries += n;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = cellKey(r, c);
        const list = this.cells.get(k);
        if (!list) this.cells.set(k, [item]);
        else if (list.at(-1) !== item) list.push(item);
      }
    }
  }

  /** Calls fn for the items whose box may contain the point; stops when fn returns true. */
  some(lat: number, lon: number, fn: (item: number) => boolean): boolean {
    const list = this.cells.get(cellKey(Math.floor(lat / CELL_DEG), Math.floor(lon / CELL_DEG)));
    if (list) for (const i of list) if (fn(i)) return true;
    for (const i of this.overflow) if (fn(i)) return true;
    return false;
  }
}

interface PickupEntry {
  kind: PickupKind;
  lat: number;
  lon: number;
  type: VehicleType;
  rc: ReturnConstraint;
  /** The station offers this type too: only used while the station status is too old. */
  docked?: boolean;
  /** The station (kind "station", or the station a vehicle is parked at); -1 if none. */
  station: number;
  vehicle?: VehicleStatus;
  /** Whether a free-standing vehicle can be rented where it is, checked on first use. */
  allowed?: boolean;
  /** The pickup without distanceM, built on first use (without / with rental app fallback). */
  base?: Readonly<Omit<Pickup, "distanceM">>;
  baseWithApps?: Readonly<Omit<Pickup, "distanceM">>;
}

export interface SystemMeta {
  feedId: string;
  systemId: string;
  systemName: string;
  /** MOTIS: the system name without commas, unless configured. */
  groupId: string;
  url: string;
  rentalApps: { android?: RentalApp; ios?: RentalApp };
}

/** One feed, ready for queries. Immutable once built. */
export interface GbfsSystem {
  meta: SystemMeta;
  types: Map<string, VehicleType>;
  stations: StationInformation[];
  /** Station status by station index (undefined: no status for that station). */
  status: Array<StationStatus | undefined>;
  /** Free docks per vehicle type, for stations with resolvable vehicle_docks_available. */
  docks: Map<number, Map<string, number>>;
  vehiclePickups: PointGrid<PickupEntry>;
  stationPickups: PointGrid<PickupEntry>;
  stationGrid: PointGrid<number>;
  /** Stations with a station_area, in the cells their polygons' bboxes overlap. */
  areaGrid: BBoxGrid;
  geofence: Geofence;
  /** Where each vehicle type may be left. */
  returns: (type: VehicleType) => ReturnRule;
  vehicleCount: number;
  /** Bounding box of all stations and vehicles (pickups and returns lie inside). */
  bbox: BBox;
  times: FeedTimes;
}

function extend(b: BBox, lat: number, lon: number): void {
  if (lon < b[0]) b[0] = lon;
  if (lat < b[1]) b[1] = lat;
  if (lon > b[2]) b[2] = lon;
  if (lat > b[3]) b[3] = lat;
}

export function resolveType(sys: Pick<GbfsSystem, "types">, id: string): VehicleType | undefined {
  return sys.types.get(id) ?? (id === "" ? DEFAULT_TYPE : undefined);
}

export interface ReturnRule {
  rc: ReturnConstraint;
  /** The feed states it. */
  known: boolean;
  /** Outside all geofencing zones it goes back to a station. */
  stationParking: boolean;
}

/** Where the vehicles of a type may be left; see the top of this file for feeds that don't say. */
function returnRules(feed: ParsedFeed, geofence: Geofence): GbfsSystem["returns"] {
  const homeTypes = new Set<string>();
  for (const v of feed.vehicleStatus ?? []) if (v.hasHome) homeTypes.add(v.vehicleTypeId);
  const rule = (type: VehicleType): ReturnRule => {
    if (feed.dublinRacks) return { rc: "ANY_STATION", known: true, stationParking: true };
    if (type.returnConstraint) {
      const rc = type.returnConstraint;
      return { rc, known: true, stationParking: rc !== "NONE" };
    }
    // Without stations it may stay anywhere. An empty list of them can also be a mistake: then only
    // if the feed says itself that rides may end outside of its zones.
    const anywhere = feed.geofencingZones?.globalRules.some(
      (r) => r.rideEndAllowed && (!r.vehicleTypeIds.length || r.vehicleTypeIds.includes(type.id)),
    );
    if (!feed.stationInformation || (!feed.stationInformation.length && anywhere))
      return { rc: "NONE", known: false, stationParking: false };
    const rc =
      homeTypes.has(type.id) || type.formFactor === "CAR"
        ? "ROUNDTRIP_STATION"
        : geofence.freeParking(type.id)
          ? "NONE"
          : "ANY_STATION";
    return { rc, known: false, stationParking: true };
  };
  const rules = new Map<string, ReturnRule>();
  return (type) => {
    let r = rules.get(type.id);
    if (!r) {
      r = rule(type);
      rules.set(type.id, r);
    }
    return r;
  };
}

function startAllowed(geofence: Geofence, e: PickupEntry): boolean {
  const r = geofence.at(e.lat, e.lon, e.type.id, false);
  return r.rideStartAllowed && r.rideThroughAllowed;
}

/** Turns the parsed files of a feed into a queryable system. */
export function buildSystem(feedId: string, feed: ParsedFeed): GbfsSystem {
  const steps = buildSteps(feedId, feed, new Geofence(feed.geofencingZones));
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** buildSystem in steps of well below a millisecond (a large system takes ~50 ms). */
function* buildSteps(
  feedId: string,
  feed: ParsedFeed,
  geofence: Geofence,
): Generator<undefined, GbfsSystem> {
  const si = feed.systemInformation;
  const systemName = si?.name || feedId;
  const meta: SystemMeta = {
    feedId,
    systemId: si?.systemId || feedId,
    systemName,
    groupId: systemName.replaceAll(",", ""),
    url: si?.url ?? "",
    rentalApps: si?.rentalApps ?? {},
  };
  const types = new Map<string, VehicleType>();
  for (const t of feed.vehicleTypes ?? []) types.set(t.id, t);
  const returns = returnRules(feed, geofence);
  const typeOf = (id: string) => types.get(id) ?? (id === "" ? DEFAULT_TYPE : undefined);

  const stations = feed.stationInformation ?? [];
  const stationIdx = new Map<string, number>();
  for (const [i, s] of stations.entries()) stationIdx.set(s.id, i);
  const status: Array<StationStatus | undefined> = new Array(stations.length);
  for (const s of feed.stationStatus ?? []) {
    const i = stationIdx.get(s.id);
    if (i !== undefined) status[i] = s;
  }

  const bbox: BBox = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  const stationGrid = new PointGrid<number>();
  const stationPickups = new PointGrid<PickupEntry>();
  const docks = new Map<number, Map<string, number>>();
  const areaGrid = new BBoxGrid();
  /** Station and vehicle type of the station pickups. */
  const offered = new Set<string>();

  for (const [i, st] of stations.entries()) {
    if (i % STEP === 0) yield;
    extend(bbox, st.lat, st.lon);
    if (st.area) {
      const [x0, y0, x1, y1] = st.area.bbox;
      for (const p of st.area.polygons) areaGrid.add(p.bbox, i);
      extend(bbox, y0, x0);
      extend(bbox, y1, x1);
    }
    stationGrid.add(st.lat, st.lon, i);
    const s = status[i];
    if (!s) continue;
    if (s.vehicleDocksAvailable) {
      const m = new Map<string, number>();
      for (const d of s.vehicleDocksAvailable) {
        for (const id of d.vehicleTypeIds) if (typeOf(id)) m.set(id, d.count);
      }
      if (m.size > 0) docks.set(i, m);
    }
    if (!s.isInstalled || !s.isRenting || s.numVehiclesAvailable <= 0) continue;
    let available: VehicleType[];
    if (s.vehicleTypesAvailable) {
      const resolved = s.vehicleTypesAvailable.filter((a) => typeOf(a.vehicleTypeId));
      // All listed types unknown: MOTIS then offers the station for every product.
      if (feed.checkedStations && !resolved.length) continue;
      available =
        resolved.length > 0
          ? resolved.filter((a) => a.count > 0).map((a) => typeOf(a.vehicleTypeId) as VehicleType)
          : types.size > 0
            ? [...types.values()]
            : [DEFAULT_TYPE];
    } else {
      // Deviation: MOTIS always takes the default bicycle type here; a feed with exactly
      // one vehicle type (e.g. car sharing without vehicle_types_available) means that one.
      available = types.size === 1 ? [...types.values()] : [DEFAULT_TYPE];
    }
    const seen = new Set<string>();
    for (const type of available) {
      if (seen.has(type.id)) continue;
      seen.add(type.id);
      offered.add(`${i}|${type.id}`);
      stationPickups.add(st.lat, st.lon, {
        kind: "station",
        lat: st.lat,
        lon: st.lon,
        type,
        rc: returns(type).rc,
        station: i,
      });
    }
  }

  // (some feeds don't say that a bike is docked, it only stands exactly where a station is)
  const place = (p: { lat?: number; lon?: number }) => `${p.lat},${p.lon}`;
  const stationAt = new Map<string, number>();
  for (const [i, s] of stations.entries()) stationAt.set(place(s), i);

  const vehiclePickups = new PointGrid<PickupEntry>();
  const atStation = new Map<string, PickupEntry>();
  for (const [n, v] of (feed.vehicleStatus ?? []).entries()) {
    if (n % STEP === 0) yield;
    const si = feed.dublinRacks
      ? undefined
      : v.stationId !== undefined
        ? stationIdx.get(v.stationId)
        : stationAt.get(place(v));
    const st = si !== undefined ? stations[si] : undefined;
    const lat = v.lat ?? st?.lat;
    const lon = v.lon ?? st?.lon;
    if (lat === undefined || lon === undefined) continue;
    extend(bbox, lat, lon);
    if (v.isReserved || v.isDisabled) continue;
    const type = typeOf(v.vehicleTypeId);
    if (!type) continue;
    const entry: PickupEntry = {
      kind: "vehicle",
      lat,
      lon,
      type,
      rc: returns(type).rc,
      station: si ?? -1,
      vehicle: v,
    };
    if (si !== undefined) {
      if (!startAllowed(geofence, entry)) continue;
      entry.allowed = true;
      // one per type and station is enough for routing; keep the one with the most range
      const key = `${si}|${type.id}`;
      entry.docked = offered.has(key);
      const prev = atStation.get(key);
      if (prev) {
        if ((v.currentRangeMeters ?? 0) > (prev.vehicle?.currentRangeMeters ?? 0)) {
          Object.assign(prev, entry);
        }
        continue;
      }
      atStation.set(key, entry);
    }
    vehiclePickups.add(lat, lon, entry);
  }

  return {
    meta,
    types,
    stations,
    status,
    docks,
    vehiclePickups,
    stationPickups,
    stationGrid,
    areaGrid,
    geofence,
    returns,
    vehicleCount: feed.vehicleStatus?.length ?? 0,
    bbox,
    times: feed,
  };
}

export interface GbfsStoreOptions {
  /** ms since epoch; default Date.now */
  now?: () => number;
  /**
   * When a vehicle/station has no rental_uris, use the system's rental_apps store URIs
   * (MOTIS doesn't; default false).
   */
  rentalAppFallback?: boolean;
  /** Bound on the built systems, by the unpacked size of their files. */
  maxBuiltBytes?: number;
  /** How long a plan waits for feeds nobody asked for lately; then it takes what is there. */
  maxWaitMs?: number;
}

export interface PickupQueryOptions {
  formFactors?: FormFactor[];
  feedIds?: string[];
}

/** Whether a feed's status is recent enough to use. What isn't goes with the next dropOld(). */
class StatusAge {
  private readonly now: () => number;

  constructor(opts: GbfsStoreOptions) {
    this.now = opts.now ?? Date.now;
  }

  reportFresh(at: number | undefined): boolean {
    return at !== undefined && at <= this.now() + 60_000 && this.fresh(at);
  }

  private fresh(at: number | undefined): boolean {
    return at !== undefined && this.now() - at <= (MAX_STATUS_AGE_S - DROP_EVERY_S) * 1000;
  }

  stationsFresh(t: FeedTimes): boolean {
    return this.fresh(t.stationStatusAt);
  }

  vehiclesFresh(t: FeedTimes): boolean {
    return this.fresh(t.vehicleStatusAt);
  }

  /** Station/vehicle status was loaded but is too old to use. */
  stale(t: FeedTimes): boolean {
    return (
      (t.stationStatusAt !== undefined && !this.stationsFresh(t)) ||
      (t.vehicleStatusAt !== undefined && !this.vehiclesFresh(t))
    );
  }
}

/** The systems near a plan's ends, as they were when it began. */
export class GbfsView {
  private readonly systems = new Map<string, GbfsSystem>();
  private readonly age: StatusAge;
  private readonly rentalAppFallback: boolean;

  constructor(systems: Iterable<GbfsSystem>, opts: GbfsStoreOptions = {}) {
    for (const s of systems) this.systems.set(s.meta.feedId, s);
    this.age = new StatusAge(opts);
    this.rentalAppFallback = opts.rentalAppFallback ?? false;
  }

  /** The pickup of an entry without distanceM; built once, frozen (shared between queries). */
  private base(sys: GbfsSystem, e: PickupEntry): Readonly<Omit<Pickup, "distanceM">> {
    const cached = this.rentalAppFallback ? e.baseWithApps : e.base;
    if (cached) return cached;
    const st = e.station >= 0 ? sys.stations[e.station] : undefined;
    const uris: RentalUris | undefined =
      e.kind === "station" ? st?.rentalUris : e.vehicle?.rentalUris;
    const apps = this.rentalAppFallback ? sys.meta.rentalApps : {};
    const android = uris?.android ?? apps.android?.storeUri;
    const ios = uris?.ios ?? apps.ios?.storeUri;
    const web = uris?.web;
    const rental: RentalInfo = {
      providerId: sys.meta.feedId,
      providerGroupId: sys.meta.groupId,
      systemId: sys.meta.systemId,
      systemName: sys.meta.systemName,
      url: sys.meta.url,
    } as RentalInfo;
    if (android) rental.rentalUriAndroid = android;
    if (ios) rental.rentalUriIOS = ios;
    if (web) rental.rentalUriWeb = web;
    rental.formFactor = e.type.formFactor;
    rental.propulsionType = e.type.propulsionType;
    rental.returnConstraint = e.rc;
    const p = {
      feedId: sys.meta.feedId,
      kind: e.kind,
      lat: e.lat,
      lon: e.lon,
      vehicleTypeId: e.type.id,
      formFactor: e.type.formFactor,
      returnConstraint: e.rc,
      knownReturnConstraint: sys.returns(e.type).known,
    } as Omit<Pickup, "distanceM">;
    if (st) {
      p.stationId = st.id;
      p.stationName = st.name;
    }
    const range = e.vehicle?.currentRangeMeters ?? e.type.maxRangeMeters;
    if (range !== undefined) p.maxRangeMeters = range;
    p.rental = Object.freeze(rental);
    const frozen = Object.freeze(p);
    if (this.rentalAppFallback) e.baseWithApps = frozen;
    else e.base = frozen;
    return frozen;
  }

  private overlaps(sys: GbfsSystem, lat: number, lon: number, radiusM: number): boolean {
    const { dLat, dLon } = circleBox(lat, radiusM);
    const b = sys.bbox;
    return !(lon + dLon < b[0] || lon - dLon > b[2] || lat + dLat < b[1] || lat - dLat > b[3]);
  }

  /** Things to rent within radiusM, nearest first. */
  pickupsNear(lat: number, lon: number, radiusM: number, opts: PickupQueryOptions = {}): Pickup[] {
    const out: Pickup[] = [];
    const ff = opts.formFactors ? new Set(opts.formFactors) : undefined;
    const feeds = opts.feedIds ?? this.systems.keys();
    for (const feedId of feeds) {
      const sys = this.systems.get(feedId);
      if (!sys || !this.overlaps(sys, lat, lon, radiusM)) continue;
      const stationsFresh = this.age.stationsFresh(sys.times);
      const visit = (e: PickupEntry) => {
        if (e.docked && stationsFresh) return;
        if (ff && !ff.has(e.type.formFactor)) return;
        const d = distanceLonLatM(lon, lat, e.lon, e.lat);
        if (!(d <= radiusM)) return; // also NaN
        if (sys.times.checkedStations) {
          if (e.kind === "station" && !this.age.reportFresh(sys.status[e.station]?.reportedAt))
            return;
          if (e.vehicle?.reportedAt !== undefined && !this.age.reportFresh(e.vehicle.reportedAt))
            return;
        }
        if (e.kind === "vehicle" || sys.times.checkedStations) {
          e.allowed ??= startAllowed(sys.geofence, e);
          if (!e.allowed) return;
        }
        out.push({ ...this.base(sys, e), distanceM: d });
      };
      if (stationsFresh) sys.stationPickups.candidates(lat, lon, radiusM, visit);
      if (this.age.vehiclesFresh(sys.times))
        sys.vehiclePickups.candidates(lat, lon, radiusM, visit);
    }
    return out.sort((a, b) => a.distanceM - b.distanceM);
  }

  private returnable(sys: GbfsSystem, i: number, vehicleTypeId: string): boolean {
    // no station_status at all: every station accepts returns; a stale one: none does
    if (sys.times.stationStatusAt !== undefined && !this.age.stationsFresh(sys.times)) return false;
    if (sys.times.dublinRacks) {
      const rack = sys.stations[i];
      return !!rack && sys.geofence.permitsRack(rack.lat, rack.lon, vehicleTypeId);
    }
    const s = sys.status[i];
    if (sys.times.checkedStations) {
      const station = sys.stations[i];
      if (!station || !this.age.reportFresh(s?.reportedAt)) return false;
      const r = sys.geofence.at(station.lat, station.lon, vehicleTypeId, true);
      if (!r.rideThroughAllowed || !r.rideEndAllowed) return false;
    }
    if (s && (!s.isInstalled || !s.isReturning)) return false;
    const d = s ? sys.docks.get(i) : undefined;
    return d ? (d.get(vehicleTypeId) ?? 0) > 0 : s?.numDocksAvailable !== 0;
  }

  /** Stations of a feed that accept returns of the vehicle type, nearest first. */
  returnStationsNear(
    feedId: string,
    vehicleTypeId: string,
    lat: number,
    lon: number,
    radiusM: number,
  ): ReturnStation[] {
    const sys = this.systems.get(feedId);
    if (!sys || !resolveType(sys, vehicleTypeId) || !this.overlaps(sys, lat, lon, radiusM)) {
      return [];
    }
    const out: ReturnStation[] = [];
    sys.stationGrid.candidates(lat, lon, radiusM, (i) => {
      const st = sys.stations[i] as StationInformation;
      const d = distanceLonLatM(lon, lat, st.lon, st.lat);
      if (!(d <= radiusM) || !this.returnable(sys, i, vehicleTypeId)) return;
      out.push({ feedId, stationId: st.id, name: st.name, lat: st.lat, lon: st.lon, distanceM: d });
    });
    return out.sort((a, b) => a.distanceM - b.distanceM);
  }

  /**
   * A free-floating ride end (not at a station's point) is allowed here: geofencing allows
   * ride end without station parking, or the point lies in the station_area of a station
   * that accepts the return.
   */
  canEndRide(feedId: string, vehicleTypeId: string, lat: number, lon: number): boolean {
    const sys = this.systems.get(feedId);
    const type = sys && resolveType(sys, vehicleTypeId);
    if (!sys || !type || sys.times.checkedStations) return false;
    const { stationParking } = sys.returns(type);
    if (endAllowed(sys.geofence.at(lat, lon, type.id, stationParking))) return true;
    return sys.areaGrid.some(lat, lon, (i) => {
      const st = sys.stations[i] as StationInformation;
      return (
        st.area !== undefined &&
        bboxContains(st.area.bbox, lat, lon) &&
        multiPolygonContains(st.area, lat, lon) &&
        this.returnable(sys, i, type.id)
      );
    });
  }

  /** Vehicle types with the same key get the same answer from `canEndRide` everywhere. */
  endRulesKey(feedId: string, vehicleTypeId: string): string {
    const sys = this.systems.get(feedId);
    const type = sys && resolveType(sys, vehicleTypeId);
    if (!sys || !type) return `${feedId}\u0000`;
    // (free docks are counted per type)
    const docks = sys.docks.size ? type.id : "";
    const { stationParking } = sys.returns(type);
    return JSON.stringify([feedId, stationParking, sys.geofence.rulesKey(type.id), docks]);
  }

  rideThroughAllowed(feedId: string, vehicleTypeId: string, lat: number, lon: number): boolean {
    const sys = this.systems.get(feedId);
    const type = sys && resolveType(sys, vehicleTypeId);
    if (!sys || !type) return false;
    return sys.geofence.rideThroughAllowed(lat, lon, type.id);
  }
}

/** A place systems are needed around. */
export interface Circle {
  lat: number;
  lon: number;
  radiusM: number;
  /** Only the systems with cars. */
  cars?: true;
}

/** A feed as the poller left it. A new poll replaces the object. */
interface Feed {
  parts: Partial<Record<Part, PackedPart>>;
  times: FeedTimes;
  /** The cells of ~5 km with vehicles at the last look: they stay when dropOld() deletes the vehicles. */
  vehicleArea?: Area | undefined;
  /** When the feed last had news of any vehicles or stations (ms). */
  liveAt?: number | undefined;
}

/** Whether every file with rules that the feed lists was read (a status that got too old was). */
const complete = ({ parts, times }: Feed): boolean =>
  !times.unverified &&
  (times.rules ?? []).every(
    (p) => parts[p as Part] || (p === "stationStatus" && times.stationStatusAt !== undefined),
  );

/** When the numbers of a feed are from that has any; the empty lists of a dead one are no news. */
function newsAt({ parts, times }: Feed): number | undefined {
  const at = [
    ...(parts.vehicleStatus?.count ? [times.vehicleStatusAt] : []),
    ...(parts.stationInformation?.count && parts.stationStatus?.count
      ? [times.stationStatusAt]
      : []),
  ].filter((t) => t !== undefined);
  return at.length ? Math.max(...at) : undefined;
}

interface Built {
  from: Feed;
  /** The unpacked files: those that a poll didn't change are used again. */
  parsed: ParsedFeed;
  sys: GbfsSystem;
  bytes: number;
}

export class GbfsStore {
  private readonly feeds = new Map<string, Feed>();
  private readonly errors = new Map<string, string>();
  /** In feed-list order (status() lists feeds without data too). */
  private readonly feedIds = new Set<string>();
  /** Built systems, the least recently used first. */
  private readonly built = new Map<string, Built>();
  private builtBytes = 0;
  private readonly building = new Map<string, Promise<GbfsSystem | undefined>>();
  /** One system is built at a time: together their slices would hold up everything else. */
  private readonly turn = new Limiter(1);
  private readonly opts: GbfsStoreOptions;
  private readonly age: StatusAge;
  /** Asks the poller for feeds (pollOnDemand()). */
  private want: ((feedIds: string[]) => Promise<void>) | undefined;
  private hotMs = 0;
  /** Feeds the poller keeps up to date, until when (ms). */
  private readonly hot = new Map<string, number>();
  /** Feeds a plan gave up waiting for: the next ones don't wait until they have answered. */
  private readonly late = new Set<string>();

  constructor(opts: GbfsStoreOptions = {}) {
    this.opts = opts;
    this.age = new StatusAge(opts);
  }

  registerFeeds(ids: string[]): void {
    for (const id of ids) this.feedIds.add(id);
  }

  /** Takes in the files of a feed that changed, all at once. */
  update(feedId: string, { parts, times }: FeedUpdate): void {
    this.registerFeeds([feedId]);
    const old = this.feeds.get(feedId);
    const next: Feed = { parts: { ...old?.parts }, times };
    for (const part of PARTS) {
      const p = parts[part];
      if (p) next.parts[part] = p;
      else if (p === null) delete next.parts[part];
    }
    next.vehicleArea = next.parts.vehicleStatus?.area;
    if (times.vehicleStatusAt !== undefined) next.vehicleArea ??= old?.vehicleArea;
    next.liveAt = newsAt(next) ?? old?.liveAt;
    this.feeds.set(feedId, next);
    // plans use this system: have it ready again before the next one asks
    if (this.built.has(feedId)) void this.build(feedId);
  }

  /**
   * Deletes the stations' and vehicles' status that is too old, packed and built. Called every
   * DROP_EVERY_S (polling.ts). That is every feed nobody plans near any more, and one whose
   * publisher doesn't answer or whose file is old.
   */
  dropOld(): void {
    for (const [feedId, feed] of this.feeds) {
      const { parts, times } = feed;
      const kept = { ...parts };
      if (!this.age.stationsFresh(times)) delete kept.stationStatus;
      if (!this.age.vehiclesFresh(times)) delete kept.vehicleStatus;
      if (kept.stationStatus === parts.stationStatus && kept.vehicleStatus === parts.vehicleStatus)
        continue;
      this.feeds.set(feedId, { ...feed, parts: kept });
      const built = this.built.get(feedId);
      if (!built) continue;
      this.built.delete(feedId);
      this.builtBytes -= built.bytes;
    }
  }

  setError(feedId: string, error: string | undefined): void {
    this.registerFeeds([feedId]);
    if (error) this.errors.set(feedId, error);
    else this.errors.delete(feedId);
  }

  /**
   * The poller only keeps feeds up to date that `want` named in the last hotS seconds. Its
   * promise resolves when the feeds' files are there.
   */
  pollOnDemand(want: (feedIds: string[]) => Promise<void>, hotS: number): void {
    this.want = want;
    this.hotMs = hotS * 1000;
  }

  private isHot(feedId: string): boolean {
    return !this.want || (this.hot.get(feedId) ?? 0) > (this.opts.now ?? Date.now)();
  }

  /**
   * Has the poller look at the systems near the circles, and waits for those it didn't keep up to
   * date (MAX_WAIT_MS at most). Before near(), and before the plan takes a place that others wait for.
   */
  async freshen(circles: Circle[], feeds = EVERY_FEED): Promise<void> {
    const feedIds = this.touching(circles, (id) => (this.isHot(id) ? 0 : COLD_MARGIN_DEG)).filter(
      feeds,
    );
    if (!this.want || !feedIds.length) return;
    const until = (this.opts.now ?? Date.now)() + this.hotMs;
    const cold = feedIds.filter((id) => !this.isHot(id) && !this.late.has(id));
    const asked = (ids: string[]) =>
      this.want?.(ids).then(() => {
        for (const id of ids) {
          this.hot.set(id, until);
          this.late.delete(id);
        }
      });
    // (apart: a publisher that hangs doesn't make a plan wait that only needs the others)
    const warm = feedIds.filter((id) => !cold.includes(id));
    if (warm.length) void asked(warm);
    if (!cold.length) return;
    const stop = new AbortController();
    const inTime = await Promise.race([
      Promise.all(cold.map((id) => asked([id]))).then(() => true),
      delay(this.opts.maxWaitMs ?? MAX_WAIT_MS, false, { signal: stop.signal }).catch(() => false),
    ]);
    stop.abort();
    if (!inTime) for (const id of cold) if (!this.isHot(id)) this.late.add(id);
  }

  /** The feeds with stations or vehicles in one of the circles. */
  private touching(circles: Circle[], margin: (feedId: string) => number): string[] {
    const boxes = circles.map(({ lat, lon, radiusM, cars }) => {
      const { dLat, dLon } = circleBox(lat, radiusM);
      return { box: [lon - dLon, lat - dLat, lon + dLon, lat + dLat] as const, cars };
    });
    return [...this.feedIds].filter((id) => {
      const feed = this.feeds.get(id);
      if (!feed) return false;
      const { parts, vehicleArea } = feed;
      const m = margin(id);
      const areas = [parts.stationInformation?.area, vehicleArea];
      return boxes.some(
        ({ box: [x0, y0, x1, y1], cars }) =>
          (!cars || parts.vehicleTypes?.cars) &&
          areas.some((a) => a && areaTouches(a, [x0 - m, y0 - m, x1 + m, y1 + m])),
      );
    });
  }

  /** The systems with stations or vehicles in one of the circles, ready for queries. */
  async near(circles: Circle[], feeds = EVERY_FEED): Promise<GbfsView> {
    const systems = this.touching(circles, () => 0)
      .filter(feeds)
      .filter((id) => complete(this.feeds.get(id) as Feed))
      .map((id) => this.system(id));
    return new GbfsView(
      (await Promise.all(systems)).filter((s) => s !== undefined),
      this.opts,
    );
  }

  /** A system as of the latest poll. */
  private system(feedId: string): GbfsSystem | Promise<GbfsSystem | undefined> {
    const b = this.built.get(feedId);
    if (b) {
      this.built.delete(feedId);
      this.built.set(feedId, b);
      if (!this.building.has(feedId)) return b.sys;
    }
    return this.build(feedId);
  }

  private build(feedId: string): Promise<GbfsSystem | undefined> {
    let job = this.building.get(feedId);
    if (!job) {
      job = this.turn
        .run(() => this.buildNow(feedId))
        .catch((e) => {
          console.error(`${new Date().toISOString()} [gbfs] ${feedId}: build:`, e);
          return undefined;
        })
        .finally(() => this.building.delete(feedId));
      this.building.set(feedId, job);
    }
    return job;
  }

  private async buildNow(feedId: string): Promise<GbfsSystem> {
    let since = performance.now();
    const pause = async () => {
      if (performance.now() - since < SLICE_MS) return;
      await setImmediate();
      since = performance.now();
    };
    for (;;) {
      const from = this.feeds.get(feedId) as Feed;
      const old = this.built.get(feedId);
      const parsed: Record<string, unknown> = { ...from.times };
      let bytes = 0;
      let same = !!old;
      for (const part of PARTS) {
        const p = from.parts[part];
        const kept = old?.from.parts[part] === p;
        same &&= kept;
        if (!p) continue;
        bytes += p.rawBytes;
        parsed[part] = kept ? old?.parsed[part] : await unpack(part, p, pause);
        await pause();
      }
      let sys: GbfsSystem;
      if (old && same) sys = { ...old.sys, times: from.times };
      else {
        const feed = parsed as ParsedFeed;
        const zones = from.parts.geofencingZones;
        const steps = buildSteps(
          feedId,
          feed,
          old && old.from.parts.geofencingZones === zones
            ? old.sys.geofence
            : new Geofence(feed.geofencingZones),
        );
        for (;;) {
          const step = steps.next();
          if (step.done) {
            sys = step.value;
            break;
          }
          await pause();
        }
      }
      this.keep(feedId, { from, parsed: parsed as ParsedFeed, sys, bytes });
      // polled again meanwhile
      if (this.feeds.get(feedId) === from) return sys;
    }
  }

  private keep(feedId: string, b: Built): void {
    const old = this.built.get(feedId);
    this.builtBytes += b.bytes - (old?.bytes ?? 0);
    // (a rebuilt system keeps its place: being polled isn't being used)
    this.built.set(feedId, b);
    for (const [id, { bytes }] of this.built) {
      if (this.builtBytes <= (this.opts.maxBuiltBytes ?? MAX_BUILT_BYTES)) break;
      this.built.delete(id);
      this.builtBytes -= bytes;
    }
  }

  status(): FeedStatus[] {
    return [...this.feedIds].map((feedId) => {
      const feed = this.feeds.get(feedId);
      const error = this.errors.get(feedId);
      const lastUpdate = isoTime(feed?.times.lastUpdated);
      const liveAt = isoTime(feed?.liveAt);
      return {
        feedId,
        ...(feed && { systemName: feed.parts.systemInformation?.name || feedId }),
        ...(lastUpdate && { lastUpdate }),
        ...(liveAt && { liveAt }),
        vehicles:
          feed && this.age.vehiclesFresh(feed.times) ? (feed.parts.vehicleStatus?.count ?? 0) : 0,
        stations: feed?.parts.stationInformation?.count ?? 0,
        zones: feed?.parts.geofencingZones?.count ?? 0,
        ...(feed && !complete(feed) && { incomplete: true as const }),
        ...(!this.isHot(feedId)
          ? { idle: true as const }
          : feed && this.age.stale(feed.times) && { stale: true as const }),
        ...(error && { error }),
      };
    });
  }
}

/** Which feeds a plan may have vehicles of, by id. */
const EVERY_FEED = (_feedId: string): boolean => true;

/** ISO time of ms since epoch, undefined when not a valid date. */
function isoTime(ms: number | undefined): string | undefined {
  if (ms === undefined) return undefined;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
