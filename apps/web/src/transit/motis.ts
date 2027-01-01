import { decodePolyline } from "@openwebmap/shared/polyline";
import { type Credit, namedCredits } from "@openwebmap/shared/transit-attribution";
import type { RouteOptions } from "../directions/valhalla.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { checkShare, withTimeout } from "../lib/http.ts";
import { language, t } from "../lib/i18n.ts";
import { inClosedArea } from "../lib/region.ts";
import type { Place } from "../search/photon.ts";
import { apart } from "./following.ts";
import { keepTransitCredits } from "./sources.ts";

/**
 * Client for public transport routing (MOTIS 2, self-hosted behind /api/transit, see
 * docs/data-sources/transit.md). Typed against a hand-written subset of MOTIS' OpenAPI
 * (v2.11, `/api/v6/*`): only the fields the app reads. Responses are converted into the
 * app's own model below, so the UI doesn't depend on MOTIS' field names.
 *
 * All texts in responses (stop names, headsigns, alerts) come from the operators' feeds:
 * untrusted, only ever rendered as text.
 */

/** Gateway prefix: /api/transit/v6/plan → MOTIS /api/v6/plan (infra/caddy/Caddyfile). */
export const BASE = "/api/transit";

// ---- MOTIS API subset ------------------------------------------------------------------

/** MOTIS `Mode` (street and transit modes). */
export type MotisMode =
  | "WALK"
  | "BIKE"
  | "RENTAL"
  | "CAR"
  | "CAR_PARKING"
  | "CAR_DROPOFF"
  | "ODM"
  | "RIDE_SHARING"
  | "FLEX"
  | "TRANSIT"
  | "TRAM"
  | "SUBWAY"
  | "FERRY"
  | "AIRPLANE"
  | "BUS"
  | "COACH"
  | "RAIL"
  | "HIGHSPEED_RAIL"
  | "LONG_DISTANCE"
  | "NIGHT_RAIL"
  | "REGIONAL_FAST_RAIL"
  | "REGIONAL_RAIL"
  | "SUBURBAN"
  | "FUNICULAR"
  | "AERIAL_LIFT"
  | "OTHER"
  | "METRO"
  | "CABLE_CAR"
  | "AREAL_LIFT";

export interface MotisPlace {
  name: string;
  stopId?: string;
  parentId?: string;
  lat: number;
  lon: number;
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  arrivalTimestampReason?: string;
  departureTimestampReason?: string;
  scheduledTrack?: string;
  track?: string;
  /** e.g. "Bahnsteig Gleis 1" (DELFI) */
  description?: string;
  cancelled?: boolean;
  /** Ours (apps/transit): about boarding or alighting here. */
  notices?: MotisNotice[];
}

export interface MotisAlert {
  headerText?: string;
  descriptionText?: string;
}

/** Ours (apps/transit/src/notices.ts): MOTIS' alerts that apply then, each once, as plain text. */
export interface MotisNotice {
  title: string;
  text?: string;
  from?: string;
  until?: string;
  general?: boolean;
}

export interface MotisLeg {
  /** Ours (apps/transit): second class on the section leaving the boarding stop. */
  secondClassDepartureForecast?: string;
  /** Ours (apps/transit): a step-free walk was asked for, and there is none. */
  steps?: boolean;
  /** Ours: a step-free walk was asked for, and this one couldn't be checked. */
  stepsUnchecked?: boolean;
  /** Ours (`missedChanges`): the way on when the change to this ride fails; none within a day. */
  ifMissed?: { risky?: boolean; stranded?: "midnight" | "night"; itinerary?: MotisItinerary };
  /** Ours: a station exit near the final walk, in the timetable's language. */
  nearbyExit?: string;
  mode: MotisMode;
  from: MotisPlace;
  to: MotisPlace;
  duration: number;
  startTime: string;
  endTime: string;
  scheduledStartTime: string;
  scheduledEndTime: string;
  realTime: boolean;
  distance?: number;
  interlineWithPreviousLeg?: boolean;
  headsign?: string;
  tripTo?: Pick<MotisPlace, "name">;
  routeColor?: string;
  routeTextColor?: string;
  routeType?: number;
  agencyName?: string;
  tripId?: string;
  routeLongName?: string;
  routeShortName?: string;
  tripShortName?: string;
  displayName?: string;
  cancelled?: boolean;
  intermediateStops?: MotisPlace[];
  legGeometry: { points: string; precision: number; length: number };
  notices?: MotisNotice[];
  /** Only from a transit service that doesn't send `notices` yet. */
  alerts?: MotisAlert[];
  /** Shared vehicle (GBFS) for a RENTAL leg. */
  rental?: {
    providerId?: string;
    propulsionType?: string;
    systemName?: string;
    formFactor?: string;
    fromStationName?: string;
    toStationName?: string;
    rentalUriWeb?: string;
    url?: string;
    /** Whose data says where it stands. */
    credit?: unknown;
  };
}

export interface MotisItinerary {
  duration: number;
  startTime: string;
  endTime: string;
  transfers: number;
  legs: MotisLeg[];
  /** Ours (`missedChanges`): the one to suggest, all things weighed (apps/transit/src/changes.ts). */
  recommended?: boolean;
}

/** Stops whose timetable has ended: nobody knows what still runs (apps/transit/src/ended.ts). */
export interface NoTimetable {
  /** The first day without one (YYYY-MM-DD). */
  from: string;
  /** Other departures are there. */
  partly?: boolean;
}

export interface MotisPlanResponse {
  itineraries: MotisItinerary[];
  noTimetable?: NoTimetable;
  direct: MotisItinerary[];
  previousPageCursor?: string;
  nextPageCursor?: string;
  /** Ours (`chances`): the id to ask `/v6/chances` with, once. */
  chancesId?: string;
}

/** Ours: a trip that somebody is on (`POST /v6/follow`, apps/transit/src/strategy/follow.ts). */
interface MotisFollowing {
  /** With the times of now; none: the timetable is another one by now. */
  rides?: MotisLeg[];
  /** The ways from here. None: there. */
  plan?: MotisPlanResponse;
  /** The first of them is what is left of the trip. */
  own?: boolean;
  /** What is known of each ride: for the next question. */
  known?: unknown[];
  /** There is no live data for some of it: that is what was known then. */
  since?: string;
  /** Whether they sit in a vehicle now: then all of the ways start in it. None: there. */
  at?: { aboard: boolean };
}

/** Ours: how sure the arrivals of a plan's `itineraries` are, in their order. */
interface MotisChancesResponse {
  trips: Array<{
    chances?: { likely: string; sure?: string; inTime?: number; guessed?: boolean };
    recommended?: boolean;
  }>;
}

export interface MotisStopTime {
  place: MotisPlace;
  mode: MotisMode;
  realTime: boolean;
  headsign: string;
  tripFrom?: Pick<MotisPlace, "name">;
  tripTo?: Pick<MotisPlace, "name">;
  routeColor?: string;
  routeTextColor?: string;
  routeShortName?: string;
  tripShortName?: string;
  displayName?: string;
  agencyName?: string;
  tripId: string;
  cancelled: boolean;
  tripCancelled: boolean;
  notices?: MotisNotice[];
}

export interface MotisStopTimesResponse {
  stopTimes: MotisStopTime[];
  noTimetable?: NoTimetable;
  place: MotisPlace;
  previousPageCursor?: string;
  nextPageCursor?: string;
}

// ---- App model -------------------------------------------------------------------------

/** Coarse vehicle class for icons and default colours. */
export type VehicleKind = "train" | "subway" | "tram" | "bus" | "ferry" | "plane" | "cable";

/** A service notice of the operator, in its words. */
export interface TransitNotice {
  title: string;
  text?: string;
  /** When it applies, epoch ms; no `until`: until further notice. */
  from?: number;
  until?: number;
  /** About many lines, not about this ride. */
  general: boolean;
}

export interface TransitStop {
  name: string;
  /** Only about boarding or alighting here ("tram 26 doesn't stop here"). */
  notices?: TransitNotice[];
  lngLat: LngLat;
  stopId?: string;
  parentId?: string;
  /** Platform / track (realtime if known, else from the timetable). */
  track?: string;
  /** The track changed compared with the timetable. */
  trackChanged: boolean;
  cancelled: boolean;
  /** Departure (else arrival) time at this stop, epoch ms. */
  time?: number;
}

export interface TransitLeg {
  kind: "walk" | "transit" | "bike" | "car" | "rental";
  /** A shared bike, scooter or car (kind "rental"). */
  rental?: {
    system: string;
    /** GBFS form factor: BICYCLE, CARGO_BICYCLE, SCOOTER_STANDING, SCOOTER_SEATED, CAR, MOPED … */
    formFactor?: string;
    station?: string;
    returnStation?: string;
    electric?: boolean;
    /** The operator's page for this vehicle or station (opened by the user). */
    url?: string;
    /** Whom to name for its data, if the server says. */
    credit?: Credit;
  };
  vehicle?: VehicleKind;
  /** MOTIS' class of the line (transit legs): which tickets cover it (fares.ts). */
  mode?: MotisMode;
  possibleOnCall?: boolean;
  /** The run and the planned times on it (epoch ms), to ask how it goes now (live.ts). */
  run?: { id: string; start: number; end: number };
  from: TransitStop;
  to: TransitStop;
  /** Epoch milliseconds (realtime when known). */
  start: number;
  end: number;
  /** Delay at departure / arrival in minutes (only with realtime data). */
  departureDelayMin?: number;
  arrivalDelayMin?: number;
  realTime: boolean;
  /** Whether that end's time is live, where MOTIS says so: `realTime` is about either of them. */
  departureLive?: boolean;
  arrivalLive?: boolean;
  durationS: number;
  distanceM?: number;
  /** Line label, e.g. "RE 1", "S 6", "ICE 23", "Bus 132". */
  line?: string;
  headsign?: string;
  agency?: string;
  /** CSS colours (#rrggbb). */
  color?: string;
  textColor?: string;
  /** Stay seated: the vehicle continues as another line. */
  stayOn: boolean;
  secondClassDepartureForecast?: "manySeatsAvailable" | "fewSeatsAvailable" | "standingRoomOnly";
  /** A walk with steps or an escalator: no step-free way (wheelchair) was found. */
  steps?: boolean;
  /** A walk that couldn't be checked for steps (wheelchair). */
  stepsUnchecked?: boolean;
  nearbyExit?: string;
  /** What happens when the change to this ride fails. */
  ifMissed?: {
    /** Alone or with the trip's others it is likely to cost much time: said in the list too. */
    risky: boolean;
    /**
     * Nobody gets there in time any more: not before midnight, or planned for the night (0:00 to
     * 5:00) and an hour later or more (apps/transit/src/changes.ts has the rule).
     */
    stranded?: "midnight" | "night";
    /** The way on to the destination, by any line. None: there is no other within a day. */
    trip?: TransitItinerary;
  };
  /** The ride by the timetable, to ask how it does now. */
  ride?: {
    tripId: string;
    fromStopId: string;
    departure: string;
    toStopId: string;
    arrival: string;
    /** Their stations: live, it may stop at another platform. */
    fromParentId?: string;
    toParentId?: string;
  };
  intermediateStops: TransitStop[];
  shape: LngLat[];
  cancelled: boolean;
  notices: TransitNotice[];
}

export interface TransitItinerary {
  id: string;
  start: number;
  end: number;
  durationS: number;
  transfers: number;
  legs: TransitLeg[];
  /** Any leg has realtime data. */
  realTime: boolean;
  cancelled: boolean;
  /** The service suggests this one: soon there, few changes, little lost if one fails. */
  recommended?: boolean;
  /** Found with walks of up to 45 min to and from the stops. */
  longWalk?: boolean;
  /** How sure the arrival is: `asked` for with this id, or there. */
  chances?: { asked: string } | Chances;
}

/**
 * When one gets there, whatever happens to its changes (`GET /v6/chances`,
 * apps/transit/src/strategy/chances.ts). Epoch ms.
 */
export interface Chances {
  /** There by then in half of the cases. */
  likely: number;
  /** There by then in 95 of 100; none: that can't be said. */
  sure?: number;
  /** To be there by a time: the chance of it, 0 to 1. */
  inTime?: number;
  /** Delays aren't measured for all of it. */
  guessed: boolean;
}

/** What `GET /v6/chances` says about a trip. */
export interface TripChances {
  chances?: Chances;
  recommended?: boolean;
}

export interface TransitPlan {
  itineraries: TransitItinerary[];
  /** What to ask for the chances of its trips with, and their ids in the service's order. */
  chances?: { id: string; trips: string[] };
  /** Walking the whole way (if MOTIS found that reasonable). */
  walk?: TransitItinerary;
  earlierCursor?: string;
  laterCursor?: string;
  noTimetable?: NoTimetable;
}

/** A row of a stop's board: something that leaves there or, on the board of arrivals, gets there. */
export interface Departure {
  id: string;
  tripId: string;
  stationId?: string;
  /** Of the board of arrivals: the times are those, and `origin` is where it comes from. */
  arrival: boolean;
  /** Planned and expected departure or arrival (epoch ms). */
  scheduled: number;
  expected: number;
  delayMin?: number;
  realTime: boolean;
  line: string;
  /** What the board can be filtered by: the line, or "ICE" for the ICE 104. */
  service: string;
  headsign: string;
  origin: string;
  vehicle: VehicleKind;
  color?: string;
  textColor?: string;
  track?: string;
  trackChanged: boolean;
  cancelled: boolean;
  /** Name of the stop/platform group it leaves from (stations have several). */
  stopName: string;
  notices: TransitNotice[];
}

// ---- Parsing (pure) --------------------------------------------------------------------

const STREET_MODES: Partial<Record<MotisMode, TransitLeg["kind"]>> = {
  WALK: "walk",
  BIKE: "bike",
  RENTAL: "rental",
  CAR: "car",
  CAR_PARKING: "car",
  CAR_DROPOFF: "car",
};

export function vehicleKind(mode: MotisMode): VehicleKind {
  switch (mode) {
    case "SUBWAY":
    case "METRO":
      return "subway";
    case "TRAM":
      return "tram";
    case "BUS":
    case "COACH":
    case "ODM":
    case "RIDE_SHARING":
    case "FLEX":
      return "bus";
    case "FERRY":
      return "ferry";
    case "AIRPLANE":
      return "plane";
    case "FUNICULAR":
    case "AERIAL_LIFT":
    case "AREAL_LIFT":
    case "CABLE_CAR":
      return "cable";
    default:
      return "train";
  }
}

/** Colours for lines without a GTFS route_color (one per vehicle class). */
export const DEFAULT_LINE_COLORS: Record<VehicleKind, string> = {
  train: "#475569",
  subway: "#1d4ed8",
  tram: "#be123c",
  bus: "#7c3aed",
  ferry: "#0e7490",
  plane: "#334155",
  cable: "#a16207",
};

/** GTFS colours come as "RRGGBB" (sometimes with "#"); anything else is ignored. */
export function cssColor(gtfs: string | undefined): string | undefined {
  if (!gtfs) return undefined;
  const hex = gtfs.replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : undefined;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** WCAG contrast ratio of two "#rrggbb" colours (1–21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `bg`. */
export function contrastText(bg: string): string {
  return contrastRatio(bg, "#000000") >= contrastRatio(bg, "#ffffff") ? "#000000" : "#ffffff";
}

/**
 * The feed's text colour if it can be read on the line colour (small badge text: WCAG's
 * 4.5:1), else black or white. White on an orange "RE 5" badge measured 2.96:1.
 */
export function lineTextColor(bg: string, feed: string | undefined): string {
  return feed && contrastRatio(bg, feed) >= 4.5 ? feed : contrastText(bg);
}

const TRAIN_CLASS: Partial<Record<MotisMode, string>> = {
  HIGHSPEED_RAIL: "ICE",
  LONG_DISTANCE: "IC",
};

/**
 * Line label as people know it: "RE 1", "S 6", "ICE 104", "Intercity", "132".
 * - DELFI gives DB long-distance trains only their line number ("43"); passengers know the
 *   train number ("ICE 104", from trip_short_name "000104") from the departure boards.
 * - Short codes are spaced like on the trains: "RB48" → "RB 48", "S12" → "S 12".
 */
export function lineLabel(
  leg: Pick<MotisLeg, "displayName" | "routeShortName" | "tripShortName" | "mode">,
): string {
  // some feeds name unknown lines "?" (trains of mode OTHER at Amsterdam Centraal): no name,
  // the chip shows the vehicle alone
  const name = (v: string | undefined) => (v?.trim() === "?" ? "" : v);
  const raw = (
    name(leg.displayName) ||
    name(leg.routeShortName) ||
    name(leg.tripShortName) ||
    ""
  ).trim();
  const cls = TRAIN_CLASS[leg.mode];
  if (cls && /^\d+$/.test(raw)) {
    const train = leg.tripShortName?.replace(/^0+/, "");
    return `${cls} ${train && /^\d+$/.test(train) ? train : raw}`;
  }
  const code = /^([A-Z]{1,3})(\d{1,4})$/.exec(raw);
  return code ? `${code[1]} ${code[2]}` : raw;
}

/**
 * A platform word some publishers write into the code ("Gl. 3", "Gl3", "Bstg. B", "Pos. 4",
 * "Plattform 3"): the label adds one in the user's language. Only before a number or a single
 * letter, so that "Gleis", "Gl-ZB" and "Post" stay as they are.
 */
const PLATFORM_WORD =
  /^(?:gleis|gl|bussteig|bstg|steig|stg|platt?form|pl|pos|quai)(?:\.?\s*(?=\d)|[.\s]\s*(?=[a-z]$))/i;

/**
 * Platform to show. DELFI's platform_code is sometimes an internal number ("85") while the
 * stop's description has the real one ("Bahnsteig Gleis 1"); "Gleis 17+18" with track 18
 * keeps the more precise "18".
 */
export function platformOf(
  p: Pick<MotisPlace, "track" | "scheduledTrack" | "description">,
): string | undefined {
  const track = (p.track || p.scheduledTrack)?.trim().replace(PLATFORM_WORD, "") || undefined;
  // moved to another platform: that one, whatever the stop's description says of the planned one
  if (p.track && p.scheduledTrack && p.track !== p.scheduledTrack) return track;
  const m = /\bGleis\s+(\d+[a-z]?(?:\s*[+/]\s*\d+[a-z]?)*)/i.exec(p.description ?? "");
  if (m?.[1]) {
    const named = m[1].split(/\s*[+/]\s*/);
    if (!track || !named.includes(track)) return named.join("/");
  }
  return track;
}

/** Headsigns that don't say where the vehicle goes (DELFI: "Hauptbahnhof"). */
const VAGUE_HEADSIGN = /^(hauptbahnhof|hbf|bahnhof|bf|centraal|centrum|zentrum|zob)$/i;

/** The headsign, or the trip's last stop when the headsign alone is ambiguous. */
export function headsignOf(headsign: string | undefined, tripTo: string | undefined): string {
  const h = (headsign ?? "").trim();
  if (tripTo && (!h || VAGUE_HEADSIGN.test(h))) return tripTo;
  return h;
}

function delayMin(actual: string | undefined, scheduled: string | undefined): number | undefined {
  if (!actual || !scheduled) return undefined;
  return Math.round((Date.parse(actual) - Date.parse(scheduled)) / 60_000);
}

function stopOf(p: MotisPlace): TransitStop {
  const stop: TransitStop = {
    name: p.name,
    lngLat: [p.lon, p.lat],
    trackChanged: Boolean(p.track && p.scheduledTrack && p.track !== p.scheduledTrack),
    cancelled: p.cancelled === true,
  };
  if (p.stopId) stop.stopId = p.stopId;
  if (p.parentId?.trim()) stop.parentId = p.parentId;
  const time = Date.parse(p.departure ?? p.arrival ?? "");
  if (Number.isFinite(time)) stop.time = time;
  const track = platformOf(p);
  if (track) stop.track = track;
  if (p.notices?.length) stop.notices = noticesOf(p.notices);
  return stop;
}

function noticesOf(list: MotisNotice[] = []): TransitNotice[] {
  return list.map(({ title, text, from, until, general }) => ({
    title,
    ...(text ? { text } : {}),
    ...(from ? { from: Date.parse(from) } : {}),
    ...(until ? { until: Date.parse(until) } : {}),
    general: general === true,
  }));
}

/** The headlines alone: all a transit service from before `notices` has that can be shown as it is. */
function headlines(alerts: MotisAlert[] = []): TransitNotice[] {
  const titles = alerts.map((a) => (a.headerText || a.descriptionText || "").trim());
  return [...new Set(titles)].filter(Boolean).map((title) => ({ title, general: false }));
}

// Same clues as the planner (longwalks.ts). A bus name alone is only a reason to check.
const ON_CALL_NAME = /ruf-?(?:bus|taxi)|anruf|taxi-?bus|bedarfsverkehr/i;
// No lookbehind on the web (Safari before 16.4).
const ON_CALL_CODE = /(?:^|\P{L})A[SL]T(?!\p{L})/u;

export function parseLeg(leg: MotisLeg): TransitLeg {
  const street = STREET_MODES[leg.mode];
  const out: TransitLeg = {
    kind: street ?? "transit",
    from: stopOf(leg.from),
    to: stopOf(leg.to),
    start: Date.parse(leg.startTime),
    end: Date.parse(leg.endTime),
    realTime: leg.realTime,
    durationS: leg.duration,
    stayOn: leg.interlineWithPreviousLeg === true,
    intermediateStops: (leg.intermediateStops ?? []).map(stopOf),
    shape: leg.legGeometry.points
      ? decodePolyline(leg.legGeometry.points, leg.legGeometry.precision)
      : [
          [leg.from.lon, leg.from.lat],
          [leg.to.lon, leg.to.lat],
        ],
    cancelled: leg.cancelled === true,
    notices: leg.notices ? noticesOf(leg.notices) : headlines(leg.alerts),
  };
  if (leg.distance !== undefined) out.distanceM = leg.distance;
  if (leg.steps === true) out.steps = true;
  else if (leg.stepsUnchecked === true) out.stepsUnchecked = true;
  if (street === "walk" && leg.nearbyExit?.trim()) out.nearbyExit = leg.nearbyExit.trim();
  if (leg.mode === "RENTAL") {
    const r = leg.rental ?? {};
    const url = [r.rentalUriWeb, r.url].find((u) => u?.startsWith("https://"));
    const [credit] = namedCredits([r.credit]);
    out.rental = {
      system: r.systemName ?? "",
      ...(r.formFactor ? { formFactor: r.formFactor } : {}),
      ...(r.fromStationName ? { station: r.fromStationName } : {}),
      ...(r.toStationName ? { returnStation: r.toStationName } : {}),
      ...(r.propulsionType === "ELECTRIC_ASSIST" || r.propulsionType === "ELECTRIC"
        ? { electric: true }
        : {}),
      ...(url ? { url } : {}),
      ...(credit ? { credit } : {}),
    };
  }
  if (!street) {
    const vehicle = vehicleKind(leg.mode);
    out.vehicle = vehicle;
    out.mode = leg.mode;
    if (leg.tripId && leg.from.stopId && leg.to.stopId) {
      out.ride = {
        tripId: leg.tripId,
        fromStopId: leg.from.stopId,
        departure: leg.scheduledStartTime ?? leg.startTime,
        toStopId: leg.to.stopId,
        arrival: leg.scheduledEndTime ?? leg.endTime,
        ...(leg.from.parentId?.trim() ? { fromParentId: leg.from.parentId } : {}),
        ...(leg.to.parentId?.trim() ? { toParentId: leg.to.parentId } : {}),
      };
    }
    if (leg.mode === "BUS") {
      const names = `${leg.headsign ?? ""}|${leg.displayName ?? ""}|${leg.routeLongName ?? ""}`;
      if (ON_CALL_NAME.test(names) || ON_CALL_CODE.test(names)) out.possibleOnCall = true;
    }
    if (leg.tripId) {
      const { tripId: id, scheduledStartTime, scheduledEndTime } = leg;
      out.run = { id, start: Date.parse(scheduledStartTime), end: Date.parse(scheduledEndTime) };
    }
    const line = lineLabel(leg);
    if (line) out.line = line;
    const headsign = headsignOf(leg.headsign, leg.tripTo?.name);
    if (headsign) out.headsign = headsign;
    if (leg.agencyName) out.agency = leg.agencyName;
    if (leg.ifMissed) {
      const way = leg.ifMissed.itinerary;
      out.ifMissed = {
        risky: leg.ifMissed.risky === true,
        ...(leg.ifMissed.stranded ? { stranded: leg.ifMissed.stranded } : {}),
        ...(way ? { trip: parseItinerary(way) } : {}),
      };
    }
    const forecast = leg.secondClassDepartureForecast;
    if (
      !out.cancelled &&
      !out.from.cancelled &&
      (forecast === "manySeatsAvailable" ||
        forecast === "fewSeatsAvailable" ||
        forecast === "standingRoomOnly")
    )
      out.secondClassDepartureForecast = forecast;
    const color = cssColor(leg.routeColor) ?? DEFAULT_LINE_COLORS[vehicle];
    out.color = color;
    out.textColor = lineTextColor(color, cssColor(leg.routeTextColor));
    const isLive = (why: string) => why !== "NO_RT_DATA";
    const { departureTimestampReason: dep } = leg.from;
    const { arrivalTimestampReason: arr } = leg.to;
    if (dep) out.departureLive = isLive(dep);
    if (arr) out.arrivalLive = isLive(arr);
    // (without live data only one that was known before is late: /v6/follow)
    const late = {
      departure: delayMin(leg.startTime, leg.scheduledStartTime),
      arrival: delayMin(leg.endTime, leg.scheduledEndTime),
    };
    if (late.departure !== undefined && (leg.realTime || late.departure))
      out.departureDelayMin = late.departure;
    if (late.arrival !== undefined && (leg.realTime || late.arrival))
      out.arrivalDelayMin = late.arrival;
  }
  return out;
}

/**
 * A walk from a stop to that same stop: the same id, or with no way walked (no distance and no
 * line, or a distance under a metre: the transit service's walk to a stop as the destination)
 * between two ends a few metres apart or of one name (MOTIS' change of platform at one
 * station, "Köln Messe/Deutz Bf" to "Köln Messe/Deutz Bf"). Two stops with a way walked between
 * them are two stops, however close and whatever they are called. The Android app's
 * `sameStop` does the same.
 */
function sameStop(a: TransitStop, b: TransitStop, walk: MotisLeg | undefined): boolean {
  const noWay = walk?.distance == null ? !walk?.legGeometry.points : walk.distance < 1;
  return (
    (!!a.stopId && a.stopId === b.stopId) ||
    (noWay && (distanceM(a.lngLat, b.lngLat) < 10 || (!!a.name && a.name === b.name)))
  );
}

export function parseItinerary(it: MotisItinerary): TransitItinerary {
  // MOTIS adds 0-minute walks between two legs at the same stop; they only add noise. Not
  // one that has steps or couldn't be checked (a step-free plan): short as it is, it is the
  // stairs out of the station
  const legs = it.legs
    .map(parseLeg)
    // (a placeholder walks from a stop to that same stop; a real 45 s walk across the road
    // to another stop, or from the last stop to the door, stays)
    .filter(
      (l, i, all) =>
        !(
          l.kind === "walk" &&
          l.durationS < 60 &&
          all.length > 1 &&
          i > 0 &&
          sameStop(l.from, l.to, it.legs[i])
        ) ||
        l.steps === true ||
        l.stepsUnchecked === true,
    );
  const start = Date.parse(it.startTime);
  const end = Date.parse(it.endTime);
  return {
    // Direct rentals from different providers can have the same departure and modes.
    id: [it.startTime, ...it.legs.map((l) => l.tripId ?? l.rental?.providerId ?? l.mode)].join("|"),
    start,
    end,
    durationS: it.duration,
    transfers: it.transfers,
    legs,
    realTime: legs.some((l) => l.realTime),
    cancelled: legs.some((l) => l.cancelled),
    ...(it.recommended === true ? { recommended: true } : {}),
  };
}

export function parsePlan(res: MotisPlanResponse): TransitPlan {
  const trips = res.itineraries.map(parseItinerary);
  const plan: TransitPlan = {
    itineraries: trips
      // only itineraries that use transit; walking the whole way is `walk`
      .filter((it) => it.legs.some((l) => l.kind === "transit"))
      .map(
        (it): TransitItinerary =>
          res.chancesId ? { ...it, chances: { asked: res.chancesId } } : it,
      ),
  };
  if (res.chancesId) plan.chances = { id: res.chancesId, trips: trips.map((it) => it.id) };
  const walk = res.direct.find((d) => d.legs.every((l) => l.mode === "WALK"));
  if (walk) plan.walk = parseItinerary(walk);
  // a shared bike or scooter the whole way is a real option next to the connections
  const rideBest = res.direct
    .filter((d) => d.legs.some((l) => l.mode === "RENTAL"))
    .sort((a, b) => a.duration - b.duration)[0];
  if (rideBest) {
    plan.itineraries.push(parseItinerary(rideBest));
    plan.itineraries.sort((a, b) => a.end - b.end || a.start - b.start);
  }
  if (res.previousPageCursor) plan.earlierCursor = res.previousPageCursor;
  if (res.nextPageCursor) plan.laterCursor = res.nextPageCursor;
  if (res.noTimetable) plan.noTimetable = res.noTimetable;
  return plan;
}

/**
 * The connections to list, by departure: with the walk the whole way when none is faster. One
 * with steps (wheelchair) only when there is nothing else.
 */
export function withWalk({ itineraries, walk }: TransitPlan): TransitItinerary[] {
  if (!walk || itineraries.some((it) => it.durationS < walk.durationS)) return itineraries;
  if (itineraries.length && walk.legs.some((l) => l.steps || l.stepsUnchecked)) return itineraries;
  const after = itineraries.findIndex((it) => it.start >= walk.start);
  return itineraries.toSpliced(after < 0 ? itineraries.length : after, 0, walk);
}

/** "ICE" of the ICE 104 and "TGV" of the TGV 6607: numbers of trains, not of lines. */
function serviceOf(line: string, tripShortName: string | undefined): string {
  const [, name, number] = /^(.*\S) (\d+)$/.exec(line) ?? [];
  return name && number === tripShortName?.replace(/^0+/, "") ? name : line;
}

export function parseDepartures(res: MotisStopTimesResponse, arrival = false): Departure[] {
  return res.stopTimes.map((st) => {
    const p = st.place;
    const planned = arrival ? p.scheduledArrival : p.scheduledDeparture;
    const current = arrival ? p.arrival : p.departure;
    const line = lineLabel(st);
    const vehicle = vehicleKind(st.mode);
    const color = cssColor(st.routeColor) ?? DEFAULT_LINE_COLORS[vehicle];
    const dep: Departure = {
      id: `${st.tripId}|${planned ?? ""}|${p.stopId ?? ""}`,
      tripId: st.tripId,
      stationId: p.parentId || p.stopId,
      arrival,
      scheduled: Date.parse(planned ?? current ?? ""),
      expected: Date.parse(current ?? planned ?? ""),
      realTime: st.realTime,
      line,
      service: serviceOf(line, st.tripShortName),
      headsign: headsignOf(st.headsign, st.tripTo?.name),
      origin: st.tripFrom?.name ?? "",
      vehicle,
      color,
      textColor: lineTextColor(color, cssColor(st.routeTextColor)),
      trackChanged: Boolean(p.track && p.scheduledTrack && p.track !== p.scheduledTrack),
      cancelled: st.cancelled || st.tripCancelled,
      stopName: p.name,
      notices: noticesOf(st.notices),
    };
    const track = platformOf(p);
    if (track) dep.track = track;
    if (st.realTime) {
      const d = delayMin(current, planned);
      if (d !== undefined) dep.delayMin = d;
    }
    return dep;
  });
}

// As on Android, MOTIS gives each event its own source. A prediction can be on time
// and a trip with live updates can still have calls with only the timetable.
function callTime(schedule?: string, time?: string, reason?: string) {
  const scheduled = Date.parse(schedule ?? "");
  const updated = Date.parse(time ?? "");
  const estimated =
    reason === "PREDICTED" ||
    reason === "PROPAGATED" ||
    (reason === "INCONSISTENT_RT" && updated !== scheduled);
  return {
    scheduled: Number.isFinite(scheduled) ? scheduled : undefined,
    actual: reason === "OBSERVED" && Number.isFinite(updated) ? updated : undefined,
    estimated: estimated && Number.isFinite(updated) ? updated : undefined,
  };
}

export function parseTripStops(trip: MotisItinerary, departure: Departure) {
  const [leg] = trip.legs;
  if (!leg || trip.legs.length !== 1 || !departure.stationId) return null;
  // A through train comes back under its first trip id even when asked for a later one.
  // The station (platforms can change) and scheduled time identify the visit on a loop.
  const places = [leg.from, ...(leg.intermediateStops ?? []), leg.to];
  const matches = places.filter(
    (p) =>
      (p.parentId || p.stopId) === departure.stationId &&
      Date.parse((departure.arrival ? p.scheduledArrival : p.scheduledDeparture) ?? "") ===
        departure.scheduled,
  );
  if (matches.length !== 1 || !matches[0]) return null;
  return {
    boarding: places.indexOf(matches[0]),
    calls: places.map((p) => ({
      ...stopOf(p),
      cancelled: !!(leg.cancelled || p.cancelled),
      arrival: callTime(p.scheduledArrival, p.arrival, p.arrivalTimestampReason),
      departure: callTime(p.scheduledDeparture, p.departure, p.departureTimestampReason),
    })),
  };
}

// ---- Requests --------------------------------------------------------------------------

export class TransitError extends Error {
  readonly noRoute: boolean;
  /** Too many trips are being planned: it works again in a moment. */
  readonly busy: boolean;
  constructor(message: string, noRoute: boolean, busy = false) {
    super(message);
    this.name = "TransitError";
    this.noRoute = noRoute;
    this.busy = busy;
  }
}

export interface TransitQuery {
  from: LngLat;
  to: LngLat;
  /** Epoch ms; undefined = now. */
  time?: number;
  arriveBy: boolean;
  /** Paging cursor from a previous plan (earlier/later connections). */
  cursor?: string;
  /** Fewer, cheaper results (for the duration on the mode tab). */
  quick?: boolean;
  /** Shared bikes and scooters (GBFS) before, after or instead of transit. */
  sharing?: boolean;
  /** Walks of up to 45 min to and from the stops (see `planTransit`). */
  longWalk?: boolean;
  /** Step-free walks to the first and from the last stop (MOTIS' wheelchair profile). */
  wheelchair?: boolean;
  /** Local and regional transport only (REGIONAL_MODES). */
  regionalOnly?: boolean;
  excludedModes?: VehicleKind[];
  /** Own bike along: only trips that carry bikes (MOTIS' `requireBikeTransport`). */
  bike?: boolean;
  /** What each missed change costs, and which connection to suggest (more work for the server). */
  missedChanges?: boolean;
  /** Drive to a park-and-ride car park first (the transit service's CAR at the start). */
  parkRide?: boolean;
  /** How sure the arrivals are will be asked for (`fetchChances`). */
  chances?: boolean;
}

/** The parts of a plan the route options set (all the panels ask with the same ones). */
export function optionsQuery(o: RouteOptions) {
  return {
    ...(o.sharing ? { sharing: true } : {}),
    ...(o.wheelchair ? { wheelchair: true } : {}),
    ...(o.excludedModes.length ? { excludedModes: o.excludedModes } : {}),
    ...(o.regionalOnly ? { regionalOnly: true } : {}),
    ...(o.bikeOnBoard ? { bike: true } : {}),
    // the walk from the car park isn't checked for steps: not in a wheelchair
    ...(o.parkRide && !o.wheelchair ? { parkRide: true } : {}),
  };
}

/**
 * Everything but high-speed and long-distance trains (ICE, IC/EC, FlixTrain), night trains,
 * long-distance coaches (FlixBus) and planes: what tickets such as the Deutschlandticket
 * cover. MOTIS takes the modes to use; the class of a line is its GTFS route_type: DELFI
 * sets it for Germany, and for the Dutch and Luxembourg feeds (every train plain rail there)
 * import-transit.sh re-types the international trains (`classify_routes`). Per feed, and
 * the lines that are classed wrongly: docs/data-sources/transit.md, "Local and regional
 * transport only". Kotlin port: core/api/Transit.kt.
 */
export const REGIONAL_MODES: MotisMode[] = [
  "TRAM",
  "SUBWAY",
  // In a MOTIS request METRO also allows SUBURBAN, even when trains are excluded.
  "FERRY",
  "BUS",
  "REGIONAL_FAST_RAIL",
  "REGIONAL_RAIL",
  "SUBURBAN",
  "FUNICULAR",
  "AERIAL_LIFT",
  "CABLE_CAR",
  "OTHER",
];

/** Plans and areas use the same modes. Undefined means all, an empty string means none. */
export function allowedModes({
  regionalOnly,
  excludedModes,
}: Pick<TransitQuery, "regionalOnly" | "excludedModes">): string | undefined {
  if (!excludedModes?.length) return regionalOnly ? REGIONAL_MODES.join(",") : undefined;
  const modes = regionalOnly ? REGIONAL_MODES : Object.values(MODES_OF).join(",").split(",");
  return modes.filter((m) => !excludedModes.includes(vehicleKind(m as MotisMode))).join(",");
}

/** Marks our cursors of a plan with long walks: its pages need the same limits. */
const LONG_WALK = "long:";

export const latLon = ([lon, lat]: LngLat) => `${lat.toFixed(6)},${lon.toFixed(6)}`;

/** Shared bikes and scooters are no option in a wheelchair, nor with a bike of one's own. */
const asksForSharing = (q: TransitQuery) => !!q.sharing && !q.wheelchair && !q.bike;

export function planUrl(query: TransitQuery): string {
  const q = { ...query, sharing: asksForSharing(query) };
  const long = q.longWalk || q.cursor?.startsWith(LONG_WALK);
  const walk = long ? "2700" : "900";
  const params = new URLSearchParams({
    fromPlace: latLon(q.from),
    toPlace: latLon(q.to),
    arriveBy: String(q.arriveBy),
    // walk up to 15 min to the first and from the last stop (45 min when that finds nothing)
    maxPreTransitTime: walk,
    maxPostTransitTime: walk,
    directModes: q.sharing ? "WALK,RENTAL" : "WALK",
    // with rental vehicles MOTIS searches every bike/scooter route up to this long, which is
    // slow (7 s for 60 min, 3 s for 30 min in Berlin, 2–3× that under load)
    maxDirectTime: q.sharing ? "1200" : "3600",
    // stop names, track numbers … in the UI language where feeds have translations
    language,
    numItineraries: q.quick ? "1" : "5",
    searchWindow: q.quick ? "1800" : "3600",
    detailedTransfers: "false",
    joinInterlinedLegs: "false",
  });
  if (q.time !== undefined) params.set("time", new Date(q.time).toISOString());
  if (q.cursor) params.set("pageCursor", q.cursor.replace(LONG_WALK, ""));
  if (q.sharing) {
    // we name the publisher on each rental leg (without this only those old apps name come)
    params.set("credits", "1");
    params.set("preTransitModes", "WALK,RENTAL");
    params.set("postTransitModes", "WALK,RENTAL");
  }
  if (q.wheelchair) params.set("pedestrianProfile", "WHEELCHAIR");
  const modes = allowedModes(q);
  if (modes !== undefined) params.set("transitModes", modes);
  if (q.bike) params.set("requireBikeTransport", "true");
  if (q.missedChanges) params.set("missedChanges", "true");
  if (q.chances) params.set("chances", "true");
  // the car stays at the car park: only at the start (shared vehicles stay at the end)
  if (q.parkRide && !q.wheelchair)
    params.set("preTransitModes", q.sharing ? "WALK,RENTAL,CAR" : "WALK,CAR");
  return `${BASE}/v6/plan?${params}`;
}

export async function getJson<T>(
  url: string,
  signal?: AbortSignal,
  timeoutMs?: number,
  body?: string,
): Promise<T> {
  const post = body ? { method: "POST", body } : {};
  const res = await fetch(url, { signal: withTimeout(signal, timeoutMs), ...post });
  // (the service's "too many plans, try later")
  checkShare(res);
  if (!res.ok) {
    // MOTIS answers 4xx when a place can't be matched to the network / is outside the data;
    // 503 is the service's "busy": too many plans, of everyone's
    throw new TransitError(
      `transit ${res.status}`,
      res.status >= 400 && res.status < 500,
      res.status === 503,
    );
  }
  const answer = await res.json();
  keepTransitCredits(answer);
  return answer as T;
}

/**
 * Car parks OSM marks for hikers (hiking=yes) within `radiusM`, from the transit service's
 * car parks (scripts/data/build-overlays.sh); search doesn't know the tag.
 */
export async function hikersCarParks(
  near: LngLat,
  radiusM: number,
  signal?: AbortSignal,
): Promise<Place[]> {
  const [lon, lat] = near;
  const list = await getJson<
    Array<{ id: string; name: string; lat: number; lon: number; hiking: boolean }>
  >(
    `${BASE}/v1/carparks?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&radius=${Math.round(radiusM)}`,
    signal,
    10_000,
  );
  return list
    .filter((c) => c.hiking)
    .map((c) => ({
      id: `carpark:${c.id}`,
      name: c.name || t("outingHikersParking"),
      lngLat: [c.lon, c.lat] as LngLat,
      category: "amenity=parking",
      hiking: true,
    }));
}

/** The service would still answer with a walk or ride between two stops in the same closed area. */
async function refuseClosed(from: LngLat, to: LngLat): Promise<void> {
  if (await inClosedArea([from, to])) throw new TransitError("a stop is in a closed area", true);
}

/** Empty access modes skip timetable routing. The service still routes both walks. */
export async function directRentals(from: LngLat, to: LngLat, signal: AbortSignal) {
  await refuseClosed(from, to);
  const params = new URLSearchParams({
    fromPlace: latLon(from),
    toPlace: latLon(to),
    preTransitModes: "",
    postTransitModes: "",
    directModes: "RENTAL",
    maxDirectTime: "3600",
    credits: "1",
  });
  const { direct } = await getJson<MotisPlanResponse>(`${BASE}/v6/plan?${params}`, signal, 30_000);
  const types = new Set(["BICYCLE", "CARGO_BICYCLE", "SCOOTER_STANDING", "SCOOTER_SEATED"]);
  return direct
    .filter(({ legs }) => legs.some((l) => types.has(l.rental?.formFactor ?? "")))
    .map(parseItinerary);
}

/** One plan request, without planTransit's second try with long walks. */
export async function planOnce(q: TransitQuery, signal?: AbortSignal): Promise<TransitPlan> {
  await refuseClosed(q.from, q.to);
  // An empty list can mean "all" to a planner. Never relax an exclusion.
  if (allowedModes(q) === "") return { itineraries: [] };
  // shared bikes and scooters make MOTIS search many more ways: give it longer
  return parsePlan(
    await getJson<MotisPlanResponse>(planUrl(q), signal, q.sharing ? 30_000 : undefined),
  );
}

/**
 * Plans a trip. When no connection starts within a 15 min walk (the middle of Tempelhofer
 * Feld, a village far from the next stop), asks again with walks of up to 45 min: a long
 * walk to the train beats "no route".
 */
export async function planTransit(
  q: TransitQuery,
  signal?: AbortSignal,
  /** An Outing can hold the expensive retry until it knows the day and destination. */
  beforeLongWalk?: () => Promise<void> | void,
): Promise<TransitPlan> {
  const ask = (query: TransitQuery) => planOnce(query, signal);
  const plan = await ask(q);
  const mark = (cursor: string | undefined) => (cursor ? `${LONG_WALK}${cursor}` : undefined);
  const far = (its: TransitItinerary[]) => its.map((it) => ({ ...it, longWalk: true }));
  if (q.cursor?.startsWith(LONG_WALK)) {
    // a page of a plan with long walks: the pages after it need the same limits
    const { earlierCursor: e, laterCursor: l, ...rest } = plan;
    const [earlier, later] = [mark(e), mark(l)];
    return {
      ...{ ...rest, itineraries: far(rest.itineraries) },
      ...(earlier ? { earlierCursor: earlier } : {}),
      ...(later ? { laterCursor: later } : {}),
    };
  }
  if (plan.itineraries.length || q.cursor || q.longWalk) return plan;
  if (beforeLongWalk) {
    await beforeLongWalk();
    signal?.throwIfAborted();
  }
  let long: TransitPlan;
  try {
    long = await ask({ ...q, longWalk: true });
  } catch (err) {
    // the second question failing: the walk the first one found is still a way there
    if (plan.walk && !(err instanceof DOMException && err.name === "AbortError")) return plan;
    throw err;
  }
  if (!long.itineraries.length) return plan;
  const earlierCursor = mark(long.earlierCursor);
  const laterCursor = mark(long.laterCursor);
  const walk = long.walk ?? plan.walk;
  return {
    itineraries: far(long.itineraries),
    ...(long.chances ? { chances: long.chances } : {}),
    ...(walk ? { walk } : {}),
    ...(long.noTimetable ? { noTimetable: long.noTimetable } : {}),
    ...(earlierCursor ? { earlierCursor } : {}),
    ...(laterCursor ? { laterCursor } : {}),
  };
}

/** How sure the arrivals of a plan's trips are, by trip id: takes longer than the plan. */
export async function fetchChances(
  { id, trips: ids }: NonNullable<TransitPlan["chances"]>,
  signal?: AbortSignal,
): Promise<Map<string, TripChances>> {
  const { trips } = await getJson<MotisChancesResponse>(`${BASE}/v6/chances?id=${id}`, signal);
  return new Map(
    trips.flatMap(({ chances, recommended }, i) => {
      const trip = ids[i];
      if (trip === undefined) return [];
      const { likely, sure, inTime, guessed = false } = chances ?? {};
      const found: Chances | undefined = likely
        ? {
            likely: Date.parse(likely),
            ...(sure ? { sure: Date.parse(sure) } : {}),
            ...(inTime === undefined ? {} : { inTime }),
            guessed,
          }
        : undefined;
      return [
        [trip, { ...(found ? { chances: found } : {}), ...(recommended ? { recommended } : {}) }],
      ];
    }),
  );
}

/**
 * How a trip does that somebody is on, and what else they can do from where they are. `question`: the
 * plan's parameters, the rides and what they say themselves (following.ts), as JSON.
 */
export async function fetchFollowed(question: string, signal: AbortSignal) {
  const { rides, own, plan, at, known, since } = await getJson<MotisFollowing>(
    `${BASE}/v6/follow`,
    signal,
    undefined,
    question,
  );
  const found = plan && parsePlan(plan);
  const itineraries = apart(found?.itineraries ?? []);
  const trips = itineraries.map((it) => it.id);
  return {
    /** None: the timetable is another one by now. */
    rides: rides?.map(parseLeg),
    /** The first of `plan` is what is left of their trip. */
    own: own === true,
    aboard: at?.aboard === true,
    heard: known,
    /** Epoch ms. */
    since: since ? Date.parse(since) : undefined,
    plan: found && {
      ...{ ...found, itineraries },
      ...(found.chances ? { chances: { ...found.chances, trips } } : {}),
    },
  };
}

/** So long the search without shared vehicles has the server to itself. Most take 0.5 s. */
const HEAD_START_MS = 700;

/**
 * `planTransit` for a list. Finding shared vehicles takes the service seconds, so the trips
 * without them are asked for too and go to `onFirst`, if there are any, before the whole plan is
 * there. That plan starts a little later: both at once would wait for the same Valhalla, and the
 * first list with them (docs/data-sources/transit.md#trips-in-two-steps). When the first answer has
 * only the walk, that is what is left if the whole plan fails or has none (it looks for shorter ones).
 */
export async function planInSteps(
  q: TransitQuery,
  signal: AbortSignal,
  onFirst: (plan: TransitPlan) => void,
): Promise<TransitPlan> {
  if (!asksForSharing(q)) return planTransit(q, signal);
  let late = false;
  let onFoot: TransitPlan | undefined;
  const first = planOnce({ ...q, sharing: false }, signal).then(
    (plan) => {
      if (late || signal.aborted) return;
      if (plan.itineraries.length) onFirst(plan);
      else if (plan.walk) onFoot = plan;
    },
    () => {}, // (the whole plan says what is wrong)
  );
  await Promise.race([first, new Promise((resolve) => setTimeout(resolve, HEAD_START_MS))]);
  // (another trip meanwhile: the service isn't asked at all)
  signal.throwIfAborted();
  try {
    const plan = await planTransit(q, signal);
    late = true;
    return onFoot?.walk ? { walk: onFoot.walk, ...plan } : plan;
  } catch (err) {
    await first;
    signal.throwIfAborted();
    if (onFoot) return onFoot;
    throw err;
  }
}

/** The MOTIS modes `vehicleKind` makes each kind of. */
export const MODES_OF: Record<VehicleKind, string> = {
  train: "HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_RAIL,REGIONAL_FAST_RAIL,SUBURBAN,OTHER",
  subway: "SUBWAY",
  tram: "TRAM",
  bus: "BUS,COACH,ODM,RIDE_SHARING,FLEX",
  ferry: "FERRY",
  plane: "AIRPLANE",
  cable: "FUNICULAR,AERIAL_LIFT,CABLE_CAR",
};

/** How a run goes now, all its stops. Without its line on the map: 1 kB instead of 3. */
export function fetchRun(tripId: string, signal: AbortSignal): Promise<MotisItinerary> {
  const params = new URLSearchParams({ tripId, detailedLegs: "false", language });
  return getJson<MotisItinerary>(`${BASE}/v6/trip?${params}`, signal);
}

export async function fetchTripStops(departure: Departure, signal: AbortSignal) {
  const params = new URLSearchParams({ tripId: departure.tripId, language });
  const trip = await getJson<MotisItinerary>(`${BASE}/v6/trip?${params}`, signal);
  return parseTripStops(trip, departure);
}
