import type { LngLat } from "../lib/geo.ts";
import { language } from "../lib/i18n.ts";
import { namesOnePlace, sameName } from "../place/saved.ts";
import { lookupPlace, type Place } from "../search/photon.ts";
import {
  BASE,
  type Departure,
  getJson,
  latLon,
  MODES_OF,
  type MotisItinerary,
  type MotisStopTimesResponse,
  type NoTimetable,
  parseDepartures,
  stopOf,
  type VehicleKind,
} from "./motis.ts";

// What a stop's board asks for and shows. Android: core/api/Board.kt and Transit.kt.

/** Rows at first, and how many more each "Show more" brings. */
export const FIRST_ROWS = 12;
export const MORE_ROWS = 24;
/** What is asked for: more than is shown, to know which kinds and lines there are. */
const LOADED_ROWS = 60;
/** MOTIS refuses more than 200, and may add the rest of the last minute to what was asked for. */
const MAX_ROWS = 150;

// The map labels its kinds as amenities. Search can find the station building first.
// public_transport=station can also be a bus station.
const STATIONS = new Set([
  "railway=station",
  "building=train_station",
  "amenity=train_station",
  "amenity=station",
]);

/** Only a named railway station can look for trains beyond the local stops. */
const isTrainStation = (place: Place) =>
  STATIONS.has(place.category ?? "") && place.name.trim() !== "";

interface BoardQuery {
  arrivals: boolean;
  /** Epoch ms; none: from now on. */
  time?: number;
  kind?: VehicleKind;
  /** Rows, at most `MAX_ROWS`. */
  n: number;
  /** The mixed board found trains beyond the local stops. */
  wider?: boolean;
}

/** What leaves or arrives next at the stop(s) around a point: a station's platforms are grouped. */
async function fetchStopTimes(
  at: LngLat,
  radius: number,
  { arrivals, time, kind, n }: BoardQuery,
  signal?: AbortSignal,
): Promise<BoardAnswer> {
  const params = new URLSearchParams({
    center: latLon(at),
    radius: String(radius),
    n: String(n),
    language,
  });
  if (time !== undefined) params.set("time", new Date(time).toISOString());
  if (kind) params.set("mode", MODES_OF[kind]);
  if (arrivals) {
    params.set("arriveBy", "true");
    // (else MOTIS lists the arrivals before the time)
    params.set("direction", "LATER");
  }
  const res = await getJson<MotisStopTimesResponse>(`${BASE}/v6/stoptimes?${params}`, signal);
  const rows = parseDepartures(res, arrivals);
  return { rows, asked: n, wider: false, noTimetable: res.noTimetable };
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

export async function fetchTripStops(departure: Departure, signal: AbortSignal) {
  const params = new URLSearchParams({ tripId: departure.tripId, language });
  const trip = await getJson<MotisItinerary>(`${BASE}/v6/trip?${params}`, signal);
  return parseTripStops(trip, departure);
}

export interface BoardAnswer {
  rows: Departure[];
  asked: number;
  /** Show more and line filters must reach the platforms that supplied the choices. */
  wider: boolean;
  noTimetable?: NoTimetable | undefined;
}

/** Only the place card needs to match a station to its platforms. */
export async function fetchBoard(
  place: Place,
  query: BoardQuery,
  signal?: AbortSignal,
): Promise<BoardAnswer> {
  const { kind, wider } = query;
  const station = (!kind || kind === "train") && isTrainStation(place);
  const filtered = station && wider && kind === "train";
  const none: BoardAnswer = { rows: [], asked: query.n, wider: false };
  const near = filtered ? none : await fetchStopTimes(place.lngLat, 150, query, signal);
  if (!station || (!wider && near.rows.some((d) => d.vehicle === "train"))) return near;
  signal?.throwIfAborted();
  const { rows: further } = await fetchStopTimes(
    place.lngLat,
    250,
    { ...query, kind: "train" },
    signal,
  ).catch((err: unknown) => {
    // Keep a first local answer. After a match the card needs the error to keep its trains.
    if (wider || !(near.rows.length || near.noTimetable) || signal?.aborted) throw err;
    return none;
  });
  // A shared link lacks the station's aliases. Reuse the card's lookup only when matching
  // trains further out, so the details arriving never restart an ordinary board.
  const full =
    further.length && place.osm && !place.tags
      ? await lookupPlace(place, signal).catch(() => undefined)
      : undefined;
  signal?.throwIfAborted();
  return withTrains(full ?? place, near, further);
}

/** Keep the stops around the pin. Further out, even another station can be close. */
function withTrains(place: Place, board: BoardAnswer, further: Departure[]): BoardAnswer {
  // As on the card, "Connolly" and "Dublin Connolly" name one place. Abbreviations
  // and other aliases from search must match in full.
  const matches = (stop: string) =>
    namesOnePlace(place.name, stop) ||
    (place.localName && namesOnePlace(place.localName, stop)) ||
    place.otherNames?.some((name) => sameName(name, stop));
  const atStation = (d: Departure) => d.vehicle === "train" && matches(d.stopName);
  const trains = further.filter(atStation);
  if (!trains.length) return board;
  // (what the wider answer says can be about another station)
  const noTimetable = board.noTimetable && { ...board.noTimetable, partly: true };
  // Show more can now reach a train on both boards. MOTIS groups its listings
  // together in the wider answer.
  const local = board.rows.filter((d) => !atStation(d));
  const rows = local.length
    ? [...local, ...trains].sort((a, b) => a.expected - b.expected).slice(0, MAX_ROWS)
    : trains;
  return { rows, asked: board.asked, wider: true, noTimetable };
}

/** What a board can be filtered by. */
export interface BoardLine {
  vehicle: VehicleKind;
  /** `Departure.service` */
  service: string;
}

const KINDS: VehicleKind[] = ["train", "subway", "tram", "bus", "ferry", "cable", "plane"];

export const isLine = (line: BoardLine, d: BoardLine) =>
  d.vehicle === line.vehicle && d.service === line.service;

/** The lines known so far and those of these rows, by kind and name: S 1, S 2, S 11. */
export function withLines(known: BoardLine[], rows: Departure[]): BoardLine[] {
  const all = [...known];
  for (const { vehicle, service } of rows)
    if (service && !all.some((l) => isLine(l, { vehicle, service })))
      all.push({ vehicle, service });
  if (all.length === known.length) return known;
  return all.sort(
    (a, b) =>
      KINDS.indexOf(a.vehicle) - KINDS.indexOf(b.vehicle) ||
      a.service.localeCompare(b.service, "en", { numeric: true }),
  );
}

export const kindsOf = (lines: BoardLine[]): VehicleKind[] =>
  KINDS.filter((kind) => lines.some((l) => l.vehicle === kind));

export interface BoardFilter {
  /** Epoch ms; none: from now on. */
  time?: number;
  kind?: VehicleKind;
  line?: BoardLine;
}

/**
 * The rows that pass the filter. On a board from now on only those still to come (with a
 * minute's grace: "now"): one that couldn't be asked for again must not show trains that left.
 */
export function boardRows(rows: Departure[], f: BoardFilter, now: number): Departure[] {
  return rows.filter(
    (d) =>
      (f.time !== undefined || d.expected >= now - 60_000) &&
      (!f.kind || d.vehicle === f.kind) &&
      (!f.line || isLine(f.line, d)),
  );
}

/** How many rows to ask for to show `limit`; one line's are few among the others of its kind. */
export const rowsToAsk = (limit: number, { line }: BoardFilter): number =>
  line || limit > LOADED_ROWS ? MAX_ROWS : LOADED_ROWS;

/**
 * The limit after "Show more"; none: there is no more. `asked` is how many rows the answer of
 * `loaded` rows was asked for. The service leaves a train's second listings out of it.
 */
export function nextLimit(
  limit: number,
  shown: number,
  loaded: number,
  asked: number,
): number | undefined {
  if (shown > limit) return limit + MORE_ROWS;
  return asked < MAX_ROWS && loaded * 2 >= asked ? LOADED_ROWS + MORE_ROWS : undefined;
}
