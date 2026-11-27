// In-memory GBFS data of all feeds with a grid index, and the queries the router uses.
//
// A feed's parsed files are turned into an immutable GbfsSystem by buildSystem(); the poller
// swaps a feed's system in one assignment (setSystem), so queries always see one consistent
// version of a feed. No raw JSON is kept.
//
// What can be rented (MOTIS motis/src/gbfs/osr_mapping.cc map_stations / map_vehicles):
// - a station: installed, is_renting and vehicles available; one pickup per vehicle type with
//   a count > 0 in vehicle_types_available. Stations are not checked against geofencing
//   (MOTIS doesn't either).
// - a vehicle (vehicle_status / free_bike_status): not reserved, not disabled, a known vehicle
//   type, and ride start and ride through allowed by geofencing where it stands. Vehicles
//   parked at a station are offered too (as MOTIS does; their return constraint is the
//   free-floating one), but only one per vehicle type and station.
// Return constraint of a vehicle type without one in the feed (MOTIS get_vehicle_type):
// ANY_STATION when rented at a station, NONE (free floating) when rented as a vehicle.
// Stations accept returns when is_returning (and installed) and, if the station lists
// vehicle_docks_available, that list has free docks for the vehicle type.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { bboxContains, distanceM, endAllowed, Geofence, multiPolygonContains } from "./geofence.ts";
import { applyFile, isFeedFile } from "./parse.ts";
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
const M_PER_DEG_LAT = 111_320;

function cellKey(row: number, col: number): number {
  return (row + 20_000) * 100_000 + (col + 40_000);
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
    const dLat = radiusM / M_PER_DEG_LAT;
    const cos = Math.max(0.01, Math.cos((Math.min(89, Math.abs(lat)) * Math.PI) / 180));
    const dLon = dLat / cos;
    const r0 = Math.floor((lat - dLat) / CELL_DEG);
    const r1 = Math.floor((lat + dLat) / CELL_DEG);
    const c0 = Math.floor((lon - dLon) / CELL_DEG);
    const c1 = Math.floor((lon + dLon) / CELL_DEG);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.cells.get(cellKey(r, c));
        if (list) for (const item of list) fn(item);
      }
    }
  }
}

interface PickupEntry {
  kind: PickupKind;
  lat: number;
  lon: number;
  type: VehicleType;
  rc: ReturnConstraint;
  known: boolean;
  /** The station (kind "station", or the station a vehicle is parked at); -1 if none. */
  station: number;
  vehicle?: VehicleStatus;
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
  /** Stations with a station_area, by station position. */
  areaGrid: PointGrid<number>;
  /** Largest distance from a station to a corner of its station_area's bbox. */
  areaReachM: number;
  geofence: Geofence;
  vehicleCount: number;
  /** Bounding box of all stations and vehicles (pickups and returns lie inside). */
  bbox: BBox;
  lastUpdated?: number;
  stationStatusAt?: number;
  stationStatusTtlS?: number;
  vehicleStatusAt?: number;
  vehicleStatusTtlS?: number;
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

export function returnConstraintOf(
  type: VehicleType,
  kind: PickupKind,
): { rc: ReturnConstraint; known: boolean } {
  if (type.returnConstraint) return { rc: type.returnConstraint, known: true };
  return { rc: kind === "station" ? "ANY_STATION" : "NONE", known: false };
}

/** Turns the parsed files of a feed into a queryable system. */
export function buildSystem(feedId: string, feed: ParsedFeed): GbfsSystem {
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
  const areaGrid = new PointGrid<number>();
  let areaReachM = 0;

  stations.forEach((st, i) => {
    extend(bbox, st.lat, st.lon);
    if (st.area) {
      const [x0, y0, x1, y1] = st.area.bbox;
      areaGrid.add(st.lat, st.lon, i);
      for (const [y, x] of [
        [y0, x0],
        [y0, x1],
        [y1, x0],
        [y1, x1],
      ] as const) {
        areaReachM = Math.max(areaReachM, distanceM(st.lat, st.lon, y, x));
      }
      extend(bbox, y0, x0);
      extend(bbox, y1, x1);
    }
    stationGrid.add(st.lat, st.lon, i);
    const s = status[i];
    if (!s) return;
    if (s.vehicleDocksAvailable) {
      const m = new Map<string, number>();
      for (const d of s.vehicleDocksAvailable) {
        for (const id of d.vehicleTypeIds) if (typeOf(id)) m.set(id, d.count);
      }
      if (m.size > 0) docks.set(i, m);
    }
    if (!s.isInstalled || !s.isRenting || s.numVehiclesAvailable <= 0) return;
    let available: VehicleType[];
    if (s.vehicleTypesAvailable) {
      const resolved = s.vehicleTypesAvailable.filter((a) => typeOf(a.vehicleTypeId));
      // All listed types unknown: MOTIS then offers the station for every product.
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
      const { rc, known } = returnConstraintOf(type, "station");
      stationPickups.add(st.lat, st.lon, {
        kind: "station",
        lat: st.lat,
        lon: st.lon,
        type,
        rc,
        known,
        station: i,
      });
    }
  });

  const geofence = new Geofence(feed.geofencingZones);
  const vehiclePickups = new PointGrid<PickupEntry>();
  const atStation = new Map<string, PickupEntry>();
  for (const v of feed.vehicleStatus ?? []) {
    const si = v.stationId !== undefined ? stationIdx.get(v.stationId) : undefined;
    const st = si !== undefined ? stations[si] : undefined;
    const lat = v.lat ?? st?.lat;
    const lon = v.lon ?? st?.lon;
    if (lat === undefined || lon === undefined) continue;
    extend(bbox, lat, lon);
    if (v.isReserved || v.isDisabled) continue;
    const type = typeOf(v.vehicleTypeId);
    if (!type) continue;
    const { rc, known } = returnConstraintOf(type, "vehicle");
    const r = geofence.at(lat, lon, type.id, rc, known);
    if (!r.rideStartAllowed || !r.rideThroughAllowed) continue;
    const entry: PickupEntry = {
      kind: "vehicle",
      lat,
      lon,
      type,
      rc,
      known,
      station: si ?? -1,
      vehicle: v,
    };
    if (si !== undefined) {
      // one per type and station is enough for routing; keep the one with the most range
      const key = `${si}|${type.id}`;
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
    areaReachM,
    geofence,
    vehicleCount: feed.vehicleStatus?.length ?? 0,
    bbox,
    ...(feed.lastUpdated !== undefined && { lastUpdated: feed.lastUpdated }),
    ...(feed.stationStatusAt !== undefined && { stationStatusAt: feed.stationStatusAt }),
    ...(feed.stationStatusTtlS !== undefined && { stationStatusTtlS: feed.stationStatusTtlS }),
    ...(feed.vehicleStatusAt !== undefined && { vehicleStatusAt: feed.vehicleStatusAt }),
    ...(feed.vehicleStatusTtlS !== undefined && { vehicleStatusTtlS: feed.vehicleStatusTtlS }),
  };
}

export interface GbfsStoreOptions {
  /** ms since epoch; default Date.now */
  now?: () => number;
  /**
   * Station/vehicle status is ignored this long after it expired, i.e. after
   * min(fetch time, last_updated) + ttl (default 900 s; Infinity: never).
   */
  maxStatusAgeS?: number;
  /**
   * When a vehicle/station has no rental_uris, use the system's rental_apps store URIs
   * (MOTIS doesn't; default false).
   */
  rentalAppFallback?: boolean;
}

export interface PickupQueryOptions {
  formFactors?: FormFactor[];
  feedIds?: string[];
}

export interface SnapshotManifest {
  savedAt: string;
  feeds: Array<{
    id: string;
    url: string;
    /** file name → when it was fetched (ms) */
    files: Record<string, { url: string; fetchedAt: number }>;
  }>;
}

export class GbfsStore {
  private readonly systems = new Map<string, GbfsSystem>();
  private readonly errors = new Map<string, string>();
  /** Feed ids in feed-list order (status() lists feeds without data too). */
  private readonly feedIds: string[] = [];
  private readonly now: () => number;
  private readonly maxStatusAgeMs: number;
  private readonly rentalAppFallback: boolean;

  constructor(opts: GbfsStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.maxStatusAgeMs = (opts.maxStatusAgeS ?? 900) * 1000;
    this.rentalAppFallback = opts.rentalAppFallback ?? false;
  }

  /** A store with the data of a snapshot written by GbfsPoller's `saveDir` (status never stale). */
  static async fromSnapshot(dir: string, opts: GbfsStoreOptions = {}): Promise<GbfsStore> {
    const manifest = JSON.parse(
      await readFile(join(dir, "manifest.json"), "utf8"),
    ) as SnapshotManifest;
    const store = new GbfsStore({ maxStatusAgeS: Number.POSITIVE_INFINITY, ...opts });
    store.registerFeeds(manifest.feeds.map((f) => f.id));
    for (const f of manifest.feeds) {
      let feed: ParsedFeed = {};
      const errors: string[] = [];
      for (const [name, info] of Object.entries(f.files)) {
        if (!isFeedFile(name)) continue;
        try {
          const root: unknown = JSON.parse(await readFile(join(dir, f.id, `${name}.json`), "utf8"));
          feed = applyFile(feed, name, root, info.fetchedAt).feed;
        } catch (e) {
          errors.push(`${name}: ${(e as Error).message}`);
        }
      }
      store.setSystem(buildSystem(f.id, feed));
      store.setError(f.id, errors.length > 0 ? errors.join("; ") : undefined);
    }
    return store;
  }

  registerFeeds(ids: string[]): void {
    for (const id of ids) if (!this.feedIds.includes(id)) this.feedIds.push(id);
  }

  /** Replaces a feed's data atomically. */
  setSystem(sys: GbfsSystem): void {
    this.registerFeeds([sys.meta.feedId]);
    this.systems.set(sys.meta.feedId, sys);
  }

  removeSystem(feedId: string): void {
    this.systems.delete(feedId);
  }

  setError(feedId: string, error: string | undefined): void {
    this.registerFeeds([feedId]);
    if (error) this.errors.set(feedId, error);
    else this.errors.delete(feedId);
  }

  getSystem(feedId: string): GbfsSystem | undefined {
    return this.systems.get(feedId);
  }

  private fresh(at: number | undefined, ttlS: number | undefined): boolean {
    if (this.maxStatusAgeMs === Number.POSITIVE_INFINITY) return true;
    return at !== undefined && this.now() - at <= this.maxStatusAgeMs + (ttlS ?? 0) * 1000;
  }

  private stationsFresh(sys: GbfsSystem): boolean {
    return this.fresh(sys.stationStatusAt, sys.stationStatusTtlS);
  }

  private vehiclesFresh(sys: GbfsSystem): boolean {
    return this.fresh(sys.vehicleStatusAt, sys.vehicleStatusTtlS);
  }

  private freshStatus(sys: GbfsSystem, i: number): StationStatus | undefined {
    return this.stationsFresh(sys) ? sys.status[i] : undefined;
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
      knownReturnConstraint: e.known,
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
    const dLat = radiusM / M_PER_DEG_LAT;
    const dLon = dLat / Math.max(0.01, Math.cos((Math.abs(lat) * Math.PI) / 180));
    const b = sys.bbox;
    return !(lon + dLon < b[0] || lon - dLon > b[2] || lat + dLat < b[1] || lat - dLat > b[3]);
  }

  /** Things to rent within radiusM, nearest first. */
  pickupsNear(lat: number, lon: number, radiusM: number, opts: PickupQueryOptions = {}): Pickup[] {
    const out: Pickup[] = [];
    const ff = opts.formFactors ? new Set(opts.formFactors) : undefined;
    const feeds = opts.feedIds ?? this.feedIds;
    for (const feedId of feeds) {
      const sys = this.systems.get(feedId);
      if (!sys || !this.overlaps(sys, lat, lon, radiusM)) continue;
      const visit = (e: PickupEntry) => {
        if (ff && !ff.has(e.type.formFactor)) return;
        const d = distanceM(lat, lon, e.lat, e.lon);
        if (d > radiusM) return;
        out.push({ ...this.base(sys, e), distanceM: d });
      };
      if (this.stationsFresh(sys)) sys.stationPickups.candidates(lat, lon, radiusM, visit);
      if (this.vehiclesFresh(sys)) sys.vehiclePickups.candidates(lat, lon, radiusM, visit);
    }
    return out.sort((a, b) => a.distanceM - b.distanceM);
  }

  private returnable(sys: GbfsSystem, i: number, vehicleTypeId: string): boolean {
    const s = this.freshStatus(sys, i);
    if (s && (!s.isInstalled || !s.isReturning)) return false;
    const d = s ? sys.docks.get(i) : undefined;
    return !d || (d.get(vehicleTypeId) ?? 0) > 0;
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
      const d = distanceM(lat, lon, st.lat, st.lon);
      if (d > radiusM || !this.returnable(sys, i, vehicleTypeId)) return;
      out.push({ feedId, stationId: st.id, name: st.name, lat: st.lat, lon: st.lon, distanceM: d });
    });
    return out.sort((a, b) => a.distanceM - b.distanceM);
  }

  /**
   * A free-floating ride end (not at a station's point) is allowed here: geofencing allows
   * ride end without station parking, or the point lies in the station_area of a station
   * that accepts the return. `kind` is how the rental started (it decides the guessed return
   * constraint of vehicle types without one); default "vehicle".
   */
  canEndRide(
    feedId: string,
    vehicleTypeId: string,
    lat: number,
    lon: number,
    kind: PickupKind = "vehicle",
  ): boolean {
    const sys = this.systems.get(feedId);
    const type = sys && resolveType(sys, vehicleTypeId);
    if (!sys || !type) return false;
    const { rc, known } = returnConstraintOf(type, kind);
    if (endAllowed(sys.geofence.at(lat, lon, type.id, rc, known))) return true;
    let inArea = false;
    sys.areaGrid.candidates(lat, lon, sys.areaReachM, (i) => {
      const st = sys.stations[i] as StationInformation;
      if (
        !inArea &&
        st.area &&
        bboxContains(st.area.bbox, lat, lon) &&
        multiPolygonContains(st.area, lat, lon) &&
        this.returnable(sys, i, type.id)
      ) {
        inArea = true;
      }
    });
    return inArea;
  }

  rideThroughAllowed(
    feedId: string,
    vehicleTypeId: string,
    lat: number,
    lon: number,
    kind: PickupKind = "vehicle",
  ): boolean {
    const sys = this.systems.get(feedId);
    const type = sys && resolveType(sys, vehicleTypeId);
    if (!sys || !type) return false;
    const { rc, known } = returnConstraintOf(type, kind);
    return sys.geofence.at(lat, lon, type.id, rc, known).rideThroughAllowed;
  }

  status(): FeedStatus[] {
    return this.feedIds.map((feedId) => {
      const sys = this.systems.get(feedId);
      const error = this.errors.get(feedId);
      return {
        feedId,
        ...(sys && { systemName: sys.meta.systemName }),
        ...(sys?.lastUpdated !== undefined && {
          lastUpdate: new Date(sys.lastUpdated).toISOString(),
        }),
        vehicles: sys && this.vehiclesFresh(sys) ? sys.vehicleCount : 0,
        stations: sys?.stations.length ?? 0,
        zones: sys?.geofence.zoneCount ?? 0,
        ...(error && { error }),
      };
    });
  }
}
