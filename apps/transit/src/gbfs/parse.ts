// Pure parsers for the GBFS files we use, versions 1.x, 2.x and 3.x. They mirror MOTIS'
// motis/src/gbfs/parser.cc: lenient about types (numbers as strings, booleans as 0/1, …),
// invalid entries are skipped and counted, a broken envelope throws.
//
// Version differences handled here:
// - discovery: 3.x `data.feeds`, 1.x/2.x `data.<language>.feeds` (first language, like MOTIS)
// - localised strings: 3.x arrays of {text, language}, older plain strings
// - vehicle_status (3.x, `vehicles`, `vehicle_id`) vs free_bike_status (1.x/2.x, `bikes`,
//   `bike_id`)
// - num_vehicles_available (3.x, some 2.x) vs num_bikes_available
// - geofencing rules: 2.x `ride_allowed` is the default of ride_start/ride_end/ride_through
// - last_updated: POSIX seconds (1.x/2.x) or RFC 3339 (3.x); some feeds send ms or µs
//
// Untrusted numbers are sanity-checked: implausible last_updated values (before 2000, more
// than a day after we fetched the file) are dropped (the fetch time counts then), ring
// coordinates must be valid lon/lat, and a station_area keeps only polygons near its station.
//
// Texts from feeds are untrusted: they are trimmed, stripped of control characters and
// capped in length; URIs must be absolute and not javascript:/data:/vbscript:.

import { distanceLonLatM } from "@openwebmap/shared/geo";
import type {
  BBox,
  Discovery,
  FeedConfig,
  FormFactor,
  GbfsFile,
  GeofencingRule,
  GeofencingZone,
  GeofencingZones,
  MultiPolygon,
  ParsedFeed,
  Polygon,
  PropulsionType,
  RentalApp,
  RentalUris,
  ReturnConstraint,
  StationInformation,
  StationStatus,
  SystemInformation,
  VehicleStatus,
  VehicleType,
} from "./types.ts";

type Obj = Record<string, unknown>;

const MAX_TEXT = 300;
const MAX_URI = 2000;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function asCount(v: unknown): number | undefined {
  const n = asNumber(v);
  return n === undefined ? undefined : Math.trunc(Math.max(0, n));
}

function str(o: Obj, key: string): string {
  return asString(o[key]) ?? "";
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: see above
const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Untrusted display text: control characters become spaces, trimmed, capped. */
export function cleanText(s: string): string {
  const t = s.replace(CONTROL, " ").trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) : t;
}

/** An absolute URI with a harmless scheme (https, http or an app scheme), else undefined. */
export function cleanUri(v: unknown): string | undefined {
  const s = asString(v)?.trim();
  if (!s || s.length > MAX_URI) return undefined;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
  if (!m?.[1]) return undefined;
  const scheme = m[1].toLowerCase();
  if (scheme === "javascript" || scheme === "data" || scheme === "vbscript" || scheme === "file") {
    return undefined;
  }
  return HAS_CONTROL.test(s) ? undefined : s;
}

function httpUrl(v: unknown): string | undefined {
  const s = asString(v)?.trim();
  if (!s) return undefined;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** 3.x: first non-empty text of [{text, language}]; older: the string itself. */
function localized(v: unknown): string {
  if (typeof v === "string") return cleanText(v);
  if (Array.isArray(v)) {
    for (const e of v) {
      if (!isObj(e)) continue;
      const t = cleanText(str(e, "text"));
      if (t) return t;
    }
  }
  return "";
}

/** A name that a publisher encoded for an address ("66+%3a+M%c3%a9diath%c3%a8que"), readable. */
function decoded(name: string): string {
  if (/\s/.test(name) || !/%[0-9a-f]{2}/i.test(name)) return name;
  try {
    return cleanText(decodeURIComponent(name.replaceAll("+", " ")));
  } catch {
    return name;
  }
}

/** Like MOTIS get_bool: booleans, 1/0, "true"/"1"/"yes", "false"/"0"/"no". */
function bool(o: Obj, key: string, def: boolean): boolean {
  const v = o[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Math.trunc(v) === 1;
  if (typeof v === "string") {
    if (v === "true" || v === "1" || v === "yes") return true;
    if (v === "false" || v === "0" || v === "no") return false;
  }
  return def;
}

/** Earliest plausible last_updated (ms). */
const MIN_TIME = Date.UTC(2000, 0, 1);
/** A last_updated more than this after we fetched the file is implausible. */
const MAX_AHEAD_MS = 86_400_000;

/**
 * POSIX seconds (number or numeric string) or an RFC 3339 / ISO 8601 date → ms. Numbers above
 * 1e11 are taken as ms (1e11 s would be the year 5138), above 1e14 as µs. Times before 2000
 * are undefined.
 */
export function parseTimestamp(v: unknown): number | undefined {
  let t: number;
  if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))) {
    const n = Number(v);
    t = n > 1e14 ? n / 1000 : n > 1e11 ? n : n * 1000;
  } else if (typeof v === "string") {
    // A date-time without offset is UTC, like MOTIS' "%FT%T" fallback.
    const s = /T\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(v) ? `${v}Z` : v;
    t = Date.parse(s);
  } else return undefined;
  return Number.isFinite(t) && t >= MIN_TIME ? Math.round(t) : undefined;
}

/** last_updated if it is not implausibly far after the fetch time, else undefined. */
function plausibleTime(t: number | undefined, fetchedAt: number): number | undefined {
  return t !== undefined && t <= fetchedAt + MAX_AHEAD_MS ? t : undefined;
}

function lat(v: unknown): number | undefined {
  const n = asNumber(v);
  return n !== undefined && n >= -90 && n <= 90 ? n : undefined;
}

function lon(v: unknown): number | undefined {
  const n = asNumber(v);
  return n !== undefined && n >= -180 && n <= 180 ? n : undefined;
}

function envelope<T>(root: unknown, data: T, skipped: number): GbfsFile<T> {
  const r = root as Obj;
  const ttl = asNumber(r.ttl);
  const lastUpdated = parseTimestamp(r.last_updated);
  const version = asString(r.version);
  return {
    ...(lastUpdated !== undefined && { lastUpdated }),
    ...(ttl !== undefined && ttl > 0 && { ttlS: Math.trunc(ttl) }),
    ...(version !== undefined && { version }),
    data,
    skipped,
  };
}

function dataOf(root: unknown): Obj {
  if (!isObj(root) || !isObj(root.data)) throw new Error("not a GBFS file (no data object)");
  return root.data;
}

function arrayAt(o: Obj, key: string): unknown[] {
  const v = o[key];
  if (!Array.isArray(v)) throw new Error(`missing ${key} array`);
  return v;
}

// ---- geometry ----

function ringOf(v: unknown): Float64Array {
  if (!Array.isArray(v)) throw new Error("invalid ring");
  const pts: number[] = [];
  for (const p of v) {
    if (!Array.isArray(p) || p.length < 2) throw new Error("invalid point in polygon ring");
    const x = lon(p[0]);
    const y = lat(p[1]);
    if (x === undefined || y === undefined) throw new Error("invalid point in polygon ring");
    pts.push(x, y);
  }
  if (pts.length <= 4) throw new Error("empty ring in polygon");
  // close open rings (MOTIS does the same for invalid polygons)
  if (pts[0] !== pts[pts.length - 2] || pts[1] !== pts[pts.length - 1]) {
    pts.push(pts[0] as number, pts[1] as number);
  }
  return Float64Array.from(pts);
}

function bboxOfRing(r: Float64Array, b: BBox): BBox {
  for (let i = 0; i < r.length; i += 2) {
    const x = r[i] as number;
    const y = r[i + 1] as number;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

function polygonOf(v: unknown): Polygon {
  if (!Array.isArray(v) || v.length === 0) throw new Error("empty polygon in multipolygon");
  const rings = v.map(ringOf);
  const bbox = bboxOfRing(rings[0] as Float64Array, [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]);
  return { rings, bbox };
}

/** A GeoJSON MultiPolygon (or Polygon, which MOTIS rejects) geometry. */
export function parseMultiPolygon(g: unknown): MultiPolygon {
  if (!isObj(g) || !Array.isArray(g.coordinates)) throw new Error("invalid geometry");
  let polygons: Polygon[];
  if (g.type === "MultiPolygon") polygons = g.coordinates.map(polygonOf);
  else if (g.type === "Polygon") polygons = [polygonOf(g.coordinates)];
  else throw new Error(`expected MultiPolygon, got ${String(g.type)}`);
  if (polygons.length === 0) throw new Error("empty multipolygon");
  return { polygons, bbox: unionBBox(polygons) };
}

/** A station_area polygon whose bbox is farther than this from its station is dropped. */
const AREA_MAX_GAP_M = 2000;
/** … and one reaching farther than this from the station (bbox corner). */
const AREA_MAX_REACH_M = 10_000;

function bboxDistanceM(b: BBox, la: number, lo: number): number {
  const y = Math.min(Math.max(la, b[1]), b[3]);
  const x = Math.min(Math.max(lo, b[0]), b[2]);
  return distanceLonLatM(lo, la, x, y);
}

function bboxReachM(b: BBox, la: number, lo: number): number {
  return Math.max(
    distanceLonLatM(lo, la, b[0], b[1]),
    distanceLonLatM(lo, la, b[2], b[1]),
    distanceLonLatM(lo, la, b[0], b[3]),
    distanceLonLatM(lo, la, b[2], b[3]),
  );
}

/**
 * The polygons of a station_area near its station, or undefined if none is. Real feeds have
 * areas with stray parts (Deer: a circle around (0, 0), copies of other stations' areas
 * kilometres away); a few real areas lie a few metres beside their station, so the station
 * need not be inside.
 */
export function nearStationArea(
  area: MultiPolygon,
  la: number,
  lo: number,
): MultiPolygon | undefined {
  const polygons = area.polygons.filter(
    (p) =>
      bboxDistanceM(p.bbox, la, lo) <= AREA_MAX_GAP_M &&
      bboxReachM(p.bbox, la, lo) <= AREA_MAX_REACH_M,
  );
  if (polygons.length === 0) return undefined;
  if (polygons.length === area.polygons.length) return area;
  return { polygons, bbox: unionBBox(polygons) };
}

function unionBBox(polygons: Polygon[]): BBox {
  const bbox: BBox = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const p of polygons) {
    bbox[0] = Math.min(bbox[0], p.bbox[0]);
    bbox[1] = Math.min(bbox[1], p.bbox[1]);
    bbox[2] = Math.max(bbox[2], p.bbox[2]);
    bbox[3] = Math.max(bbox[3], p.bbox[3]);
  }
  return bbox;
}

// ---- files ----

/** gbfs.json (auto-discovery). */
export function parseDiscovery(root: unknown): GbfsFile<Discovery> {
  const data = dataOf(root);
  let feeds: unknown[] | undefined;
  if (Array.isArray(data.feeds)) feeds = data.feeds;
  else {
    for (const lang of Object.values(data)) {
      if (isObj(lang) && Array.isArray(lang.feeds)) {
        feeds = lang.feeds;
        break;
      }
    }
  }
  const out = new Map<string, string>();
  let skipped = 0;
  for (const f of feeds ?? []) {
    if (!isObj(f)) {
      skipped++;
      continue;
    }
    const name = str(f, "name");
    const url = httpUrl(f.url);
    if (!name || !url) {
      skipped++;
      continue;
    }
    out.set(name, url);
  }
  return envelope(root, { feeds: out }, skipped);
}

function rentalUris(o: Obj): RentalUris | undefined {
  const r = o.rental_uris;
  if (!isObj(r)) return undefined;
  const android = cleanUri(r.android);
  const ios = cleanUri(r.ios);
  const web = cleanUri(r.web);
  if (!android && !ios && !web) return undefined;
  return {
    ...(android && { android }),
    ...(ios && { ios }),
    ...(web && { web }),
  };
}

function rentalApp(v: unknown): RentalApp | undefined {
  if (!isObj(v)) return undefined;
  const storeUri = cleanUri(v.store_uri);
  const discoveryUri = cleanUri(v.discovery_uri);
  if (!storeUri && !discoveryUri) return undefined;
  return { ...(storeUri && { storeUri }), ...(discoveryUri && { discoveryUri }) };
}

export function parseSystemInformation(root: unknown): GbfsFile<SystemInformation> {
  const d = dataOf(root);
  const apps = isObj(d.rental_apps) ? d.rental_apps : {};
  const android = rentalApp(apps.android);
  const ios = rentalApp(apps.ios);
  return envelope(
    root,
    {
      systemId: cleanText(str(d, "system_id")),
      name: localized(d.name),
      shortName: localized(d.short_name ?? d.name_short),
      operator: localized(d.operator),
      url: httpUrl(d.url) ?? "",
      purchaseUrl: httpUrl(d.purchase_url) ?? "",
      rentalApps: { ...(android && { android }), ...(ios && { ios }) },
    },
    0,
  );
}

export function parseFormFactor(s: string): FormFactor {
  switch (s) {
    case "bicycle":
    case "bike": // non-standard
      return "BICYCLE";
    case "cargo_bicycle":
      return "CARGO_BICYCLE";
    case "car":
      return "CAR";
    case "moped":
      return "MOPED";
    case "scooter": // < 3.0
    case "scooter_standing":
      return "SCOOTER_STANDING";
    case "scooter_seated":
      return "SCOOTER_SEATED";
    default:
      return "OTHER";
  }
}

export function parsePropulsionType(s: string): PropulsionType {
  switch (s) {
    case "electric_assist":
      return "ELECTRIC_ASSIST";
    case "electric":
      return "ELECTRIC";
    case "combustion":
      return "COMBUSTION";
    case "combustion_diesel":
      return "COMBUSTION_DIESEL";
    case "hybrid":
      return "HYBRID";
    case "plug_in_hybrid":
      return "PLUG_IN_HYBRID";
    case "hydrogen_fuel_cell":
      return "HYDROGEN_FUEL_CELL";
    default:
      return "HUMAN";
  }
}

/** "hybrid" (return at a station or anywhere allowed) counts as free floating, like MOTIS. */
export function parseReturnConstraint(s: string): ReturnConstraint | undefined {
  switch (s) {
    case "any_station":
      return "ANY_STATION";
    case "roundtrip_station":
      return "ROUNDTRIP_STATION";
    case "free_floating":
    case "hybrid":
      return "NONE";
    default:
      return undefined;
  }
}

export function parseVehicleTypes(root: unknown): GbfsFile<VehicleType[]> {
  const out: VehicleType[] = [];
  let skipped = 0;
  for (const v of arrayAt(dataOf(root), "vehicle_types")) {
    if (!isObj(v)) {
      skipped++;
      continue;
    }
    const id = str(v, "vehicle_type_id");
    if (!id) {
      skipped++;
      continue;
    }
    const rc = parseReturnConstraint(str(v, "return_constraint"));
    const range = asNumber(v.max_range_meters);
    out.push({
      id,
      name: localized(v.name),
      formFactor: parseFormFactor(str(v, "form_factor")),
      propulsionType: parsePropulsionType(str(v, "propulsion_type")),
      ...(rc && { returnConstraint: rc }),
      ...(range !== undefined && range > 0 && { maxRangeMeters: range }),
    });
  }
  return envelope(root, out, skipped);
}

/** `decode`: make names readable that are encoded for an address. */
export function parseStationInformation(
  root: unknown,
  decode = true,
): GbfsFile<StationInformation[]> {
  const out: StationInformation[] = [];
  let skipped = 0;
  for (const s of arrayAt(dataOf(root), "stations")) {
    if (!isObj(s)) {
      skipped++;
      continue;
    }
    const id = str(s, "station_id");
    const la = lat(s.lat);
    const lo = lon(s.lon);
    if (!id || la === undefined || lo === undefined) {
      skipped++;
      continue;
    }
    let area: MultiPolygon | undefined;
    if (isObj(s.station_area)) {
      try {
        area = nearStationArea(parseMultiPolygon(s.station_area), la, lo);
      } catch {
        // invalid station_area: the station is still usable (MOTIS logs and goes on)
      }
    }
    const uris = rentalUris(s);
    out.push({
      id,
      name: decode ? decoded(localized(s.name)) : localized(s.name),
      lat: la,
      lon: lo,
      ...(uris && { rentalUris: uris }),
      ...(area && { area }),
      isVirtual: bool(s, "is_virtual_station", false),
    });
  }
  return envelope(root, out, skipped);
}

/** `docks`: num_docks_available can be believed. */
export function parseStationStatus(
  root: unknown,
  docks = false,
  checked = false,
): GbfsFile<StationStatus[]> {
  const out: StationStatus[] = [];
  let skipped = 0;
  for (const s of arrayAt(dataOf(root), "stations")) {
    if (!isObj(s)) {
      skipped++;
      continue;
    }
    const id = str(s, "station_id");
    if (!id) {
      skipped++;
      continue;
    }
    // GBFS 3.x (but some 2.x feeds use it as well), else 2.x
    const num =
      "num_vehicles_available" in s
        ? (asCount(s.num_vehicles_available) ?? 0)
        : (asCount(s.num_bikes_available) ?? 0);
    const st: StationStatus = {
      id,
      numVehiclesAvailable: num,
      isInstalled: bool(s, "is_installed", true),
      isRenting: bool(s, "is_renting", true),
      isReturning: bool(s, "is_returning", true),
    };
    if (checked) {
      st.reportedAt = parseTimestamp(s.last_reported) ?? 0;
      st.isInstalled = s.is_installed === true;
      st.isRenting = s.is_renting === true;
      st.isReturning = s.is_returning === true && (asCount(s.num_docks_available) ?? 0) > 0;
    }
    const free = docks ? asCount(s.num_docks_available) : undefined;
    if (free !== undefined) st.numDocksAvailable = free;
    if (Array.isArray(s.vehicle_types_available)) {
      st.vehicleTypesAvailable = [];
      for (const vt of s.vehicle_types_available) {
        const typeId = isObj(vt) ? str(vt, "vehicle_type_id") : "";
        if (!isObj(vt) || !typeId) {
          skipped++;
          continue;
        }
        st.vehicleTypesAvailable.push({ vehicleTypeId: typeId, count: asCount(vt.count) ?? 0 });
      }
    }
    if (Array.isArray(s.vehicle_docks_available)) {
      st.vehicleDocksAvailable = [];
      for (const vd of s.vehicle_docks_available) {
        if (!isObj(vd) || !Array.isArray(vd.vehicle_type_ids) || !("count" in vd)) {
          skipped++;
          continue;
        }
        const ids = vd.vehicle_type_ids.map(asString).filter((x): x is string => !!x);
        st.vehicleDocksAvailable.push({ vehicleTypeIds: ids, count: asCount(vd.count) ?? 0 });
      }
    }
    if (
      checked &&
      (!st.vehicleTypesAvailable?.length ||
        st.vehicleTypesAvailable.reduce((n, t) => n + t.count, 0) !== num)
    )
      st.isRenting = false;
    out.push(st);
  }
  return envelope(root, out, skipped);
}

/** vehicle_status (3.x) and free_bike_status (1.x/2.x). */
export function parseVehicleStatus(root: unknown, checked = false): GbfsFile<VehicleStatus[]> {
  const data = dataOf(root);
  const arr = Array.isArray(data.vehicles)
    ? data.vehicles
    : Array.isArray(data.bikes)
      ? data.bikes
      : undefined;
  if (!arr) throw new Error("missing vehicles/bikes array");
  const out: VehicleStatus[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const v of arr) {
    if (!isObj(v)) {
      skipped++;
      continue;
    }
    const id = str(v, "vehicle_id") || str(v, "bike_id");
    const stationId = str(v, "station_id");
    const hasPos = "lat" in v && "lon" in v;
    const la = hasPos ? lat(v.lat) : undefined;
    const lo = hasPos ? lon(v.lon) : undefined;
    if (!id || (hasPos && (la === undefined || lo === undefined)) || (!hasPos && !stationId)) {
      skipped++;
      continue;
    }
    const uris = rentalUris(v);
    const range = asNumber(v.current_range_meters);
    const reported = parseTimestamp(v.last_reported);
    if (checked) {
      if (
        !hasPos ||
        stationId ||
        !str(v, "vehicle_type_id") ||
        seen.has(id) ||
        v.is_reserved !== false ||
        v.is_disabled !== false ||
        ("last_reported" in v && !reported) ||
        (v.current_range_meters != null && !(range && range > 0))
      ) {
        skipped++;
        continue;
      }
      seen.add(id);
    }
    out.push({
      id,
      ...(checked && reported && { reportedAt: reported }),
      ...(la !== undefined && lo !== undefined && { lat: la, lon: lo }),
      vehicleTypeId: str(v, "vehicle_type_id"),
      ...(stationId && { stationId }),
      ...(str(v, "home_station_id") && { hasHome: true as const }),
      isReserved: bool(v, "is_reserved", false),
      isDisabled: bool(v, "is_disabled", false),
      ...(uris && { rentalUris: uris }),
      ...(range !== undefined && range >= 0 && { currentRangeMeters: range }),
    });
  }
  return envelope(root, out, skipped);
}

function vehicleTypeIdsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(asString).filter((x): x is string => x !== undefined);
  const s = asString(v);
  return s === undefined ? [] : [s];
}

export function parseRule(r: Obj): GeofencingRule {
  let ids = vehicleTypeIdsOf(r.vehicle_type_ids);
  if (ids.length === 0) ids = vehicleTypeIdsOf(r.vehicle_type_id);
  const rideAllowed = bool(r, "ride_allowed", true); // 2.x
  return {
    vehicleTypeIds: ids,
    rideStartAllowed: bool(r, "ride_start_allowed", rideAllowed),
    rideEndAllowed: bool(r, "ride_end_allowed", rideAllowed),
    rideThroughAllowed: bool(r, "ride_through_allowed", rideAllowed),
    ...("station_parking" in r && { stationParking: bool(r, "station_parking", false) }),
  };
}

function rulesOf(v: unknown, strict = false): { rules: GeofencingRule[]; skipped: number } {
  const rules: GeofencingRule[] = [];
  let skipped = 0;
  if (Array.isArray(v)) {
    for (const r of v) {
      if (
        isObj(r) &&
        (!strict ||
          (typeof r.ride_start_allowed === "boolean" &&
            typeof r.ride_end_allowed === "boolean" &&
            typeof r.ride_through_allowed === "boolean" &&
            (r.vehicle_type_ids === undefined ||
              (Array.isArray(r.vehicle_type_ids) &&
                r.vehicle_type_ids.every((id) => typeof id === "string" && id)))))
      )
        rules.push(parseRule(r));
      else skipped++;
    }
  }
  return { rules, skipped };
}

export function parseGeofencingZones(root: unknown, strict = false): GbfsFile<GeofencingZones> {
  const data = dataOf(root);
  const fc = data.geofencing_zones;
  if (!isObj(fc) || fc.type !== "FeatureCollection") {
    throw new Error("geofencing_zones is not a FeatureCollection");
  }
  const zones: GeofencingZone[] = [];
  let skipped = 0;
  for (const f of arrayAt(fc, "features")) {
    if (!isObj(f) || !isObj(f.properties) || !Array.isArray(f.properties.rules)) {
      skipped++;
      continue;
    }
    const { rules, skipped: s } = rulesOf(f.properties.rules, strict);
    skipped += s;
    if (rules.length === 0) {
      skipped++;
      continue;
    }
    try {
      zones.push({
        name: localized(f.properties.name),
        geometry: parseMultiPolygon(f.geometry),
        rules,
      });
    } catch {
      skipped++;
    }
  }
  // required in 3.0, but some feeds don't have it
  const g = rulesOf(data.global_rules, strict);
  return envelope(root, { zones, globalRules: g.rules }, skipped + g.skipped);
}

/** The files of a feed we read, in the order they are fetched. */
export const FEED_FILES = [
  "system_information",
  "vehicle_types",
  "station_information",
  "station_status",
  "vehicle_status", // 3.x
  "free_bike_status", // 1.x / 2.x
  "geofencing_zones",
] as const;

export type FeedFileName = (typeof FEED_FILES)[number];

export function isFeedFile(name: string): name is FeedFileName {
  return (FEED_FILES as readonly string[]).includes(name);
}

/**
 * Parses one file of a feed into (a copy of) `feed`. `fetchedAt` (ms) is when we received it;
 * a status file counts as current as of min(fetchedAt, its last_updated). `cfg`: what we know about
 * the feed that it doesn't say itself.
 */
export function applyFile(
  feed: ParsedFeed,
  name: FeedFileName,
  root: unknown,
  fetchedAt: number,
  cfg: Pick<FeedConfig, "name" | "docks" | "everyS" | "credit" | "bikes"> = {},
): { feed: ParsedFeed; ttlS?: number; lastUpdated?: number; skipped: number } {
  let file: GbfsFile<unknown>;
  const next: ParsedFeed = { ...feed };
  const bikes = cfg.bikes;
  if (bikes) {
    next.checkedStations = true;
    next.dublinRacks = bikes.dublinRacks;
  }
  switch (name) {
    case "system_information": {
      const f = parseSystemInformation(root);
      if (bikes) {
        if (f.data.systemId !== bikes.systemId) throw new Error("unexpected bike system_id");
        // Rely on omitted fields for CC0 only in the version we checked (GBFS 3.0).
        const d = dataOf(root);
        if (
          cfg.credit?.licence === "CC0" &&
          (f.version !== "3.0" || d.license_url || (d.license_id && d.license_id !== "CC0-1.0"))
        )
          throw new Error("check the bike feed licence");
        f.data.name = bikes.name;
      }
      if (cfg.name) f.data.name = cfg.name;
      next.systemInformation = f.data;
      file = f;
      break;
    }
    case "vehicle_types": {
      const f = parseVehicleTypes(root);
      next.vehicleTypes = f.data;
      file = f;
      break;
    }
    case "station_information": {
      // (the ODbL's conditions here: no corrected copy, docs/data-sources/transit.md)
      const f = parseStationInformation(root, !cfg.credit?.licence.startsWith("ODbL"));
      next.stationInformation = bikes ? f.data.filter((s) => s.lat !== 0 || s.lon !== 0) : f.data;
      file = f;
      break;
    }
    case "station_status": {
      const f = parseStationStatus(root, cfg.docks, !!bikes);
      if (bikes?.dublinRacks && (f.data.length || f.skipped))
        throw new Error("unexpected rack station status");
      if (cfg.everyS) f.ttlS = bikes ? Math.max(f.ttlS ?? 0, cfg.everyS) : cfg.everyS;
      next.stationStatus = f.data;
      next.stationStatusAt = Math.min(
        fetchedAt,
        plausibleTime(f.lastUpdated, fetchedAt) ?? fetchedAt,
      );
      file = f;
      break;
    }
    case "vehicle_status":
    case "free_bike_status": {
      const f = parseVehicleStatus(root, !!bikes);
      if (cfg.everyS) f.ttlS = bikes ? Math.max(f.ttlS ?? 0, cfg.everyS) : cfg.everyS;
      next.vehicleStatus = f.data;
      next.vehicleStatusAt = Math.min(
        fetchedAt,
        plausibleTime(f.lastUpdated, fetchedAt) ?? fetchedAt,
      );
      file = f;
      break;
    }
    case "geofencing_zones": {
      const f = parseGeofencingZones(root, bikes?.dublinRacks);
      if (
        bikes?.dublinRacks &&
        (f.skipped ||
          !f.data.zones.length ||
          f.data.globalRules.length !== 1 ||
          !f.data.globalRules.some(
            (r) => !r.vehicleTypeIds.length && !r.rideStartAllowed && !r.rideEndAllowed,
          ))
      )
        throw new Error("missing dockless bike restrictions");
      next.geofencingZones = f.data;
      file = f;
      break;
    }
  }
  const lastUpdated = plausibleTime(file.lastUpdated, fetchedAt);
  if (
    bikes &&
    (name === "station_status" || name === "vehicle_status" || name === "free_bike_status") &&
    (!lastUpdated || lastUpdated > fetchedAt + 60_000)
  )
    throw new Error("invalid bike status date");
  if (lastUpdated !== undefined) {
    next.lastUpdated = Math.max(next.lastUpdated ?? 0, lastUpdated);
  }
  return {
    feed: next,
    ...(file.ttlS !== undefined && { ttlS: file.ttlS }),
    ...(lastUpdated !== undefined && { lastUpdated }),
    skipped: file.skipped,
  };
}
