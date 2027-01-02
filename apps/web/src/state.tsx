import { createContext, type Dispatch, type ReactNode, useContext, useReducer } from "react";
import type { ChargerFilter } from "./charging/filters.ts";
import { routeChoices } from "./directions/alternatives.ts";
import {
  DEFAULT_ROUTE_OPTIONS,
  type Route,
  type RouteOptions,
  type TravelMode,
} from "./directions/valhalla.ts";
import { withOwnVehicle } from "./directions/vehicleDefaults.ts";
import type { TripTime, Visit } from "./directions/visits.ts";
import type { GpxTrack } from "./importer/gpx.ts";
import type { LngLat } from "./lib/geo.ts";
import type { NavigationLink } from "./lib/incoming.ts";
import type { TripImport } from "./lib/sharedDirections.ts";
import { readStored, writeStored } from "./lib/storage.ts";
import type { OutingSettings } from "./outing/outing.ts";
import type { DirectoryFilters } from "./place/inside.ts";
import type { CuisineId, FilterId, QueryIntent } from "./search/intent.ts";
import type { BrandMatch, Place } from "./search/photon.ts";
import type { FollowedTrip } from "./transit/following.ts";
import type {
  Chances,
  TransitItinerary,
  TransitPlan,
  TripChances,
  VehicleKind,
} from "./transit/motis.ts";
import {
  storedModes,
  usesPreferredMode,
  usesSharing,
  withinTransitTime,
} from "./transit/preferences.ts";
import type { FilterKey } from "./ui/nearbyRank.ts";

export type CategoryId =
  | "restaurant"
  | "cafe"
  | "sights"
  | "supermarket"
  | "fuel"
  | "charging"
  | "parking"
  | "pharmacy"
  | "hotel"
  | "atm"
  | "toilets"
  | "post"
  // asked for by a word in the search ("Metzger"), without a chip
  | "butcher"
  | "bakery"
  | "hairdresser"
  | "doctors"
  | "bank"
  | "museum"
  | "bar";

/** A kind of place only the search knows, by its OSM tag: "leisure=playground" (placeKinds.ts). */
export type KindId = `${string}=${string}`;
/** What a nearby list can show. */
export type ListedId = CategoryId | KindId;

/** What a search like "vegan pizza open now" asked of the nearby list (search/intent.ts). */
export type NearbyIntent = Pick<QueryIntent, "filters" | "notes"> & {
  cuisine?: QueryIntent["cuisine"];
  nearest?: true;
};

/** Local controls of the list a card was opened from. Reload the results and live data on return. */
export interface NearbyList {
  center: LngLat;
  /** false for any hours, true for open now, epoch ms for a chosen local day and hour. */
  openOnly: boolean | number;
  askCuisine?: CuisineId;
  askFilters: FilterId[];
  chargerFilters: ReadonlySet<ChargerFilter>;
  filters: ReadonlySet<FilterKey>;
  nearestFirst: boolean;
  cheapestFirst: boolean;
  scrollTop: number;
  /** Feed rows can arrive above the tapped place before the user returns. */
  scrollRow?: { id: string; offset: number };
}

export type View =
  | "home"
  | "place"
  | "directions"
  | "category"
  | "traffic"
  | "settings"
  | "saved"
  | "reach"
  | "hikes"
  | "addPlace"
  | "navigating";

/** The connections before or after the ones in a list. */
export type TransitPage = "earlier" | "later";
export type TransitCursors = { earlier?: string | undefined; later?: string | undefined };
export type RouteStatus = "idle" | "loading" | "ready" | "no-route" | "too-far" | "error";

/**
 * What a note to OpenStreetMap is about: a problem at a spot, or (kind "menu") the link to a
 * place's menu that the map doesn't have yet.
 */
export interface Report {
  lngLat: [number, number];
  name?: string;
  osm?: { type: "node" | "way" | "relation"; id: number };
  kind?: "menu";
  /** A place from Overture Maps, not in OSM (place/overture.ts): its Overture id, if known. */
  overture?: string;
}

/** A Stage carries its trail name with its geometry. Imported tracks have no trail name. */
export interface FollowedTrack {
  points: LngLat[];
  stageName?: string;
  /** These points are the requested junctions, in order, rather than a recorded line. */
  junctions?: true;
}

export interface AppState {
  view: View;
  place?: Place;
  /** A town label has a name and a spot, but no destination or bounds yet. */
  pendingLabel?: Place;
  /** What the pending label covers: dismissing it shows this again. */
  underLabel?: Pick<
    AppState,
    "view" | "place" | "overTrip" | "details" | "nearbyList" | "directory" | "fromDirectory"
  >;
  /** This card was opened in directions: the trip stays on the map, and closing resumes it. */
  overTrip?: boolean;
  /** Over a trip, the whole card was asked for, not only the small one (`tripCard`). */
  details?: boolean;
  /** The list being resumed, or the one immediately behind a result's card in history. */
  nearbyList?: NearbyList;
  /**
   * The venue directory to restore, or a result with its venue immediately behind it. A place
   * opened from a list of saved places has that list behind it too (`fromDirectory`).
   */
  directory?: DirectoryFilters;
  fromDirectory?: boolean;
  /** This card's place was picked in the search (map/QuietPois.tsx). */
  searched?: boolean;
  /** The place card whose tags MapInteractions is looking up (a tapped map label). */
  lookingUp?: string;
  /** The id the open place had until the search index said what it is: still the same card. */
  resolvedFrom?: string;
  /**
   * The place card whose lookup of tags (MapInteractions' enrichPoi, PlaceView's lookupPlace)
   * ended without any to add: not found, or failed. Its photos wait for no tags (PlaceMedia).
   */
  lookedUp?: string;
  /** Categories shown in the "nearby" view (several can be active at once). */
  categories: ListedId[];
  /** A chain's stores shown in the "nearby" view instead of categories ("IKEA · All locations"). */
  brand?: BrandMatch;
  /**
   * Point the nearby search is centred on: the selected place / dropped pin. Undefined = the
   * map centre (opened from the home screen).
   */
  anchor?: Place;
  /** "Search this area" in a place's list: the middle it searched (kept in history). */
  areaCenter?: LngLat;
  /** …and the place's list it came from: the app's Back returns there (as on Android). */
  areaFrom?: { place: Place; categories: ListedId[] };
  /** Counts lists opened afresh (not a chip toggled, an area searched or Back): their own sort. */
  categoryOpens?: number;
  /** Cuisine and filters of the nearby list, when a search asked for them. */
  nearbyIntent?: NearbyIntent;
  /** External directions being confirmed. Kept out of the URL and history. */
  tripImport?: TripImport;
  waypoints: Array<Place | null>;
  /** The shortcut's GPS request for Start, including a fix received under an open card. */
  startRequest?: symbol;
  /** Initial search in the destination field of a navigation link. */
  destinationQuery?: string;
  mode: TravelMode;
  options: RouteOptions;
  routes: Route[];
  /** Public transport itineraries (mode "transit"); `selectedRoute` indexes into them. */
  itineraries: TransitItinerary[];
  /** Local display preference. Neither the request nor shared links change. */
  fewerTransfers: boolean;
  /** "Leave now" stays anchored to the initial request when paging. */
  transitRequestedAt: number;
  /** Also a local display preference: trips using any of these modes come first. */
  preferredModes: VehicleKind[];
  /** A preview over Bike or Transit. Browser history's Back restores the original selection. */
  rentals?: {
    status: "loading" | "ready" | "error";
    itineraries: TransitItinerary[];
    selectedRoute: number;
  };
  /**
   * The trip somebody is on (transit/Following.tsx), over the plan it is from, as `rentals` is. `query`:
   * the plan's, for what else one can do on the way.
   */
  following?: FollowedTrip;
  /** Paging cursors of the current transit plan (earlier / later connections). */
  transitCursors?: TransitCursors;
  /** These are the service's first trips: it is still looking for better ones. */
  earlyTrips?: boolean;
  /** Around the start or destination of the plan. */
  noTimetable?: TransitPlan["noTimetable"];
  /**
   * Two lists with independent pages. The first can contain both rentals and ordinary trips,
   * so its length in `itineraries` marks the start of the second. Unset: there is one list.
   */
  sharing?: {
    status: "loading" | "ready" | "error";
    firstCount: number;
    rentalsFirst: boolean;
    cursors?: TransitCursors;
    /** Ask for arrival estimates only if the second answer added trips. */
    chances?: TransitPlan["chances"];
    /** Pages of the first list still to be looked at for the second (transit/pages.ts). */
    behind?: { page: TransitPage }[];
  };
  /**
   * Went from the line above the trips to that list: a page of its own, Back returns. How far (px)
   * that line was under the panel's top then.
   */
  atSharing?: number;
  /** Departure / arrival time for public transport (undefined time = now). */
  transitTime: TransitTime;
  /** Request a new route even with the same stops, e.g. on refresh or reversing a loop. */
  routeAttempt?: number;
  /**
   * The request key (`routeRequestKey`) of a junction trip or a faster way in navigation.
   * Both come with directions, so the router isn't asked again.
   */
  takenRoute?: string;
  /** Track to follow while its ends match the trip (see `activeTrack`). */
  track?: FollowedTrack;
  /** A local view of the file, before asking for directions. */
  gpxPreview?: GpxTrack[];
  selectedRoute: number;
  /** Somebody has picked it, be it the suggested one: nothing else is selected by itself then. */
  isRouteChosen?: boolean;
  routeStatus: RouteStatus;
  /** With "error": the server has had enough of this connection for now, and nothing is broken. */
  tooManyRequests?: boolean;
  /** With "too-far": the router's limit in metres, if it named one. */
  tooFarM?: number;
  /** With "error": the transit service has too many plans to make, everyone's together. */
  transitBusy?: boolean;
  /** Index of the waypoint the next map click will set. */
  picking?: number;
  /**
   * The itinerary as planned when navigation started. Rerouting replaces the start with the
   * live position; URL, history and "end navigation" use this so the planned trip survives.
   */
  plannedWaypoints?: Array<Place | null>;
  /** Automatic stays for this drive only. Reroutes keep the waypoint objects still ahead. */
  charging?: ReadonlyMap<Place, Visit>;
  /** A trip planned for later that is being driven now: its time, to return to afterwards. */
  plannedTransitTime?: TransitTime;
  trafficVisible: boolean;
  /** View "saved": the open list, "" for the places on none. Unset: all the lists. */
  savedList?: string;
  /** "Reachable within" view: travel time in minutes (around `place`, by `mode`). */
  reachMinutes: number;
  /** Points of the distance measurement while measuring (map clicks add points). */
  measure?: Array<[number, number]>;
  /** "Report a problem" dialog open for this spot. */
  report?: Report;
  /** "Add a missing place" (view "addPlace"). */
  addPlace?: AddPlace;
  /** In this tab only: a note can finish while its form is off screen. */
  addPlaceForms?: AddPlace[];
  /**
   * An Outing (GLOSSARY.md) around the trip, which is its Tour (on foot or by bike): how the
   * Approach and the Return go and where they start. Its time is `transitTime`.
   */
  outing?: OutingSettings;
  /**
   * Device settings to resume after a shared trip, a designed Tour, a two-wheeler link
   * or a pinned route. On a shared trip we still remember the user's own edits.
   */
  beforeTour?: { options: RouteOptions; transitTime: TransitTime; linked?: true };
  /**
   * Hikes by public transport (outing/HikesPanel.tsx): Stages of the waymarked routes a trip
   * reaches, or, with `route`, the Stages of that route around `at` (picked on the map).
   */
  hikes?: { route?: { id: string; name: string }; at?: LngLat };
}

export interface TransitTime {
  arriveBy: boolean;
  /** Epoch ms; undefined = leave now. */
  time?: number;
}

const REACH_MINUTES = [10, 15, 30, 60] as const;
/** By public transport: less is mostly the walk to the stop, more half a country. */
const REACH_TRANSIT_MINUTES = [30, 45, 60, 90] as const;

/** The times offered for a mode, and the one of them for `minutes` chosen in another mode. */
export function reachChoice(mode: TravelMode, minutes: number): [readonly number[], number] {
  const offered = mode === "transit" ? REACH_TRANSIT_MINUTES : REACH_MINUTES;
  return [offered, offered.find((m) => m >= minutes) ?? 60];
}

export type Action =
  | { type: "home" }
  | { type: "showLabel"; label: Place }
  /** `lookingUp`: its tags are being looked up (a tapped map label: its photos wait for them). */
  | {
      type: "showPlace";
      place: Place;
      forLabel?: Place;
      lookingUp?: true;
      /** The place is what the open one, with this id, turned out to be. */
      resolves?: string;
      fromNearby?: NearbyList;
      fromDirectory?: true;
      searched?: boolean | undefined;
      /** Picked on the map: over a trip the small card again, also from the whole one. */
      tapped?: true;
    }
  /** Over a trip on a big screen: the whole card instead of the small one. */
  | { type: "showDetails" }
  /** The card's place became a stop of the trip under it (`waypoints`, with it). */
  | { type: "addCardStop"; waypoints: Array<Place | null> }
  /** Close the card. A pending label only uncovers what was there before the tap. */
  | { type: "closePlace" }
  /** Open the nearby view with one category, optionally around a place. */
  | {
      type: "showCategory";
      category: ListedId;
      /** More categories at once ("Bäckerei oder Café"). */
      also?: ListedId[];
      anchor?: Place;
      intent?: NearbyIntent;
    }
  /** "Search this area" in a list opened from a place: the list is about the map's area now. */
  | { type: "dropCategoryAnchor"; center: LngLat }
  /** Back from a searched area to the place's list it came from. */
  | { type: "backFromArea" }
  /** Add/remove a category in the nearby view. */
  | { type: "toggleCategory"; category: ListedId }
  /** Open the nearby view with a chain's stores, nearest first, optionally around a place. */
  | { type: "showBrand"; brand: BrandMatch; anchor?: Place }
  | { type: "showTraffic" }
  | { type: "showSettings" }
  /** The saved places by list, or one list (place/SavedPanel.tsx). */
  | { type: "showSaved"; list?: string }
  | { type: "openDirections"; to?: Place; from?: Place; startRequest?: symbol }
  | { type: "openNavigation"; link: NavigationLink }
  | { type: "importDirections"; trip?: TripImport }
  /** A designed Tour (outing/design.ts): start → goal → end as a hike, with an Outing. */
  /** A designed Tour or a Stage (`track`: the waymarked route it follows) as the trip. */
  | {
      type: "planTour";
      waypoints: Place[];
      outing: OutingSettings;
      leave: number;
      track?: FollowedTrack;
    }
  | { type: "showHikes"; route?: { id: string; name: string }; at?: LngLat }
  /** `moved`: the same stop, dragged on the map (it keeps its visit). */
  | { type: "setWaypoint"; index: number; place: Place | null; moved?: boolean }
  /** A click in Directions with no waypoint pin selected. */
  | { type: "fillNextWaypoint"; basedOn: AppState["waypoints"]; place: Place }
  | { type: "nameWaypoint"; pin: Place; place: Place }
  /** A shortcut's GPS reply, or cancellation when the user edits Start. */
  | { type: "fillStart"; request: symbol; place?: Place }
  /** How long to stay at a stop, and its times (none: it is only passed). */
  | { type: "setVisit"; index: number; visit?: Visit | undefined }
  | { type: "addWaypoint" }
  | { type: "removeWaypoint"; index: number }
  | { type: "swapWaypoints" }
  | { type: "setWaypoints"; waypoints: Array<Place | null> }
  /** Apply a drag or optimised order to the same trip, including any newly named pins. */
  | { type: "reorderWaypoints"; order: number[]; basedOn: string }
  /** Junction trips already have directions when the plan is accepted. */
  | {
      type: "setTrack";
      track: LngLat[];
      waypoints: Place[];
      basedOn?: string;
      junctionRoute?: Route;
    }
  | { type: "previewGpx"; tracks: GpxTrack[] }
  | { type: "clearTrack" }
  | { type: "showReach"; place: Place }
  | { type: "startMeasure"; at: [number, number] }
  | { type: "measureAdd"; at: [number, number] }
  | { type: "measureUndo" }
  | { type: "stopMeasure" }
  | ({ type: "openReport" } & Report)
  | { type: "closeReport" }
  | { type: "openAddPlace"; lngLat: LngLat; name?: string; placed?: boolean }
  | { type: "moveAddPlace"; lngLat: LngLat }
  | { type: "addPlaceDraft"; form: number; draft: AddPlaceDraft }
  | { type: "addPlaceSending"; form: number }
  | { type: "addPlaceFailed"; form: number; error: NonNullable<AddPlace["error"]> }
  | { type: "addPlaceSent"; form: number; sent: NonNullable<AddPlace["sent"]> }
  /** Back from "Add a missing place": to the card it came from, else the map. */
  | { type: "closeAddPlace" }
  | { type: "setReachMinutes"; minutes: number }
  | { type: "setMode"; mode: TravelMode }
  | { type: "openRentals" }
  /** Sets out on a trip, or goes on another way. */
  | ({ type: "followTrip" } & FollowedTrip)
  | { type: "endTrip" }
  | { type: "rentalsLoaded"; itineraries?: TransitItinerary[] }
  | { type: "selectRental"; index: number }
  | {
      type: "setOptions";
      options: Partial<RouteOptions>;
      /** The own vehicle just changed or deleted: that also counts after a Tour or pinned route. */
      edited?: string;
    }
  | { type: "routesLoading" }
  /** More about the place being shown (looked up after it came from a link). */
  | { type: "enrichPlace"; place: Place }
  | { type: "lookedUp"; id: string }
  /** While navigating: a new trip from here, keeping the current route until the new one is in. */
  | { type: "reroute"; waypoints: Array<Place | null> }
  /**
   * While navigating: switch to a route already looked up (from here, with the traffic of now), or
   * back to the one `among` those it was chosen from.
   */
  | { type: "takeRoute"; waypoints: Array<Place | null>; route: Route; among?: Route[] }
  /**
   * Ask the router again with the same trip: after a failure, or to refresh it (traffic,
   * departures from now). `here`: a fresh position for the stops at "my location".
   */
  | { type: "retryRoutes"; here?: LngLat; locationError?: Place["locationRefreshError"] }
  | { type: "routesLoaded"; routes: Route[] }
  | { type: "routeCompared"; shape: LngLat[]; baselineTimeS: number }
  /**
   * The same routes with their extras (time without traffic, road labels), maybe followed by
   * alternatives we found ourselves. `inspecting`: a turn of the shown route is open on the map.
   */
  | { type: "routesEnriched"; routes: Route[]; inspecting?: boolean }
  | {
      type: "routesFailed";
      noRoute: boolean;
      tooFar?: boolean;
      limitM?: number;
      tooMany?: boolean;
      busy?: boolean;
    }
  | {
      type: "itinerariesLoaded";
      itineraries: TransitItinerary[];
      requestedAt?: number;
      cursors?: TransitCursors;
      noTimetable?: TransitPlan["noTimetable"];
      /** Earlier/later page: add to the list instead of replacing it. */
      page?: TransitPage;
      /** Waiting for the other answer. With `page`: a page of the second list. */
      sharing?: "loading" | "page" | undefined;
      /** The first trips of a plan, which comes next (`AppState.earlyTrips`). */
      early?: true;
    }
  /** How sure the arrival is, by trip id; of `asked`, those that aren't in `trips` have none. */
  | { type: "chancesLoaded"; asked: string; trips: Map<string, TripChances> }
  /** The second answer. None: it failed. */
  | { type: "sharingLoaded"; plan?: TransitPlan }
  | { type: "showSharing"; from: number }
  | { type: "leaveSharing" }
  | { type: "sharedPageFailed"; page: TransitPage; noRoute?: boolean }
  | { type: "setTransitTime"; time: TransitTime }
  | { type: "setFewerTransfers"; on: boolean }
  | { type: "setPreferredModes"; modes: VehicleKind[] }
  /** Plan the trip as the Tour of an Outing (unset: a plain trip again). */
  | { type: "setOuting"; outing?: OutingSettings }
  | { type: "selectRoute"; index: number }
  | { type: "pickOnMap"; index: number | undefined }
  | { type: "startNavigation"; charging?: AppState["charging"] }
  | { type: "stopNavigation" }
  | { type: "setTrafficVisible"; visible: boolean }
  | {
      type: "restore" | "openPinnedRoute";
      snapshot: import("./lib/url.ts").HistorySnapshot;
      startRequest?: symbol;
      /** The trip somebody is on, when that page showed it. */
      following?: FollowedTrip | undefined;
    };

const OPTIONS_KEY = "route-options";

/**
 * Route options (vehicle, bike type, avoid …) are remembered on this device, but not how full
 * the battery is: tomorrow's trips start with another charge.
 */
export function storeRouteOptions({ evStartPct: _, ...options }: RouteOptions): void {
  writeStored(OPTIONS_KEY, options);
}

export const initialState: AppState = {
  view: "home",
  waypoints: [null, null],
  categories: [],
  mode: "auto",
  options: { ...DEFAULT_ROUTE_OPTIONS, ...readStored<Partial<RouteOptions>>(OPTIONS_KEY, {}) },
  reachMinutes: 15,
  routes: [],
  itineraries: [],
  fewerTransfers: readStored("fewer-transfers", false),
  transitRequestedAt: 0,
  preferredModes: storedModes(),
  transitTime: { arriveBy: false },
  selectedRoute: 0,
  routeStatus: "idle",
  trafficVisible: true,
};

const TRACK_KEY = "owm:track";

/** A followed track survives a reload of the tab (it's too long for the URL). */
export function restoredTrack(): FollowedTrack | undefined {
  try {
    const raw = JSON.parse(sessionStorage.getItem(TRACK_KEY) ?? "null") as
      | { points?: unknown; stageName?: unknown; junctions?: unknown }
      | unknown[]
      | null;
    // Older tabs stored the points alone.
    const { points, stageName, junctions } = Array.isArray(raw) ? { points: raw } : (raw ?? {});
    if (!Array.isArray(points) || points.length < 2) return undefined;
    const ok = points.every(
      (p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number"),
    );
    if (!ok) return undefined;
    if (junctions === true) return { points, junctions };
    return { points, ...(typeof stageName === "string" ? { stageName } : {}) };
  } catch {
    return undefined;
  }
}

export function rememberTrack(track: FollowedTrack | undefined): void {
  try {
    if (track) sessionStorage.setItem(TRACK_KEY, JSON.stringify(track));
    else sessionStorage.removeItem(TRACK_KEY);
  } catch {
    // storage blocked: the track lasts until the next reload
  }
}

/** The track, as long as the trip still runs between its two ends. */
export function activeTrack(state: AppState): FollowedTrack | undefined {
  const { track, waypoints } = state;
  if (!track || waypoints.length !== 2) return undefined;
  const { points } = track;
  // On reload the directions URL has six decimals, but the stored track keeps full precision.
  const same = (stop: LngLat | undefined, end: LngLat | undefined) =>
    !!stop &&
    !!end &&
    ((stop[0] === end[0] && stop[1] === end[1]) ||
      (stop[0] === Number(end[0].toFixed(6)) && stop[1] === Number(end[1].toFixed(6))));
  return same(waypoints[0]?.lngLat, points[0]) &&
    same(waypoints[1]?.lngLat, points[points.length - 1])
    ? track
    : undefined;
}

/**
 * End the map picker unless its row is still known. Keep a route if the request is
 * unchanged, for example when removing a stop that transit skips.
 */
function withWaypoints(
  state: AppState,
  waypoints: Array<Place | null>,
  picking?: number,
): AppState {
  const { destinationQuery: _query, ...rest } = state;
  const next = { ...rest, waypoints, picking };
  return routeRequestKey(next) === routeRequestKey(state) ? next : clearRoutes(next);
}

function clearRoutes(state: AppState): AppState {
  const {
    gpxPreview: _preview,
    transitCursors: _cursors,
    earlyTrips: _early,
    sharing: _sharing,
    atSharing: _at,
    destinationQuery: _query,
    rentals: _rentals,
    following: _following,
    // (without its route there is something to ask the router again)
    takenRoute: _taken,
    ...rest
  } = state;
  return {
    ...rest,
    routes: [],
    itineraries: [],
    selectedRoute: 0,
    isRouteChosen: false,
    routeStatus: "idle",
  };
}

/**
 * The trip as the user sees it: the route request plus every stop row, even skipped stops.
 * A late result (optimised order, junction plan) made for another trip is dropped.
 */
export function tripKey(state: AppState): string {
  return JSON.stringify([routeRequestKey(state), state.waypoints.map((w) => w?.lngLat ?? null)]);
}

/**
 * What a route request depends on: the router is asked again when this changes. Public
 * transport ignores the street options; bike and walking times don't depend on the clock.
 */
export function routeRequestKey(state: AppState): string {
  const { waypoints, mode, options, transitTime } = state;
  // Fuel and battery only change estimates and charging stops along the current route.
  const {
    evRangeKm: _range,
    evStartPct: _start,
    evReservePct: _reserve,
    evBatteryKwh: _battery,
    evMaxKw: _maxKw,
    evPlugs: _plugs,
    ownVehicle: _own,
    carFuel: _fuel,
    ...street
  } = options;
  // Empty fields pause RouteController. Once complete, MOTIS receives just the endpoints.
  const points = waypoints.map((w) => w?.lngLat ?? null);
  const endpointsOnly = mode === "transit" && points.length > 2 && !points.includes(null);
  return JSON.stringify([
    endpointsOnly ? [points[0], points.at(-1)] : points,
    mode,
    // transit uses only these options: other changes mustn't plan the trip again
    mode === "transit"
      ? {
          sharing: options.sharing,
          wheelchair: options.wheelchair,
          regionalOnly: options.regionalOnly,
          excludedModes: options.excludedModes,
          bikeOnBoard: options.bikeOnBoard,
          parkRide: options.parkRide,
          chances: options.chances,
        }
      : street,
    mode === "transit"
      ? transitTime
      : mode === "auto"
        ? { ...transitTime, ...visitsOf(state) }
        : null,
    state.routeAttempt ?? 0,
  ]);
}

/**
 * What moves a drive's departures from its stops, by their place in the trip; nothing without
 * any. A time to be there by does only on the way to an arrival (the drive leaves earlier): else
 * it is nothing to ask the router about.
 */
function visitsOf(state: AppState): Pick<TripTime, "visits"> {
  const { waypoints, transitTime } = state;
  // Start keeps the chosen route. Include charging when asking for a new one from here.
  const charging =
    waypoints !== state.plannedWaypoints || state.plannedTransitTime ? state.charging : undefined;
  const toArrival = transitTime.arriveBy && transitTime.time !== undefined;
  const visits = waypoints.map((w, i) => {
    if (!w || i === 0 || i === waypoints.length - 1) return null;
    const stop = charging?.get(w) ?? w.visit;
    if (!stop) return null;
    const { arriveBy, ...visit } = stop;
    const moves = toArrival && arriveBy !== undefined ? { ...visit, arriveBy } : visit;
    return Object.keys(moves).length ? moves : null;
  });
  return visits.some(Boolean) ? { visits } : {};
}

/** Whether the card is a tapped town's name that the search hasn't found yet. */
export function labelPending(state: AppState): boolean {
  return state.view === "place" && state.pendingLabel !== undefined;
}

/** Whether the map shows the trip being planned: in directions, or under a card opened there. */
export const tripShown = ({ view, overTrip }: AppState): boolean =>
  view === "directions" || (view === "place" && !!overTrip);

/**
 * A card opened over the trip, without its details asked for: on big screens a small one on the
 * map, beside the directions (ui/tripCard.ts).
 */
export const tripCard = ({ view, overTrip, details }: AppState): boolean =>
  view === "place" && !!overTrip && !details;

/** The view, card and trip from before a town's name was tapped. */
function dismissLabel(state: AppState): AppState {
  const {
    pendingLabel: _label,
    underLabel,
    // as in "restore": the lookup of the card of then gave up when the label covered it
    lookingUp: _lookingUp,
    lookedUp: _lookedUp,
    ...rest
  } = state;
  return { ...rest, ...underLabel };
}

/** Back to the start: no card, no trip. */
function home(state: AppState): AppState {
  const {
    startRequest: _start,
    place: _place,
    pendingLabel: _label,
    underLabel: _under,
    overTrip: _overTrip,
    details: _details,
    nearbyList: _nearby,
    directory: _directory,
    fromDirectory: _fromDirectory,
    anchor: _anchor,
    areaCenter: _area,
    areaFrom: _from,
    picking: _picking,
    brand: _brand,
    savedList: _list,
    nearbyIntent: _intent,
    addPlace: _addPlace,
    ...rest
  } = state;
  return { ...clearRoutes(rest), view: "home", waypoints: [null, null], categories: [] };
}

/** Resume the device settings when leaving a trip with its own options. */
function afterTour(state: AppState): AppState {
  const { beforeTour, ...rest } = state;
  if (!beforeTour) return state;
  const { options, transitTime } = beforeTour;
  return { ...rest, options, transitTime };
}

/** Design and start a new Tour with our own settings when coming from a shared trip. */
export function forNewTour(state: AppState): AppState {
  return state.beforeTour?.linked ? afterTour(state) : state;
}

interface AddPlaceDraft {
  name: string;
  kindId: string;
  hours: string;
  website: string;
  phone: string;
  note: string;
}

/** The form of "Add a missing place" (ui/AddPlacePanel.tsx). */
export interface AddPlace {
  /** Its pin: map taps and dragging move it, until the note is sent (the note's place). */
  lngLat: LngLat;
  /**
   * Whether the user put the pin there. From a search it starts at the map's centre, which
   * isn't where the place is: the note waits until a tap or drag placed it.
   */
  placed: boolean;
  draft: AddPlaceDraft;
  error?: "reportTooMany" | "reportFailed";
  /** The view it was opened from, which Cancel and Close go back to. */
  from: View;
  /**
   * Which form this is (`AppState.addPlaceForms`): a new one starts empty (its panel's key),
   * and the answer to an earlier one's note isn't this one's.
   */
  form: number;
  /** The note is on its way: the pin stays where it was sent from. */
  sending?: boolean;
  /** The note it became, and what "Save" keeps of the form. */
  sent?: { url: string; name: string; category?: string };
}

/** Update the original form even when Back has taken us to another page. */
function updateAddPlace(state: AppState, form: number, patch: Partial<AddPlace>): AppState {
  const forms = state.addPlaceForms;
  if (!forms?.[form]) return state;
  const updated = { ...forms[form], ...patch };
  const addPlaceForms = [...forms];
  addPlaceForms[form] = updated;
  return {
    ...state,
    addPlaceForms,
    ...(state.addPlace?.form === form ? { addPlace: updated } : {}),
  };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "home":
      return home(afterTour(state));
    case "openNavigation": {
      const { destination, mode } = action.link;
      const { outing: _outing, ...base } = home(afterTour(state));
      const { options, transitTime } = base;
      const motorcycle =
        mode === "two-wheeler" && options.vehicle !== "scooter" && options.vehicle !== "motorcycle";
      return {
        ...base,
        view: "directions",
        mode: mode === "two-wheeler" ? "auto" : mode,
        transitTime: initialState.transitTime,
        ...(typeof destination === "string"
          ? { destinationQuery: destination }
          : { waypoints: [null, destination] }),
        ...(motorcycle
          ? { options: { ...options, vehicle: "motorcycle" }, beforeTour: { options, transitTime } }
          : {}),
      };
    }
    case "importDirections": {
      const { tripImport: _pending, ...rest } = state;
      const { trip } = action;
      if (!trip) return rest;
      if (
        trip === "unsupported" ||
        !trip.stops.every((s): s is Place => !!s && typeof s !== "string")
      )
        return { ...rest, tripImport: trip };
      const { outing: _outing, track: _track, ...base } = home(afterTour(rest));
      return {
        ...base,
        view: "directions",
        waypoints: trip.stops,
        mode: trip.mode,
        transitTime: { arriveBy: false },
      };
    }
    case "openDirections": {
      const waypoints: Array<Place | null> = [action.from ?? null, action.to ?? null];
      const { outing: _outing, picking: _picking, ...rest } = clearRoutes(afterTour(state));
      return { ...rest, view: "directions", waypoints, startRequest: action.startRequest };
    }
    case "planTour": {
      const { track: _track, picking: _picking, ...rest } = clearRoutes(forNewTour(state));
      return {
        ...rest,
        view: "directions",
        waypoints: action.waypoints,
        mode: "pedestrian",
        options: { ...rest.options, walkType: "hike", wheelchair: false },
        outing: action.outing,
        // the Outing leaves when the Tour was designed to
        transitTime: { arriveBy: false, time: action.leave },
        beforeTour: rest.beforeTour ?? { options: rest.options, transitTime: rest.transitTime },
        ...(action.track ? { track: action.track } : {}),
      };
    }
    case "showHikes":
      return {
        ...state,
        view: "hikes",
        hikes: {
          ...(action.route ? { route: action.route } : {}),
          ...(action.at ? { at: action.at } : {}),
        },
      };
    case "showLabel": {
      const { place, ...rest } = labelPending(state) ? dismissLabel(state) : state;
      const { view, overTrip, details, nearbyList, directory, fromDirectory } = rest;
      return {
        ...rest,
        view: "place",
        pendingLabel: action.label,
        underLabel: { view, place, overTrip, details, nearbyList, directory, fromDirectory },
        overTrip: tripShown(rest),
        details: false,
        nearbyList: undefined,
        directory: undefined,
        fromDirectory: false,
      };
    }
    case "showPlace": {
      // Check the tap itself, even if a later tap has the exact same name and coordinates.
      if (action.forLabel && (state.view !== "place" || state.pendingLabel !== action.forLabel))
        return state;
      const {
        pendingLabel: _label,
        underLabel: _under,
        lookedUp: _lookedUp,
        lookingUp: _lookingUp,
        resolvedFrom: _resolved,
        ...rest
      } = state;
      // the same card, now with more in it: it closes to where it was opened from
      if (action.resolves) return { ...rest, place: action.place, resolvedFrom: action.resolves };
      return {
        ...rest,
        view: "place",
        place: action.place,
        // (also back from what was looked for around such a card)
        overTrip:
          tripShown(state) ||
          ((state.view === "category" || state.view === "reach") && !!state.overTrip),
        // (looked for from a whole card, or its place found in the search meanwhile: still whole)
        details: !action.tapped && state.view !== "directions" && !!state.details,
        directory: undefined,
        fromDirectory: action.fromDirectory ?? false,
        searched: action.searched ?? false,
        nearbyList: state.view === "category" ? action.fromNearby : undefined,
        ...(action.lookingUp ? { lookingUp: action.place.id } : {}),
      };
    }
    case "showDetails":
      return tripCard(state) ? { ...state, details: true } : state;
    case "addCardStop": {
      const {
        place: _place,
        overTrip: _overTrip,
        details: _details,
        nearbyList: _nearby,
        directory: _directory,
        fromDirectory: _fromDirectory,
        ...rest
      } = state;
      return withWaypoints({ ...rest, view: "directions" }, action.waypoints);
    }
    case "closePlace": {
      if (labelPending(state)) return dismissLabel(state);
      if (!state.overTrip) return home(afterTour(state));
      // back to the small card the details were opened from
      if (state.details)
        return {
          ...state,
          details: false,
          nearbyList: undefined,
          directory: undefined,
          fromDirectory: false,
        };
      const { place: _place, overTrip: _overTrip, ...rest } = state;
      return { ...rest, view: "directions" };
    }
    case "lookedUp":
      return state.place?.id === action.id ? { ...state, lookedUp: action.id } : state;
    case "enrichPlace":
      // only if the card still shows that place
      return state.place?.id === action.place.id
        ? { ...state, place: { ...action.place, ...state.place, tags: action.place.tags ?? {} } }
        : state;
    case "showCategory": {
      const {
        anchor: _anchor,
        areaCenter: _area,
        areaFrom: _from,
        brand: _brand,
        nearbyIntent: _intent,
        nearbyList: _nearby,
        ...rest
      } = state;
      return {
        ...rest,
        view: "category",
        categories: [action.category, ...(action.also ?? []).filter((c) => c !== action.category)],
        categoryOpens: (state.categoryOpens ?? 0) + 1,
        ...(action.anchor ? { anchor: action.anchor } : {}),
        ...(action.intent ? { nearbyIntent: action.intent } : {}),
      };
    }
    case "dropCategoryAnchor": {
      // a new page for history (`pageKey`): Back returns to the list around the place (the
      // first area searched remembers it, a second one keeps it)
      const { anchor, nearbyList: _nearby, ...rest } = state;
      const areaFrom = anchor ? { place: anchor, categories: state.categories } : state.areaFrom;
      return { ...rest, areaCenter: action.center, ...(areaFrom ? { areaFrom } : {}) };
    }
    case "backFromArea": {
      const { areaCenter: _area, areaFrom, nearbyList: _nearby, ...rest } = state;
      if (!areaFrom) return state;
      // (a new array: the list's chips start over, as on Android)
      return {
        ...rest,
        view: "category",
        anchor: areaFrom.place,
        categories: [...areaFrom.categories],
      };
    }
    case "toggleCategory": {
      const { brand: _brand, ...rest } = state;
      const has = state.categories.includes(action.category);
      const categories = has
        ? state.categories.filter((c) => c !== action.category)
        : [...state.categories, action.category];
      const nearbyList = state.nearbyList && { ...state.nearbyList, filters: new Set<FilterKey>() };
      return { ...rest, view: "category", categories, nearbyList };
    }
    case "showBrand": {
      const {
        anchor: _anchor,
        areaCenter: _area,
        areaFrom: _from,
        nearbyIntent: _intent,
        nearbyList: _nearby,
        ...rest
      } = state;
      return {
        ...rest,
        view: "category",
        categories: [],
        brand: action.brand,
        ...(action.anchor ? { anchor: action.anchor } : {}),
      };
    }
    case "showTraffic":
      return { ...state, view: "traffic" };
    case "showSettings":
      return { ...state, view: "settings" };
    case "showSaved":
      return { ...state, view: "saved", savedList: action.list };
    case "setWaypoint": {
      const waypoints = [...state.waypoints];
      const visit = action.moved && waypoints[action.index]?.visit;
      waypoints[action.index] = action.place && visit ? { ...action.place, visit } : action.place;
      // A GPS fix can arrive while a different stop is being picked on the map.
      const picking =
        action.place?.isMyLocation && state.picking !== action.index ? state.picking : undefined;
      return {
        ...withWaypoints(state, waypoints, picking),
        startRequest: action.index === 0 ? undefined : state.startRequest,
        view: state.view === "navigating" ? "navigating" : "directions",
      };
    }
    case "fillNextWaypoint": {
      if (!tripShown(state) || state.picking !== undefined) return state;
      // Edits replace the array. Even a blank at the same index may now be a different stop.
      if (state.waypoints !== action.basedOn) return state;
      const index = state.waypoints.indexOf(null);
      if (index === -1) return state;
      return reducer(state, { type: "setWaypoint", index, place: action.place });
    }
    case "nameWaypoint": {
      // The row may have moved or been replaced, even with a pin at the same spot.
      // Keep navigation's original plan in sync without turning a rename into a reroute.
      if (!tripShown(state) && state.view !== "navigating") return state;
      // (its coordinates are the pin's own: a stay set meanwhile made it another object)
      const isPin = (p: Place | null) =>
        p === action.pin || (!!p?.visit && p.lngLat === action.pin.lngLat);
      const rename = (points: AppState["waypoints"]) =>
        points.some(isPin)
          ? points.map((p) =>
              isPin(p) ? (p?.visit ? { ...action.place, visit: p.visit } : action.place) : p,
            )
          : points;
      const waypoints = rename(state.waypoints);
      const plan = state.plannedWaypoints;
      const plannedWaypoints = plan === state.waypoints ? waypoints : plan && rename(plan);
      if (waypoints === state.waypoints && plan === plannedWaypoints) return state;
      return { ...state, waypoints, ...(plannedWaypoints ? { plannedWaypoints } : {}) };
    }
    case "fillStart": {
      if (state.startRequest !== action.request) return state;
      if (!action.place || !tripShown(state) || state.waypoints[0])
        return { ...state, startRequest: undefined };
      // A card opened meanwhile stays open.
      return {
        ...reducer(state, { type: "setWaypoint", index: 0, place: action.place }),
        view: state.view,
        startRequest: state.view === "place" ? action.request : undefined,
      };
    }
    case "setVisit":
      return withWaypoints(
        state,
        state.waypoints.map((p, i) => {
          if (i !== action.index || !p) return p;
          const { visit: _visit, ...place } = p;
          return action.visit ? { ...place, visit: action.visit } : place;
        }),
        state.picking,
      );
    case "addWaypoint": {
      if (state.waypoints.length >= 6) return state;
      const waypoints = [...state.waypoints];
      const destination = waypoints.length - 1;
      waypoints.splice(destination, 0, null);
      const picking = state.picking === destination ? destination + 1 : state.picking;
      // The blank row pauses routing. A destination search from a navigation link moves
      // down with its field.
      const { destinationQuery } = state;
      return { ...clearRoutes(state), waypoints, picking, destinationQuery };
    }
    case "removeWaypoint": {
      const waypoints = [...state.waypoints];
      let picking = state.picking === action.index ? undefined : state.picking;
      if (waypoints.length > 2) {
        waypoints.splice(action.index, 1);
        if (picking !== undefined && picking > action.index) picking--;
      } else waypoints[action.index] = null;
      return withWaypoints(state, waypoints, picking);
    }
    case "swapWaypoints": {
      const waypoints = state.waypoints.toReversed();
      const track = activeTrack(state);
      if (!track) return withWaypoints(state, waypoints);
      return {
        ...clearRoutes(state),
        waypoints,
        picking: undefined,
        track: { ...track, points: track.points.toReversed() },
        // A loop's endpoints alone wouldn't change the request key.
        routeAttempt: (state.routeAttempt ?? 0) + 1,
      };
    }
    case "setWaypoints":
      return withWaypoints(state, action.waypoints);
    case "reorderWaypoints":
      if (action.basedOn !== tripKey(state)) return state;
      return withWaypoints(
        state,
        action.order.map((i) => state.waypoints[i] ?? null),
      );
    case "previewGpx": {
      const { track: _track, ...base } = reducer(state, { type: "openDirections" });
      return { ...base, gpxPreview: action.tracks };
    }
    case "setTrack": {
      if (action.basedOn !== undefined && action.basedOn !== tripKey(state)) return state;
      const { picking: _picking, ...rest } = clearRoutes(state);
      if (action.junctionRoute)
        return reducer(
          { ...rest, view: "directions", track: { points: action.track, junctions: true } },
          { type: "takeRoute", waypoints: action.waypoints, route: action.junctionRoute },
        );
      return {
        ...rest,
        view: "directions",
        waypoints: action.waypoints,
        track: { points: action.track },
      };
    }
    case "clearTrack": {
      const { track: _track, ...rest } = state;
      return clearRoutes(rest);
    }
    case "showReach":
      return { ...state, view: "reach", place: action.place };
    case "setReachMinutes":
      return { ...state, reachMinutes: action.minutes };
    case "startMeasure":
      return { ...state, measure: [action.at] };
    case "measureAdd":
      return state.measure ? { ...state, measure: [...state.measure, action.at] } : state;
    case "measureUndo":
      return state.measure && state.measure.length > 1
        ? { ...state, measure: state.measure.slice(0, -1) }
        : state;
    case "openReport":
      return {
        ...state,
        report: {
          lngLat: action.lngLat,
          ...(action.name ? { name: action.name } : {}),
          ...(action.osm ? { osm: action.osm } : {}),
          ...(action.kind ? { kind: action.kind } : {}),
          ...(action.overture !== undefined ? { overture: action.overture } : {}),
        },
      };
    case "closeReport": {
      const { report: _report, ...rest } = state;
      return rest;
    }
    case "openAddPlace": {
      // (map taps put the pin, not measuring points)
      const { measure: _measure, ...rest } = state;
      const forms = state.addPlaceForms ?? [];
      const addPlace: AddPlace = {
        lngLat: action.lngLat,
        placed: action.placed ?? true,
        draft: { name: action.name ?? "", kindId: "", hours: "", website: "", phone: "", note: "" },
        from: state.view === "addPlace" ? (state.addPlace?.from ?? "home") : state.view,
        form: forms.length,
      };
      return { ...rest, view: "addPlace", addPlace, addPlaceForms: [...forms, addPlace] };
    }
    case "moveAddPlace":
      return state.addPlace && !state.addPlace.sent && !state.addPlace.sending
        ? updateAddPlace(state, state.addPlace.form, { lngLat: action.lngLat, placed: true })
        : state;
    case "addPlaceDraft":
      return updateAddPlace(state, action.form, { draft: action.draft });
    case "addPlaceSending":
      return updateAddPlace(state, action.form, { sending: true, error: undefined });
    case "addPlaceFailed":
      return updateAddPlace(state, action.form, { sending: false, error: action.error });
    case "addPlaceSent":
      return updateAddPlace(state, action.form, { sending: false, sent: action.sent });
    case "closeAddPlace": {
      // back to where it was opened (directions keep their routes)
      const { addPlace, ...rest } = state;
      const from = addPlace?.from ?? "home";
      if (from === "home" || ((from === "place" || from === "reach") && !rest.place))
        return home(rest);
      // A new card entry now follows the cancelled form, not the nearby list.
      if (from === "place")
        return { ...rest, view: from, nearbyList: undefined, fromDirectory: false };
      return { ...rest, view: from };
    }
    case "stopMeasure": {
      const { measure: _measure, ...rest } = state;
      return rest;
    }
    case "setMode": {
      if (action.mode === state.mode) return state;
      // an Outing's Tour is on foot or by bike
      const { outing, ...rest } = clearRoutes(state);
      const tour = action.mode === "pedestrian" || action.mode === "bicycle";
      return { ...rest, mode: action.mode, ...(outing && tour ? { outing } : {}) };
    }
    case "setOuting": {
      const { outing: _outing, ...rest } = state;
      return action.outing ? { ...rest, outing: action.outing } : rest;
    }
    case "setOptions": {
      // options that ask nothing new keep the routes: nothing would fetch them again
      const next = { ...state, options: { ...state.options, ...action.options } };
      const before = state.beforeTour;
      // Only the fields the user changed can become defaults. The rest may be from a link.
      if (
        before &&
        (before.linked || (action.edited && action.edited === before.options.ownVehicle))
      ) {
        const updated = { ...before.options, ...action.options };
        // Changing another car's range or a truck's size must leave a named vehicle intact.
        const choseVehicle = action.options.vehicle || action.edited;
        next.beforeTour = {
          ...before,
          options: choseVehicle ? updated : withOwnVehicle(updated, before.options),
        };
      }
      return routeRequestKey(next) === routeRequestKey(state) ? next : clearRoutes(next);
    }
    case "openRentals":
      return {
        ...state,
        // (a page of its own, so the small card beside the directions closes)
        view: "directions",
        rentals: { status: "loading", itineraries: [], selectedRoute: 0 },
      };
    case "followTrip": {
      const { type: _type, ...following } = action;
      return { ...state, view: "directions", following };
    }
    case "endTrip": {
      const { following: _following, ...rest } = state;
      return rest;
    }
    case "rentalsLoaded":
      if (!state.rentals) return state;
      return {
        ...state,
        rentals: {
          status: action.itineraries ? "ready" : "error",
          itineraries: action.itineraries ?? [],
          selectedRoute: 0,
        },
      };
    case "selectRental":
      return state.rentals
        ? { ...state, rentals: { ...state.rentals, selectedRoute: action.index } }
        : state;
    case "retryRoutes": {
      const { here, locationError } = action;
      // Keep the warning with the stop, so moving or replacing it also moves or clears it.
      const waypoints =
        here || locationError
          ? state.waypoints.map((w) =>
              w?.isMyLocation
                ? { ...w, lngLat: here ?? w.lngLat, locationRefreshError: locationError }
                : w,
            )
          : state.waypoints;
      // Refresh only the preview unless the underlying trip also has a new GPS position.
      const next = state.rentals ? reducer(state, { type: "openRentals" }) : state;
      if (state.rentals && !here) return { ...next, waypoints };
      return {
        ...next,
        waypoints,
        // The route still on screen belongs to the previous GPS position.
        routeStatus: here && state.routeStatus === "ready" ? "loading" : state.routeStatus,
        ...(state.sharing && { sharing: { ...state.sharing, behind: [] } }),
        routeAttempt: (state.routeAttempt ?? 0) + 1,
      };
    }
    case "routesLoading":
      return { ...state, routeStatus: "loading" };
    case "routeCompared":
      // Cache it for this preview only. Even a refresh of the same drive has a new shape.
      return {
        ...state,
        routes: state.routes.map((r) =>
          r.shape === action.shape ? { ...r, baselineTimeS: action.baselineTimeS } : r,
        ),
      };
    case "routesEnriched":
      // only onto the routes they belong to (a newer request has replaced or cleared them
      // otherwise); the alternatives we found ourselves come after them
      // (directions/alternatives.ts), but not once navigation has started with one
      if (
        state.routes.length === 0 ||
        state.routes.length > action.routes.length ||
        state.routes.some((r, i) => r.timeS !== action.routes[i]?.timeS)
      )
        return state;
      return {
        ...state,
        routes:
          state.view === "navigating" ? action.routes.slice(0, state.routes.length) : action.routes,
        // Only the first transition from one route to a choice. Later labels and
        // traffic details must leave a route picked on the map or in the list alone, and a
        // faster one found late mustn't take away the turn someone is looking at.
        selectedRoute:
          state.mode === "auto" &&
          tripShown(state) &&
          state.routes.length === 1 &&
          !action.inspecting
            ? (routeChoices(action.routes).fastest ?? 0)
            : state.selectedRoute,
      };
    case "routesLoaded":
      return {
        ...state,
        routes: action.routes,
        selectedRoute: state.mode === "auto" ? (routeChoices(action.routes).fastest ?? 0) : 0,
        routeStatus: action.routes.length ? "ready" : "no-route",
      };
    case "routesFailed":
      return {
        ...state,
        // while navigating, the old route is better than nothing until a retry works
        ...(state.view === "navigating" ? {} : { routes: [], itineraries: [] }),
        // (nor may a page of the old list still come in)
        transitCursors: undefined,
        earlyTrips: undefined,
        noTimetable: undefined,
        sharing: undefined,
        atSharing: undefined,
        routeStatus: action.tooFar ? "too-far" : action.noRoute ? "no-route" : "error",
        tooFarM: action.limitM,
        tooManyRequests: action.tooMany,
        transitBusy: action.busy,
      };
    case "reroute":
      return {
        ...state,
        waypoints: action.waypoints,
        routeStatus: "loading",
        // asked also from exactly where the route began
        routeAttempt: (state.routeAttempt ?? 0) + 1,
      };
    case "takeRoute": {
      const next: AppState = {
        ...state,
        waypoints: action.waypoints,
        routes: action.among ?? [action.route],
        selectedRoute: action.among?.indexOf(action.route) ?? 0,
        routeStatus: "ready",
      };
      return { ...next, takenRoute: routeRequestKey(next) };
    }
    case "itinerariesLoaded": {
      if (action.page) {
        // (the list it belongs to is gone)
        if (!(action.sharing === "page" ? state.sharing?.cursors : state.transitCursors))
          return state;
        // keep the selection on the same itinerary while the list grows
        const selected = state.itineraries[state.selectedRoute];
        const { sharing } = state;
        const second = action.sharing === "page";
        const split = sharing?.firstCount ?? state.itineraries.length;
        const firstList = state.itineraries.slice(0, split);
        const secondList = state.itineraries.slice(split);
        const other = second ? firstList : secondList;
        const page = sharing?.rentalsFirst
          ? missingTrips(action.itineraries, other)
          : action.itineraries;
        const grown = mergeItineraries(second ? secondList : firstList, page);
        const merged = second ? [...other, ...grown] : [...grown, ...other];
        const cursors = { ...(second ? sharing?.cursors : state.transitCursors) };
        if (action.page === "earlier") cursors.earlier = action.cursors?.earlier;
        else cursors.later = action.cursors?.later;
        return {
          ...state,
          itineraries: merged,
          ...(second
            ? sharing && {
                sharing: { ...withoutPage(sharing, action.page), status: "ready", cursors },
              }
            : {
                transitCursors: cursors,
                ...(sharing && {
                  sharing: {
                    ...sharing,
                    firstCount: grown.length,
                    behind: [...(sharing.behind ?? []), { page: action.page }],
                  },
                }),
              }),
          selectedRoute: Math.max(
            0,
            merged.findIndex((i) => i.id === selected?.id),
          ),
          routeStatus: merged.length ? "ready" : "no-route",
        };
      }
      const next = selectTransitDefault({
        ...state,
        routes: [],
        itineraries: action.itineraries,
        earlyTrips: action.early,
        transitRequestedAt: action.requestedAt ?? 0,
        noTimetable: action.noTimetable,
        ...(action.cursors ? { transitCursors: action.cursors } : {}),
        sharing:
          action.sharing === "loading"
            ? {
                status: "loading",
                firstCount: action.itineraries.length,
                rentalsFirst: action.itineraries.some(usesSharing),
              }
            : undefined,
        atSharing: undefined,
        routeStatus: action.itineraries.length ? "ready" : "no-route",
      });
      const chosen = state.isRouteChosen && state.itineraries[state.selectedRoute];
      // (not one from the first trips of a search before a refresh)
      const isRest = state.earlyTrips && state.transitRequestedAt === next.transitRequestedAt;
      return isRest && chosen ? withChosen(next, chosen) : next;
    }
    case "chancesLoaded": {
      const suggests = [...action.trips.values()].some((c) => c.recommended);
      // (not the same train of a search with another time, or one with the option off)
      const isAsked = ({ chances }: TransitItinerary) =>
        !!chances && "asked" in chances && chances.asked === action.asked;
      // (what is known live goes by the trips' objects: those with nothing new stay the same ones)
      if (!state.itineraries.some(isAsked)) return state;
      const itineraries = state.itineraries.map((it) => {
        if (!isAsked(it)) return it;
        const { chances: _asked, recommended: before, ...trip } = it;
        const { chances, recommended = false } = action.trips.get(it.id) ?? {};
        return {
          ...trip,
          ...(chances ? { chances } : {}),
          ...((suggests ? recommended : before) ? { recommended: true } : {}),
        };
      });
      // Only the first list's own estimates can update its suggestion.
      const split = state.sharing?.firstCount ?? itineraries.length;
      const first = state.itineraries.slice(0, split);
      if (!first.some(isAsked)) return { ...state, itineraries };
      const next = {
        ...state,
        itineraries: [...suggestInTime(itineraries.slice(0, split)), ...itineraries.slice(split)],
      };
      // Don't move a manual selection, one in the second list or one read while paging.
      const follows =
        !state.isRouteChosen && state.selectedRoute < split && !first.some(knownChances);
      return follows ? selectTransitDefault(next, true) : next;
    }
    case "sharingLoaded": {
      const { plan } = action;
      const { sharing } = state;
      if (!sharing) return state;
      if (!plan) return { ...state, sharing: { ...sharing, status: "error" } };
      const cursors = { earlier: plan.earlierCursor, later: plan.laterCursor };
      const added = sharing.rentalsFirst
        ? missingTrips(plan.itineraries, state.itineraries)
        : plan.itineraries.filter(usesSharing);
      return {
        ...state,
        // after the others: their order and the selected one stay as they are
        itineraries: [...state.itineraries, ...added],
        sharing: {
          ...sharing,
          status: "ready",
          cursors,
          chances: added.length ? plan.chances : undefined,
        },
      };
    }
    case "showSharing":
      // (a page of its own, so the small card beside the directions closes)
      return { ...state, view: "directions", atSharing: action.from };
    case "sharedPageFailed":
      // The first list succeeded. A later page can still check the other list with the same cursor.
      return state.sharing
        ? {
            ...state,
            sharing: {
              ...withoutPage(state.sharing, action.page),
              status: action.noRoute ? "ready" : "error",
            },
          }
        : state;
    case "leaveSharing":
      return { ...state, atSharing: undefined };
    case "setFewerTransfers": {
      // Restoring timetable order keeps the chosen trip. After paging, the first or
      // last trip in the list can be outside the requested time.
      const next = { ...state, fewerTransfers: action.on };
      return action.on ? selectTransitDefault(next) : next;
    }
    case "setPreferredModes": {
      const next = { ...state, preferredModes: action.modes };
      const found = next.itineraries.some((it) => usesPreferredMode(it, next));
      return found ? selectTransitDefault(next) : next;
    }
    case "setTransitTime":
      // a walk or ride doesn't depend on the clock (an Outing's time is only its Approach's)
      return state.mode === "transit" || state.mode === "auto"
        ? { ...clearRoutes(state), transitTime: action.time }
        : { ...state, transitTime: action.time };
    case "selectRoute":
      return { ...state, selectedRoute: action.index, isRouteChosen: true };
    case "pickOnMap":
      if (action.index === undefined) {
        const { picking: _picking, ...rest } = state;
        return rest;
      }
      return { ...state, picking: action.index };
    case "startNavigation": {
      if (!state.routes.length) return state;
      const { picking: _picking, ...rest } = state;
      const navigating = {
        ...rest,
        view: "navigating" as const,
        plannedWaypoints: state.waypoints,
        charging: action.charging,
      };
      // Driving now: the route (and every reroute) must use today's traffic and closures, not
      // those of the time the trip was planned for. The new route replaces it when it's there.
      if (state.transitTime.time === undefined) return navigating;
      return {
        ...navigating,
        plannedTransitTime: state.transitTime,
        transitTime: { arriveBy: false },
      };
    }
    case "stopNavigation": {
      const { plannedWaypoints, plannedTransitTime, charging: _charging, ...rest } = state;
      // back to the trip as planned (a reroute replaced the start with the live position)
      const rerouted = plannedWaypoints && plannedWaypoints !== state.waypoints;
      const back = rerouted
        ? { ...clearRoutes(rest), view: "directions" as const, waypoints: plannedWaypoints }
        : { ...rest, view: "directions" as const };
      return plannedTransitTime ? { ...back, transitTime: plannedTransitTime } : back;
    }
    case "setTrafficVisible":
      return { ...state, trafficVisible: action.visible };
    case "openPinnedRoute": {
      // The pinned options apply to this trip only. A track left in this tab may have
      // the same endpoints, but isn't part of the pin.
      const { track: _track, ...rest } = state;
      const beforeTour = { options: state.options, transitTime: state.transitTime };
      return reducer(rest, {
        ...action,
        type: "restore",
        snapshot: { ...action.snapshot, beforeTour },
      });
    }
    case "restore": {
      const {
        gpxPreview: _preview,
        destinationQuery: _query,
        // Back can leave navigation without Stop. The snapshot already has the planned trip.
        plannedTransitTime: _plannedTime,
        plannedWaypoints: _plannedStops,
        charging: _charging,
        rentals: _rentals,
        following: _following,
        atSharing: _at,
        tripImport: _pending,
        place: _place,
        pendingLabel: _label,
        underLabel: _under,
        anchor: _anchor,
        areaCenter: _area,
        areaFrom: _from,
        picking: _picking,
        brand: _brand,
        savedList: _list,
        nearbyIntent: _intent,
        // the lookups of the card of then: a restored card waits only for PlaceView's own
        lookingUp: _lookingUp,
        lookedUp: _lookedUp,
        resolvedFrom: _resolved,
        outing: _outing,
        beforeTour: _beforeTour,
        addPlace: _addPlace,
        ...rest
      } = state;
      // Back restores the trip with this device's personal speeds, and whether to show how sure an
      // arrival is applies to every trip.
      const device = state.beforeTour?.options ?? state.options;
      const { speeds, carFuel, chances } = device;
      const tour = action.snapshot.beforeTour;
      const planned = { ...DEFAULT_ROUTE_OPTIONS, ...action.snapshot.options, speeds, chances };
      // The engine chosen for a link's car can differ from our own vehicle's.
      if (!tour?.linked || !device.ownVehicle) planned.carFuel = carFuel;
      // A reloaded trip can still be ours. Use later edits to that same vehicle.
      const ours = tour?.linked && planned.ownVehicle && planned.ownVehicle === device.ownVehicle;
      const options = tour && !ours ? planned : withOwnVehicle(planned, device);
      const next: AppState = {
        ...rest,
        view: action.snapshot.view,
        overTrip: action.snapshot.overTrip ?? false,
        details: action.snapshot.details ?? false,
        nearbyList: action.snapshot.nearbyList,
        directory: action.snapshot.directory,
        fromDirectory: action.snapshot.fromDirectory ?? false,
        searched: action.snapshot.searched ?? false,
        waypoints: action.snapshot.waypoints,
        startRequest: action.startRequest,
        mode: action.snapshot.mode,
        options,
        reachMinutes: action.snapshot.reachMinutes ?? rest.reachMinutes,
        transitTime: action.snapshot.transitTime ?? initialState.transitTime,
      };
      if (action.snapshot.atSharing !== undefined) next.atSharing = action.snapshot.atSharing;
      if (action.snapshot.gpxPreview && state.gpxPreview) next.gpxPreview = state.gpxPreview;
      if (action.snapshot.place) next.place = action.snapshot.place;
      next.categories = action.snapshot.categories ?? [];
      if (action.snapshot.anchor) next.anchor = action.snapshot.anchor;
      if (action.snapshot.areaCenter) next.areaCenter = action.snapshot.areaCenter;
      if (action.snapshot.areaFrom) next.areaFrom = action.snapshot.areaFrom;
      if (action.snapshot.brand) next.brand = action.snapshot.brand;
      if (action.snapshot.savedList !== undefined) next.savedList = action.snapshot.savedList;
      if (action.snapshot.nearbyIntent) next.nearbyIntent = action.snapshot.nearbyIntent;
      if (action.snapshot.outing) next.outing = action.snapshot.outing;
      if (tour) {
        const before = { ...tour.options, speeds, carFuel, chances };
        // Back to a link may follow another edit. Keep the current defaults for the next trip.
        next.beforeTour = {
          ...tour,
          options: tour.linked ? device : withOwnVehicle(before, device),
        };
      }
      if (next.view === "addPlace") {
        const form = action.snapshot.addPlaceForm?.form;
        if (form !== undefined) next.addPlace = state.addPlaceForms?.[form];
        if (!next.addPlace) next.view = "home";
      }
      // Going back across a change such as EV range won't trigger a new request.
      // Compare the same inputs as RouteController, including incomplete stop rows.
      const page = routeRequestKey(next) === routeRequestKey(state) ? next : clearRoutes(next);
      return action.following ? { ...page, following: action.following } : page;
    }
  }
}

/**
 * Keep the original indices for selection, the map and paging. Trips using a preferred mode
 * come first; "fewer transfers" orders the trips within both groups. Like Android's
 * TransitSearch.
 */
export function transitOrder(state: AppState) {
  const rows = [...state.itineraries.entries()];
  if (state.fewerTransfers) rows.sort(byTransfers(state));
  const preferred = ([, it]: [number, TransitItinerary]) => usesPreferredMode(it, state);
  return [...rows.filter(preferred), ...rows.filter((row) => !preferred(row))];
}

/** Prefer usable public transport within the requested minute before counting transfers. */
function byTransfers(state: AppState) {
  const transit = (it: TransitItinerary) => it.legs.some((leg) => leg.kind === "transit");
  return ([i, a]: [number, TransitItinerary], [j, b]: [number, TransitItinerary]) =>
    Number(a.cancelled) - Number(b.cancelled) ||
    Number(withinTransitTime(b, state)) - Number(withinTransitTime(a, state)) ||
    Number(transit(b)) - Number(transit(a)) ||
    a.transfers - b.transfers ||
    (state.transitTime.arriveBy ? j - i : i - j);
}

/** The plan after its first trips: the one somebody has picked of those stays selected, and in the list. */
function withChosen(state: AppState, { recommended: _, ...chosen }: TransitItinerary): AppState {
  // (its walks may be others by now)
  const ridesOf = ({ legs }: TransitItinerary) =>
    legs.flatMap(({ run }) => (run ? `${run.id} ${run.start}` : [])).join();
  const same = state.itineraries.findIndex((it) => ridesOf(it) === ridesOf(chosen));
  if (same >= 0) return { ...state, selectedRoute: same, isRouteChosen: true };
  const after = state.itineraries.findIndex((it) => it.start > chosen.start);
  const at = after < 0 ? state.itineraries.length : after;
  return {
    ...state,
    itineraries: state.itineraries.toSpliced(at, 0, chosen),
    selectedRoute: at,
    isRouteChosen: true,
    routeStatus: "ready",
    ...(state.sharing && {
      sharing: { ...state.sharing, firstCount: state.sharing.firstCount + 1 },
    }),
  };
}

function selectTransitDefault(state: AppState, onlyFirst = false): AppState {
  const all = transitOrder(state);
  // From the first list, unless only trips in the second use a preferred mode.
  const { sharing } = state;
  const rows = sharing ? all.filter(([index]) => index < sharing.firstCount) : all;
  const prefers = ([, it]: (typeof all)[number]) => usesPreferredMode(it, state);
  const preferred = (onlyFirst || rows.some(prefers) ? rows : all).filter(prefers);
  const choices = preferred.length ? preferred : rows;
  // The one the service suggests. Else (an older one) "arrive by" selects the last connection.
  // With "fewer transfers" on, the latest of the equally simple trips is already at the top.
  const last = state.transitTime.arriveBy && !state.fewerTransfers;
  const suggested = state.fewerTransfers
    ? undefined
    : choices.find(([, it]) => it.recommended && !it.cancelled);
  const choice = suggested ?? (last ? choices.at(-1) : choices[0]);
  return { ...state, selectedRoute: choice?.[0] ?? 0, isRouteChosen: false };
}

/** What counts as sure. */
export const SURE = 0.95;

/** How sure the arrival is, once it is known. */
export const knownChances = ({ chances }: TransitItinerary): Chances | undefined =>
  chances && !("asked" in chances) ? chances : undefined;

/** Walking the whole way is in the list (`withWalk`) and takes no longer than any connection. */
export function isWalkAsQuick(all: TransitItinerary[]): boolean {
  const walk = all.find(({ legs }) => legs.every((l) => l.kind === "walk"));
  return walk !== undefined && all.every((it) => it.durationS >= walk.durationS);
}

/**
 * To be there by a time: the last one to leave that is there in time in 95 of 100 cases, or the
 * surest, of all pages (the service, which has the same rule, only knows the first).
 */
function suggestInTime(all: TransitItinerary[]): TransitItinerary[] {
  const chance = (it: TransitItinerary) => (it.cancelled ? 0 : (knownChances(it)?.inTime ?? 0));
  // (nor does it suggest one where walking is as quick)
  if (isWalkAsQuick(all) || !all.some((it) => chance(it) > 0)) return all;
  const sure = all.filter((it) => chance(it) >= SURE);
  const [top] = sure.length
    ? sure.sort((a, b) => b.start - a.start)
    : all.toSorted((a, b) => chance(b) - chance(a) || b.start - a.start);
  return all.map((it) => {
    const isTop = it.id === top?.id;
    if (isTop === !!it.recommended) return it;
    const { recommended: _before, ...trip } = it;
    return isTop ? { ...trip, recommended: true } : trip;
  });
}

/** One page less to be looked at for the second list. */
function withoutPage(sharing: NonNullable<AppState["sharing"]>, page: TransitPage) {
  const behind = [...(sharing.behind ?? [])];
  const at = behind.findIndex((asked) => asked.page === page);
  if (at >= 0) behind.splice(at, 1);
  return { ...sharing, behind };
}

/** Keep trips common to both answers in the list where they first appeared. */
function missingTrips(trips: TransitItinerary[], shown: TransitItinerary[]) {
  const known = new Set(shown.map((trip) => trip.id));
  return trips.filter((trip) => !known.has(trip.id));
}

/** Itineraries of two pages, without duplicates, sorted by departure. */
function mergeItineraries(a: TransitItinerary[], b: TransitItinerary[]): TransitItinerary[] {
  const byId = new Map([...a, ...b].map((i) => [i.id, i]));
  // (those of a page there may be no answer for)
  for (const it of a) {
    const [chances, again] = [knownChances(it), byId.get(it.id)];
    if (chances && again) byId.set(it.id, { ...again, chances });
  }
  return [...byId.values()].sort((x, y) => x.start - y.start || x.end - y.end);
}

const StateContext = createContext<AppState>(initialState);
const DispatchContext = createContext<Dispatch<Action>>(() => {});

export function AppStateProvider({
  children,
  initial,
}: {
  children: ReactNode;
  initial?: AppState;
}) {
  const [state, dispatch] = useReducer(reducer, initial ?? initialState);
  return (
    <StateContext.Provider value={state}>
      <DispatchContext.Provider value={dispatch}>{children}</DispatchContext.Provider>
    </StateContext.Provider>
  );
}

export const useAppState = () => useContext(StateContext);
export const useDispatch = () => useContext(DispatchContext);
