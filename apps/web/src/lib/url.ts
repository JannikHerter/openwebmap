import { isChargingSource } from "../charging/sources.ts";
import { DEFAULT_HIKE_DIFFICULTY, SAC_LEVELS } from "../directions/hiking.ts";
import {
  type BikeType,
  DEFAULT_ROUTE_OPTIONS,
  EV_RESERVE_PCT,
  EV_START_PCT,
  type RouteOptions,
  TRUCK_HEIGHT,
  TRUCK_WEIGHT,
  type TravelMode,
  truckDimension,
  type Vehicle,
} from "../directions/valhalla.ts";
import { anyVehicle } from "../directions/vehicleDefaults.ts";
import { visitFrom, visitParam } from "../directions/visits.ts";
import type { OutingSettings } from "../outing/outing.ts";
import { PARKED_ID, parkedPlace, readParked } from "../parking/parked.ts";
import { isApproximate } from "../place/approximate.ts";
import { OVERTURE_ID, overtureParams, overtureTagsFrom } from "../place/overture.ts";
import type { Place } from "../search/photon.ts";
import { type AppState, initialState, reachChoice, type TransitTime } from "../state.tsx";
import { parseLngLat } from "./geo.ts";
import { t } from "./i18n.ts";
import { incomingFromSearch } from "./incoming.ts";
import { setTripNames, tripNamesFrom } from "./tripNames.ts";

/**
 * Shareable URLs. The map view lives in the hash (`#map=zoom/lat/lon`, handled by MapLibre),
 * what is shown in the panel lives in the query string:
 *   ?place=lon,lat&name=...&osm=n123&cat=railway=station   (cat: OSM category, optional)
 *       (approx=1 for a rough position, e.g. from a Takeout list)
 *       (from the start page's search with &extent=west,north,east,south, read once)
 *   ?dir=lon,lat;lon,lat&mode=auto&names=A|B
 *       (approx=0,2 for rough stops, indexed like chg)
 *       (with nameEsc=1, "|" and "%" inside names are escaped before joining, see tripNames.ts)
 *   ?dir=…&mode=transit&at=2026-11-20T08:15:00.000Z&arrive=1   (transit and car: depart
 *                                       at / arrive by; without `at` = leave now)
 *   ?dir=…&stay=1-45&after=1-2026-11-20T10:00Z&by=2-2026-11-20T12:30Z   (at the stops, by their
 *                                       index in `dir`: minutes to stay, not leaving before, to be
 *                                       there by)
 *   ?reach=lon,lat&name=...&mode=bicycle&min=15     ("reachable within"; transit: with `at`)
 *   ?parked=1                                       (the car parked on this device)
 * From other apps (read once, then replaced by the above): ?geo=<geo: URI>, ?q=<search>, and
 * ?view=directions|traffic. A share target's share is made one of these at startup
 * (`addressForShare` in incoming.ts).
 */

const MODES: TravelMode[] = ["auto", "bicycle", "pedestrian", "transit"];

/**
 * An Outing around a walk or bike trip: `outing=transit|car|parkride`, and where it starts when that
 * isn't Home or the current location (`ofrom=lon,lat&oname=…`).
 */
function outingFrom(params: URLSearchParams, mode: TravelMode): Pick<AppState, "outing"> {
  const approach = params.get("outing");
  if (
    (approach !== "transit" && approach !== "car" && approach !== "parkride") ||
    (mode !== "pedestrian" && mode !== "bicycle")
  )
    return {};
  const outing: OutingSettings = { approach };
  const from = params.get("ofrom") ?? "";
  const lngLat = parseLngLat(from);
  if (lngLat) {
    outing.from = {
      id: `pin:${from}`,
      name: params.get("oname") || t("outingFrom"),
      lngLat,
      isPin: true,
    };
  }
  return { outing };
}

function transitTimeFrom(params: URLSearchParams): TransitTime {
  const at = Date.parse(params.get("at") ?? "");
  const time: TransitTime = { arriveBy: params.get("arrive") === "1" };
  if (Number.isFinite(at)) time.time = at;
  return time;
}

const VISIT_PARAMS = [
  ["stay", "stayMin"],
  ["after", "leaveAfter"],
  ["by", "arriveBy"],
] as const;

/** Start URLs from the app's manifest and other apps, removed once the app has read them. */
const INCOMING_KEYS = ["geo", "share_title", "share_text", "share_url", "q", "view"];

export function stateFromUrl(search: string, options = initialState.options): AppState {
  const params = new URLSearchParams(search);
  const incoming = incomingFromSearch(search);
  if (incoming && "lngLat" in incoming) {
    const [lon, lat] = incoming.lngLat;
    const name = incoming.name ?? `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    // the id a reload of the rewritten URL gives (`place=` with six decimals): saved stays saved
    const p: Place = {
      id: `pin:${lon.toFixed(6)},${lat.toFixed(6)}`,
      name,
      lngLat: incoming.lngLat,
    };
    if (!incoming.name) p.isPin = true;
    return { ...initialState, view: "place", place: p };
  }
  if (params.get("parked")) {
    const spot = readParked();
    return spot ? { ...initialState, view: "place", place: parkedPlace(spot) } : initialState;
  }
  // the manifest's shortcuts
  const view = params.get("view");
  if (view === "traffic") return { ...initialState, view: "traffic" };
  if (view === "directions") return { ...initialState, view: "directions" };
  const reach = params.get("reach");
  if (reach) {
    const base = stateFromUrl(
      `place=${encodeURIComponent(reach)}&${paramsWithout(params, "reach")}`,
    );
    if (base.place) {
      const mode = MODES.find((m) => m === params.get("mode")) ?? "auto";
      const minutes = Number(params.get("min"));
      return {
        ...base,
        view: "reach",
        mode,
        reachMinutes: reachChoice(mode, 0)[0].includes(minutes)
          ? minutes
          : initialState.reachMinutes,
        ...(mode === "transit" ? { transitTime: transitTimeFrom(params) } : {}),
      };
    }
  }
  const place = params.get("place");
  if (place) {
    const lngLat = parseLngLat(place);
    if (lngLat) {
      const name = params.get("name") ?? `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`;
      const osm = /^([nwr])(\d+)$/.exec(params.get("osm") ?? "");
      const p: Place = { id: osm ? `${osm[1]}${osm[2]}` : `pin:${place}`, name, lngLat };
      if (params.get("approx") === "1") p.approximate = true;
      if (osm) {
        p.osm = {
          type: osm[1] === "n" ? "node" : osm[1] === "w" ? "way" : "relation",
          id: Number(osm[2]),
        };
      } else if (!params.get("name")) {
        p.isPin = true;
      } else {
        // a place from Overture Maps: its source for the card, its id as search gives it
        const tags = overtureTagsFrom(params);
        if (tags) {
          p.tags = tags;
          if (tags[OVERTURE_ID]) p.id = `overture:${tags[OVERTURE_ID]}`;
        }
      }
      // the category decides the icon and e.g. whether a station shows departures
      const cat = params.get("cat");
      if (cat && /^[a-z_:]+=[a-z0-9_;:-]+$/i.test(cat)) p.category = cat;
      // chosen in the start page's search (first/search.ts): the map shows all of a town
      const [nw, se] = (params.get("extent") ?? "").match(/[^,]+,[^,]+/g)?.map(parseLngLat) ?? [];
      if (nw && se) p.bbox = [nw[0], se[1], se[0], nw[1]];
      return { ...initialState, view: "place", place: p };
    }
  }
  const dir = params.get("dir");
  if (dir) {
    const parts = dir.split(";");
    const names = tripNamesFrom(params, parts.length);
    const approximate = new Set(params.get("approx")?.split(","));
    // stops that are charging stations (an electric car charges there: `chg=1,2`)
    // Keep chg compatible with older links and Android. chgKw follows the same order,
    // with an empty entry for a manual stop whose power we don't know.
    const powers = params.get("chgKw")?.split(",");
    const charging = new Map<number, Place["charger"]>();
    for (const [j, index] of (params.get("chg") ?? "").split(",").entries()) {
      if (!index) continue;
      const [source, kw] = powers?.[j]?.split(":") ?? [];
      const powerKw = Number(kw);
      charging.set(
        Number(index),
        source && isChargingSource(source) && Number.isFinite(powerKw) && powerKw >= 11
          ? { source, powerKw }
          : undefined,
      );
    }
    const waypoints = parts.map((part, i): Place | null => {
      const lngLat = parseLngLat(part);
      if (!lngLat) return null;
      const visit = visitFrom(params, i);
      return {
        id: `pin:${part}`,
        name: names[i] || `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`,
        lngLat,
        isPin: true,
        ...(approximate.has(String(i)) ? { approximate: true } : {}),
        ...(charging.has(i)
          ? { category: "amenity=charging_station", charger: charging.get(i) }
          : {}),
        ...(visit && i > 0 ? { visit } : {}),
      };
    });
    const mode = MODES.find((m) => m === params.get("mode")) ?? "auto";
    if (waypoints.length >= 2) {
      const linked = routeOptionsFrom(params, mode);
      // Another range or size means a different vehicle, even after going Back to this trip.
      const other =
        linked.vehicle &&
        (linked.vehicle !== options.vehicle ||
          (linked.vehicle === "car" && linked.evRangeKm !== options.evRangeKm) ||
          (linked.truckHeightM !== undefined && linked.truckHeightM !== options.truckHeightM) ||
          (linked.truckWeightT !== undefined && linked.truckWeightT !== options.truckWeightT));
      return {
        ...initialState,
        view: "directions",
        waypoints,
        mode,
        options: { ...options, ...(other ? anyVehicle(options.vehicle) : {}), ...linked },
        beforeTour: { options, transitTime: initialState.transitTime, linked: true },
        transitTime: transitTimeFrom(params),
        ...outingFrom(params, mode),
      };
    }
  }
  return initialState;
}

const VEHICLES: Vehicle[] = ["car", "motorcycle", "scooter", "truck"];
const BIKES: BikeType[] = ["city", "road", "mountain", "ebike"];
const OPTION_KEYS = [
  "veh",
  "th",
  "tw",
  "bike",
  "bikes",
  "pr",
  "wc",
  "walk",
  "sac",
  "avoid",
  "rent",
  "reg",
  "ev",
  "evs",
  "evr",
  "eco",
];

/**
 * The route options that change the route, so a shared wheelchair, truck or road-bike route
 * opens as one: `veh=truck&th=4&tw=18`, `bike=road`, `wc=1`, `walk=hike&sac=4` (a hike up to
 * SAC T4; `sac` left out: the default), `reg=1` (regional transport only),
 * `avoid=tolls,highways,ferries,planned` (planned: around closures scheduled for the trip).
 */
export function routeOptionParams(options: RouteOptions, mode: TravelMode): URLSearchParams {
  const p = new URLSearchParams();
  const avoid = [
    mode === "auto" && options.avoidTolls ? "tolls" : "",
    mode === "auto" && options.avoidHighways ? "highways" : "",
    mode !== "transit" && options.avoidFerries ? "ferries" : "",
    mode === "auto" && options.avoidPlanned ? "planned" : "",
  ].filter(Boolean);
  if (mode === "auto" && options.vehicle !== "car") p.set("veh", options.vehicle);
  if (mode === "auto" && options.vehicle === "truck") {
    // An empty dimension still needs correcting after reload. Omitting it would
    // silently use the receiving device's truck.
    p.set("th", String(truckDimension(options.truckHeightM, TRUCK_HEIGHT) ?? ""));
    p.set("tw", String(truckDimension(options.truckWeightT, TRUCK_WEIGHT) ?? ""));
  }
  if (mode === "bicycle" && options.bikeType !== "city") p.set("bike", options.bikeType);
  if ((mode === "pedestrian" || mode === "transit") && options.wheelchair) p.set("wc", "1");
  if (mode === "pedestrian" && !options.wheelchair && options.walkType === "hike") {
    p.set("walk", "hike");
    if (options.hikeDifficulty !== DEFAULT_HIKE_DIFFICULTY)
      p.set("sac", String(options.hikeDifficulty));
  }
  if (mode === "transit" && options.sharing) p.set("rent", "1");
  if (mode === "transit" && options.regionalOnly) p.set("reg", "1");
  if (mode === "transit" && options.bikeOnBoard) p.set("bikes", "1");
  if (mode === "transit" && options.parkRide) p.set("pr", "1");
  if (mode === "auto" && options.vehicle === "car" && options.evRangeKm) {
    p.set("ev", String(options.evRangeKm));
    // the stops in the link were planned with these
    const { evStartPct, evReservePct } = DEFAULT_ROUTE_OPTIONS;
    if (options.evStartPct !== evStartPct) p.set("evs", String(options.evStartPct));
    if (options.evReservePct !== evReservePct) p.set("evr", String(options.evReservePct));
  }
  if (mode === "auto" && options.vehicle !== "scooter" && options.eco) p.set("eco", "1");
  if (avoid.length) p.set("avoid", avoid.join(","));
  return p;
}

/**
 * The route options of a shared trip. Missing keys mean the defaults (the link was made with
 * them), not this device's own preferences: a plain car link must not route a moped.
 */
export function routeOptionsFrom(params: URLSearchParams, mode: TravelMode): Partial<RouteOptions> {
  const avoid = new Set((params.get("avoid") ?? "").split(","));
  const out: Partial<RouteOptions> = { avoidFerries: avoid.has("ferries") };
  if (mode === "auto") {
    const veh = VEHICLES.find((v) => v === params.get("veh"));
    out.vehicle = veh ?? "car";
    out.avoidTolls = avoid.has("tolls");
    out.avoidHighways = avoid.has("highways");
    out.avoidPlanned = avoid.has("planned");
    if (veh === "truck") {
      if (params.has("th"))
        out.truckHeightM = truckDimension(Number(params.get("th")), TRUCK_HEIGHT);
      if (params.has("tw"))
        out.truckWeightT = truckDimension(Number(params.get("tw")), TRUCK_WEIGHT);
    }
    const ev = Number(params.get("ev"));
    out.evRangeKm = Number.isFinite(ev) && ev >= 50 && ev <= 1000 ? ev : 0;
    if (out.evRangeKm) {
      const pct = (key: string, steps: number[], usual: number) =>
        steps.find((n) => n === Number(params.get(key))) ?? usual;
      out.evStartPct = pct("evs", EV_START_PCT, DEFAULT_ROUTE_OPTIONS.evStartPct);
      out.evReservePct = pct("evr", EV_RESERVE_PCT, DEFAULT_ROUTE_OPTIONS.evReservePct);
    }
    out.eco = out.vehicle !== "scooter" && params.get("eco") === "1";
  }
  if (mode === "bicycle") out.bikeType = BIKES.find((b) => b === params.get("bike")) ?? "city";
  if (mode === "pedestrian" || mode === "transit") out.wheelchair = params.get("wc") === "1";
  if (mode === "pedestrian") out.walkType = params.get("walk") === "hike" ? "hike" : "walk";
  // a plain walk says nothing about a hike's limit: the device's own stays
  if (mode === "pedestrian" && out.walkType === "hike") {
    const sac = Number(params.get("sac"));
    out.hikeDifficulty = SAC_LEVELS.find((l) => l === sac) ?? DEFAULT_HIKE_DIFFICULTY;
  }
  if (mode === "transit") {
    out.sharing = params.get("rent") === "1";
    out.regionalOnly = params.get("reg") === "1";
    out.bikeOnBoard = params.get("bikes") === "1";
    out.parkRide = params.get("pr") === "1";
  }
  return out;
}

function paramsWithout(params: URLSearchParams, key: string): string {
  const copy = new URLSearchParams(params);
  copy.delete(key);
  return copy.toString();
}

/** The trip to share/restore: while navigating, the planned one (not the live reroute). */
function tripOf(state: AppState): AppState["waypoints"] {
  return state.view === "navigating" && state.plannedWaypoints
    ? state.plannedWaypoints
    : state.waypoints;
}

export function urlFromState(state: AppState): string {
  const params = new URLSearchParams(window.location.search);
  for (const key of [
    "parked",
    "place",
    "name",
    "approx",
    "osm",
    "ov",
    "ovid",
    "extent",
    "dir",
    "mode",
    "names",
    "nameEsc",
    "chg",
    "chgKw",
    "stay",
    "after",
    "by",
    "reach",
    "min",
    "at",
    "arrive",
    "cat",
    "outing",
    "ofrom",
    "oname",
    ...OPTION_KEYS,
    ...INCOMING_KEYS,
  ])
    params.delete(key);
  const query = queryFromState(state, params);
  // with the origin: a path "//" (from "https://openwebmap.org//?dir=…") alone names another host
  return `${window.location.origin}${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
}

/** A pinned trip starts with empty parameters so it never copies a live share or map position. */
export function queryFromState(state: AppState, params = new URLSearchParams()): string {
  // the parked car is read from this device again: where it is isn't in the address, which a
  // reload would send to the server
  if (state.view === "place" && state.place?.id === PARKED_ID) params.set("parked", "1");
  else if ((state.view === "place" || state.view === "reach") && state.place) {
    const key = state.view === "reach" ? "reach" : "place";
    params.set(key, `${state.place.lngLat[0].toFixed(6)},${state.place.lngLat[1].toFixed(6)}`);
    if (!state.place.isPin) params.set("name", state.place.name);
    if (isApproximate(state.place)) params.set("approx", "1");
    if (state.place.osm) params.set("osm", `${state.place.osm.type[0]}${state.place.osm.id}`);
    for (const [key, value] of overtureParams(state.place)) params.set(key, value);
    if (state.place.category && state.view === "place") params.set("cat", state.place.category);
    if (state.view === "reach") {
      params.set("mode", state.mode);
      params.set("min", String(reachChoice(state.mode, state.reachMinutes)[1]));
      const { time, arriveBy } = state.transitTime;
      if (state.mode === "transit" && time !== undefined && !arriveBy)
        params.set("at", new Date(time).toISOString());
    }
  } else if (
    (state.view === "directions" || state.view === "navigating") &&
    tripOf(state).some(Boolean)
  ) {
    const trip = tripOf(state);
    params.set(
      "dir",
      trip
        .map((w) =>
          w && !w.isMyLocation ? `${w.lngLat[0].toFixed(6)},${w.lngLat[1].toFixed(6)}` : "",
        )
        .join(";"),
    );
    setTripNames(
      params,
      trip.map((w) => (w && !w.isMyLocation ? w.name : "")),
    );
    const approximate = trip.flatMap((w, i) => (w && isApproximate(w) ? [i] : []));
    if (approximate.length) params.set("approx", approximate.join(","));
    const charging = trip.flatMap((w, i) =>
      w?.category === "amenity=charging_station" && i > 0 && i < trip.length - 1 ? [i] : [],
    );
    if (charging.length) {
      params.set("chg", charging.join(","));
      const powers = charging.map((i) => {
        const c = trip[i]?.charger;
        return c ? `${c.source}:${c.powerKw}` : "";
      });
      if (powers.some(Boolean)) params.set("chgKw", powers.join(","));
    }
    const visits = trip.map((w) => w?.visit);
    for (const [key, field] of VISIT_PARAMS) {
      const value = visitParam(visits, field);
      if (value) params.set(key, value);
    }
    params.set("mode", state.mode);
    for (const [k, v] of routeOptionParams(state.options, state.mode)) params.set(k, v);
    if (state.outing) {
      params.set("outing", state.outing.approach);
      const from = state.outing.from;
      if (from && !from.isMyLocation) {
        params.set("ofrom", `${from.lngLat[0].toFixed(6)},${from.lngLat[1].toFixed(6)}`);
        params.set("oname", from.name);
      }
    }
    if (state.mode === "transit" || state.mode === "auto" || state.outing) {
      // while a planned trip is driven now, the link stays the planned trip
      const { time, arriveBy } = state.plannedTransitTime ?? state.transitTime;
      if (time !== undefined) params.set("at", new Date(time).toISOString());
      if (arriveBy) params.set("arrive", "1");
    }
  }
  return params.toString();
}

/** What we keep in history.state so back/forward can restore a view exactly. */
export interface HistorySnapshot {
  view: AppState["view"];
  place?: AppState["place"];
  overTrip?: true;
  /** Keep the local file when returning from a card, without copying it into history. */
  gpxPreview?: true;
  details?: true;
  nearbyList?: AppState["nearbyList"];
  directory?: AppState["directory"];
  fromDirectory?: true;
  searched?: true;
  categories?: AppState["categories"];
  brand?: AppState["brand"];
  savedList?: string;
  anchor?: AppState["anchor"];
  areaCenter?: AppState["areaCenter"];
  areaFrom?: AppState["areaFrom"];
  nearbyIntent?: AppState["nearbyIntent"];
  waypoints: AppState["waypoints"];
  mode: AppState["mode"];
  options: AppState["options"];
  reachMinutes?: number;
  transitTime?: TransitTime;
  outing?: AppState["outing"];
  /** Over the trip somebody is on: which one, the device keeps (transit/followed.ts). */
  following?: true;
  /** Going Back to a shared or pinned trip or a Tour must keep its options on that trip. */
  beforeTour?: AppState["beforeTour"];
  /** Only the key: a draft is private and a request may finish after we leave this entry. */
  addPlaceForm?: { page: number; form: number };
  atSharing?: number;
}

export function snapshotOf(state: AppState): HistorySnapshot {
  const snap: HistorySnapshot = {
    // a reload/back should not drop the user straight into turn-by-turn
    view: state.view === "navigating" ? "directions" : state.view,
    waypoints: tripOf(state),
    mode: state.mode,
    options: state.options,
    reachMinutes: state.reachMinutes,
    transitTime: state.plannedTransitTime ?? state.transitTime,
  };
  if (state.gpxPreview) snap.gpxPreview = true;
  if (state.place) snap.place = state.place;
  if (["place", "category", "reach"].includes(state.view) && state.overTrip) {
    snap.overTrip = true;
    if (state.details) snap.details = true;
  }
  if (state.view === "place" && state.directory) snap.directory = state.directory;
  if (state.view === "place" && state.fromDirectory) snap.fromDirectory = true;
  if (state.searched) snap.searched = true;
  if ((state.view === "place" || state.view === "category") && state.nearbyList)
    snap.nearbyList = state.nearbyList;
  if (state.categories.length) snap.categories = state.categories;
  if (state.brand) snap.brand = state.brand;
  if (state.view === "saved" && state.savedList !== undefined) snap.savedList = state.savedList;
  if (state.anchor) snap.anchor = state.anchor;
  if (state.areaCenter) snap.areaCenter = state.areaCenter;
  if (state.areaFrom) snap.areaFrom = state.areaFrom;
  if (state.nearbyIntent) snap.nearbyIntent = state.nearbyIntent;
  if (state.outing) snap.outing = state.outing;
  if (state.following) snap.following = true;
  if (state.atSharing !== undefined) snap.atSharing = state.atSharing;
  if (state.beforeTour) snap.beforeTour = state.beforeTour;
  if (state.view === "addPlace" && state.addPlace) {
    snap.addPlaceForm = { page: performance.timeOrigin, form: state.addPlace.form };
  }
  return snap;
}

/** The page of the trip at its list with shared vehicles (`pageKey`). */
export const SHARING_PAGE = "directions:sharing";

/**
 * Identifies a "page" for browser history: a new entry when this changes (open a place,
 * open directions, back to home), a replaced entry for edits within a page.
 */
export function pageKey(state: AppState): string {
  if (state.view === "place") return `place:${state.place?.id ?? ""}`;
  if (state.view === "reach") return `reach:${state.place?.id ?? ""}`;
  // toggling categories replaces the entry; a different anchor is a new page
  if (state.view === "category")
    return `category:${state.anchor?.id ?? (state.areaCenter ? `area:${state.areaCenter.join(",")}` : "map")}${state.brand ? `:brand:${state.brand.query}` : ""}`;
  if (state.view === "navigating") return "navigating";
  // (any list: a renamed one is the same page)
  if (state.view === "saved") return state.savedList === undefined ? "saved" : "saved:list";
  // a page of its own: a phone's back gesture returns to the trip underneath
  if (state.view === "directions" && state.rentals) return "directions:rentals";
  if (state.view === "directions" && state.following) return "directions:following";
  if (state.view === "directions" && state.atSharing !== undefined) return SHARING_PAGE;
  return state.view;
}

/**
 * This page's address for sharing: without a live-location share someone is watching
 * (`live`, its id), a test drive (`simulate`) or the navigation rules being tried out (`rules`),
 * which aren't the sender's to pass on.
 */
export function shareableUrl(href: string = window.location.href): string {
  const url = new URL(href);
  for (const key of ["live", "simulate", "rules"]) url.searchParams.delete(key);
  return url.toString();
}
