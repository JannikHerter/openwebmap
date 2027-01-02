import type { Position, TrafficEvent } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { distanceM } from "@openwebmap/shared/geo";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { cutLine, lineLengthM } from "../polyline.ts";
import { localParts } from "../schedule.ts";
import { applyItems, type Classified } from "./situations.ts";
import {
  mapConcurrent,
  reportTime,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Fintraffic's traffic announcements and roadworks (Finland), Digitraffic's simple JSON API:
 * GeoJSON, no registration, CC BY 4.0.
 * https://www.digitraffic.fi/en/road-traffic/
 *
 * One feature per situation. Texts are Finnish only. Lines lie on the road and run from the
 * primary to the secondary point; a road with two carriageways has one line for each, both drawn
 * the same way, so the driving direction is not in them (`maxSnapM`, see `closureEdges`).
 *
 * Quirks:
 * - An announcement says what happens only as text, from a fixed vocabulary (`features`): "Tie on
 *   suljettu liikenteeltä" is a closed road. Of its DATEX II version's four `roadClosed` records
 *   on 2026-12-23, all four carry it here, and no other announcement does.
 * - A roadwork has phases, each with its own time, working hours, restrictions **and stretch**,
 *   but only the whole roadwork has a line. A phase's stretch is known by its road address (road,
 *   section, metres): it is cut out of the line where it lies on it (`phaseLines`).
 * - A closure with night-time working hours (E18 near Raisio: Tuesday and Wednesday 22–06) is
 *   open by day. One with daytime hours is often closed round the clock (a bridge taken away),
 *   the text sometimes says so: only avoided outside the hours, not closed.
 * - Fresh accidents are points. The road is closed at the point when it lies on a two-way road
 *   with the report's number (`pointEdges`).
 */

const API = "https://tie.digitraffic.fi/api/traffic-message/v1/messages";

export const messagesUrl = (type: "TRAFFIC_ANNOUNCEMENT" | "ROAD_WORK") =>
  `${API}?${new URLSearchParams({ situationType: type, includeAreaGeometry: "false", inactiveHours: "0" })}`;

const TIME_ZONE = "Europe/Helsinki";
const WEEKDAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const ROAD_CLOSED = "tie on suljettu liikenteeltä";
const FERRY_SUSPENDED = new Set([
  "lauttaliikenne keskeytetään huoltotyön ajaksi",
  "lauttaliikenne on keskeytetty",
]);
/** Announcements that are over, or that nobody has checked yet. */
const NOT_IN_FORCE = new Set(["ENDED", "RETRACTED"]);
const UNCONFIRMED = "UNCONFIRMED_OBSERVATION";
/** Links and phone numbers every message ends with are in `additionalInformation`: not read. */
const LINE_SNAP_M = 12;
/** An accident's point is on its road: anything further away is another road. */
const POINT_SNAP_M = 15;
/** A ferry's point can be on the pier, 17 m short of the crossing in the fixture. */
const FERRY_SNAP_M = 25;

interface RoadPoint {
  roadAddress?: { road?: number; roadSection?: number; distance?: number } | null;
}

interface Location {
  description?: string;
}

interface LocationDetails {
  roadAddressLocation?: {
    primaryPoint?: RoadPoint | null;
    secondaryPoint?: RoadPoint | null;
    direction?: string | null;
    directionDescription?: string | null;
  } | null;
}

interface TimeAndDuration {
  startTime?: string;
  endTime?: string | null;
}

export interface RoadWorkPhase {
  id?: string;
  location?: Location;
  locationDetails?: LocationDetails;
  workingHours?: Array<{ weekday: string; startTime: string; endTime: string }>;
  comment?: string | null;
  timeAndDuration?: TimeAndDuration;
  workTypes?: Array<{ type: string; description?: string }>;
  restrictions?: Array<{ type: string; restriction?: { name?: string; description?: string } }>;
}

interface Announcement {
  title?: string;
  location?: Location;
  locationDetails?: LocationDetails;
  features?: Array<{ name: string; quantity?: number; unit?: string; description?: string }>;
  roadWorkPhases?: RoadWorkPhase[];
  earlyClosing?: string | null;
  comment?: string | null;
  timeAndDuration?: TimeAndDuration;
}

export interface DigitrafficFeature {
  geometry: { type: string; coordinates: unknown } | null;
  properties: {
    situationId?: string;
    situationType?: string;
    trafficAnnouncementType?: string | null;
    versionTime?: string;
    announcements?: Announcement[];
  };
}

/** A point closure must lie on either the numbered road or a ferry crossing. */
export interface DigitrafficItem extends Classified {
  at?: { point: Position; road: string } | { point: Position; ferry: true };
}

const isPosition = (p: unknown): p is Position =>
  Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function linesOf(geometry: DigitrafficFeature["geometry"]): Position[][] {
  const lines =
    geometry?.type === "LineString"
      ? [geometry.coordinates]
      : geometry?.type === "MultiLineString" && Array.isArray(geometry.coordinates)
        ? (geometry.coordinates as unknown[])
        : [];
  return lines
    .map((l) => (Array.isArray(l) ? l.filter(isPosition) : []))
    .map((l) => l.map(([lon, lat]) => [lon, lat] as Position))
    .filter((l) => l.length >= 2);
}

const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** The road's number ("Tie 2250, Pöytyä" → "2250"); streets have none. */
const roadOf = (details: LocationDetails | undefined) => {
  const road = details?.roadAddressLocation?.primaryPoint?.roadAddress?.road;
  return road ? String(road) : undefined;
};

/** `[from, to]` in metres along one road section; undefined across sections or on streets. */
function stretchOf(details: LocationDetails | undefined) {
  const a = details?.roadAddressLocation?.primaryPoint?.roadAddress;
  const b = details?.roadAddressLocation?.secondaryPoint?.roadAddress;
  if (!a?.road || a.road !== b?.road || a.roadSection !== b.roadSection) return undefined;
  if (typeof a.distance !== "number" || typeof b.distance !== "number") return undefined;
  return { section: `${a.road}/${a.roadSection}`, from: a.distance, to: b.distance };
}

/** The same road address. Never true for streets: theirs is `{}`, whichever street it is. */
const samePlace = (a: LocationDetails | undefined, b: LocationDetails | undefined) => {
  const key = (d: LocationDetails | undefined) =>
    JSON.stringify([
      d?.roadAddressLocation?.primaryPoint?.roadAddress ?? null,
      d?.roadAddressLocation?.secondaryPoint?.roadAddress ?? null,
    ]);
  return !!roadOf(a) && key(a) === key(b);
};

/** The ends of parallel carriageways' lines lie this close together. */
const CARRIAGEWAYS_M = 100;

/**
 * The part of the roadwork's lines a phase is about. Lines follow the road address from the
 * primary to the secondary point, so a phase between them is cut out by its metres. Empty when
 * the phase lies elsewhere or can't be compared (another section, a street).
 */
export function phaseLines(
  lines: Position[][],
  whole: LocationDetails | undefined,
  phase: LocationDetails | undefined,
): Position[][] {
  if (samePlace(whole, phase)) return lines;
  const w = stretchOf(whole);
  const p = stretchOf(phase);
  const lead = lines[0];
  if (!w || !p || !lead || w.section !== p.section || w.from === w.to) return [];
  // pieces of road one after the other, not the carriageways of one stretch: can't be measured
  const ends = (l: Position[]) => [l[0], l[l.length - 1]] as [Position, Position];
  const [start, end] = ends(lead);
  if (
    lines.some((l) => {
      const [a, b] = ends(l);
      return distanceM(a, start) > CARRIAGEWAYS_M || distanceM(b, end) > CARRIAGEWAYS_M;
    })
  )
    return [];
  const at = (m: number) => Math.min(1, Math.max(0, (m - w.from) / (w.to - w.from)));
  const [from, to] = [at(p.from), at(p.to)].sort((a, b) => a - b) as [number, number];
  if (to <= from) return [];
  if (from === 0 && to === 1) return lines;
  return lines
    .map((l) => {
      const length = lineLengthM(l);
      return cutLine(l, from * length, to * length);
    })
    .filter((l) => l.length >= 2);
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

type Hours = NonNullable<RoadWorkPhase["workingHours"]>;

/** Whether the local time at `now` is within the working hours (a window may pass midnight). */
export function withinHours(hours: Hours, now: number): boolean {
  const p = localParts(now, TIME_ZONE);
  const minute = p.hour * 60 + p.minute;
  const today = WEEKDAYS[p.weekday];
  const yesterday = WEEKDAYS[(p.weekday + 6) % 7];
  return hours.some((h) => {
    const from = minutes(h.startTime);
    const to = minutes(h.endTime);
    // "06:00–06:00" and "00:00–00:00": the whole day
    if (to > from) return h.weekday === today && minute >= from && minute < to;
    return (h.weekday === today && minute >= from) || (h.weekday === yesterday && minute < to);
  });
}

/** Hours that begin in the evening and end by the next morning. */
const nightly = (hours: Hours) =>
  hours.every((h) => minutes(h.startTime) >= 18 * 60 || minutes(h.endTime) <= 7 * 60);

const inForce = (t: TimeAndDuration | undefined, now: number) => {
  const start = Date.parse(t?.startTime ?? "");
  const end = Date.parse(t?.endTime ?? "");
  return !(Number.isFinite(start) && now < start) && !(Number.isFinite(end) && now >= end);
};

const over = (t: TimeAndDuration | undefined, now: number) => {
  const end = Date.parse(t?.endTime ?? "");
  return Number.isFinite(end) && now >= end;
};

/** "Tie 40, eli Turun kehätie, Raisio. Tietyö. " → "Tie 40, eli Turun kehätie, Raisio" */
const titleOf = (a: Announcement) =>
  clean(a.title).replace(/\.\s*(Tietyö|Liikennetiedote|Ensitiedote|Tilanne|Ennakkotieto)\b.*$/, "");

function descriptionOf(a: Announcement, phase?: RoadWorkPhase): string[] {
  const place = clean((phase?.location ?? a.location)?.description);
  const said = phase
    ? (phase.restrictions ?? []).map((r) =>
        [r.restriction?.name, r.restriction?.description].filter(Boolean).join(": "),
      )
    : (a.features ?? []).map((f) =>
        [f.name, f.quantity !== undefined ? `${f.quantity} ${f.unit ?? ""}` : f.description]
          .filter(Boolean)
          .join(": "),
      );
  const lines = [place, ...said, phase?.comment, a.comment].map(clean).filter(Boolean);
  return [...new Set(lines)];
}

function baseEvent(
  f: DigitrafficFeature,
  a: Announcement,
  lines: Position[][],
  now: number,
): TrafficEvent | undefined {
  const at = f.geometry?.type === "Point" ? f.geometry.coordinates : undefined;
  const point = isPosition(at) ? ([at[0], at[1]] as Position) : undefined;
  const shown = lines[0];
  if (!shown && !point) return undefined;
  const event: TrafficEvent = {
    id: `digitraffic:${f.properties.situationId}`,
    source: "digitraffic",
    kind: "other",
    title: titleOf(a) || "Liikennetiedote",
    description: descriptionOf(a),
    active: inForce(a.timeAndDuration, now),
    blocking: false,
    geometry: shown
      ? { type: "LineString", coordinates: shown }
      : { type: "Point", coordinates: point as Position },
    updatedAt: reportTime(f.properties.versionTime, now),
  };
  const road = roadOf(a.locationDetails);
  if (road) event.road = road;
  const direction = clean(a.locationDetails?.roadAddressLocation?.directionDescription);
  if (direction) event.direction = direction;
  setPeriod(event, a.timeAndDuration);
  return event;
}

function setPeriod(event: TrafficEvent, t: TimeAndDuration | undefined): void {
  delete event.startsAt;
  delete event.endsAt;
  if (t?.startTime) event.startsAt = t.startTime;
  if (t?.endTime) event.endsAt = t.endTime;
}

/**
 * The lines the way a closure of one direction runs: POS follows the road address, NEG goes
 * against it. `drawn` is the place the lines were drawn for: a phase may give its ends the other
 * way round. Empty when the report doesn't tell which way or which carriageway is closed.
 */
function directed(
  lines: Position[][],
  drawn: LocationDetails | undefined,
  direction: string | null | undefined,
): Position[][] {
  if (direction === "UNKNOWN" && lines.length > 1) return [];
  if (direction !== "POS" && direction !== "NEG") return lines;
  const a = drawn?.roadAddressLocation?.primaryPoint?.roadAddress;
  const b = drawn?.roadAddressLocation?.secondaryPoint?.roadAddress;
  const order =
    (b?.roadSection ?? 0) - (a?.roadSection ?? 0) || (b?.distance ?? 0) - (a?.distance ?? 0);
  if (!order) return [];
  return order > 0 === (direction === "POS") ? lines : lines.map((l) => l.toReversed());
}

const ONE_WAY = new Set(["POS", "NEG"]);

/** One situation → its reports (a roadwork: one per closing phase). Pure, unit-tested. */
export function parseDigitraffic(f: DigitrafficFeature, now: number): DigitrafficItem[] {
  const { situationId, situationType, trafficAnnouncementType: type } = f.properties;
  const a = f.properties.announcements?.[0];
  if (!situationId || !a || a.earlyClosing || NOT_IN_FORCE.has(type ?? "")) return [];
  if (over(a.timeAndDuration, now)) return [];
  const lines = linesOf(f.geometry);
  const event = baseEvent(f, a, lines, now);
  if (!event) return [];
  if (situationType === "ROAD_WORK") return roadwork(event, a, lines, now);

  if (a.features?.some((x) => FERRY_SUSPENDED.has(clean(x.name).toLowerCase()))) {
    const direction = a.locationDetails?.roadAddressLocation?.direction;
    const item: DigitrafficItem = { event, lines: [], rampOnly: false };
    // The point is often on the approach. Never use it to close a road, even for
    // planned trips, which exclude the road nearest the publisher's coordinates.
    if (
      situationType === "TRAFFIC_ANNOUNCEMENT" &&
      type === "GENERAL" &&
      event.geometry.type === "Point" &&
      (direction === "UNKNOWN" || direction === "BOTH") &&
      Date.parse(event.startsAt ?? "") <= now &&
      (a.timeAndDuration?.endTime == null || Date.parse(a.timeAndDuration.endTime) > now)
    ) {
      event.kind = "closure";
      event.blocking = true;
      item.at = { point: event.geometry.coordinates, ferry: true };
    }
    return [item];
  }

  const accident = type === "ACCIDENT_REPORT" || type === "PRELIMINARY_ACCIDENT_REPORT";
  if (accident) event.cause = "accident";
  const closed =
    type !== UNCONFIRMED && !!a.features?.some((x) => x.name.trim().toLowerCase() === ROAD_CLOSED);
  if (!closed) {
    event.kind = accident ? "accident" : "other";
    if (accident) event.measure = "Accident";
    return [{ event, lines: [], rampOnly: false }];
  }
  event.kind = "closure";
  event.measure = "roadClosed";
  const place = a.locationDetails;
  return [closure(event, lines, place, place, event.active ? "hard" : undefined, true)];
}

/**
 * Closes the road for `event`. `lines` are drawn for the place `drawn`, `closed` is the stretch that
 * is closed (a phase's own).
 */
function closure(
  event: TrafficEvent,
  lines: Position[][],
  drawn: LocationDetails | undefined,
  closed: LocationDetails | undefined,
  trust: "hard" | "soft" | undefined,
  allDay: boolean,
): DigitrafficItem {
  const direction = closed?.roadAddressLocation?.direction;
  const ways = directed(lines, drawn, direction);
  const oneWay = ONE_WAY.has(direction ?? "");
  const road = roadOf(closed);
  const point =
    event.geometry.type === "Point" && !oneWay && samePlace(drawn, closed)
      ? event.geometry
      : undefined;
  // planned trips and the reports along a route read the driving direction from it
  if (ways[0]) event.geometry = { type: "LineString", coordinates: ways[0] };
  event.blocking = trust === "hard";
  if (trust === "soft") event.penalized = true;
  // without an end time a trip planned for July would avoid today's accident
  if (allDay && event.endsAt && (ways.length || point)) event.routable = true;
  return {
    event,
    lines: trust ? ways : [],
    allLines: ways,
    rampOnly: false,
    oneWay,
    maxSnapM: LINE_SNAP_M,
    ...(trust ? { closure: trust } : {}),
    ...(trust === "hard" && point && road ? { at: { point: point.coordinates, road } } : {}),
  };
}

function roadwork(
  event: TrafficEvent,
  a: Announcement,
  lines: Position[][],
  now: number,
): DigitrafficItem[] {
  event.kind = "roadworks";
  event.measure = "ConstructionWorks";
  event.cause = "roadMaintenance";
  const phases = (a.roadWorkPhases ?? []).filter((p) => !over(p.timeAndDuration, now));
  const out: DigitrafficItem[] = [];
  for (const [i, phase] of phases.entries()) {
    if (!phase.restrictions?.some((r) => r.type === "ROAD_CLOSED")) continue;
    const hours = phase.workingHours ?? [];
    const running = inForce(phase.timeAndDuration, now);
    const working = !hours.length || withinHours(hours, now);
    const trust = !running ? undefined : working ? "hard" : nightly(hours) ? undefined : "soft";
    const stretch = phaseLines(lines, a.locationDetails, phase.locationDetails);
    const closing: TrafficEvent = {
      ...event,
      id: `${event.id}:${phase.id ?? i}`,
      kind: "closure",
      measure: "roadClosed",
      description: descriptionOf(a, phase),
      active: trust !== undefined,
      geometry: stretch[0] ? { type: "LineString", coordinates: stretch[0] } : event.geometry,
    };
    setPeriod(closing, phase.timeAndDuration);
    // a trip planned for a day must not avoid a road that is only closed at night
    out.push(
      closure(closing, stretch, a.locationDetails, phase.locationDetails, trust, !hours.length),
    );
  }
  // the works themselves, when there is more to them than the closures
  if (phases.length > out.length || !out.length) out.push({ event, lines: [], rampOnly: false });
  return out;
}

/**
 * The edges of the road at a closure's point: both directions of the nearest stretch, when it
 * has the report's road number. Nothing on a road with separate carriageways: the report doesn't
 * say which one is closed.
 */
export async function pointEdges(
  at: { point: Position; road: string },
  matcher: Pick<SourceContext["matcher"], "locate">,
): Promise<number[]> {
  const near = (await matcher.locate(at.point, POINT_SNAP_M)).filter(
    (e) => e.distanceM <= POINT_SNAP_M && e.names.some((n) => n.trim() === at.road),
  );
  const nearest = near[0];
  if (!nearest) return [];
  // the two directions of one edge lie equally far from the point
  const pair = near.filter(
    (e) => e.wayId === nearest.wayId && Math.abs(e.distanceM - nearest.distanceM) < 0.5,
  );
  const both = pair.some((e) => e.forward) && pair.some((e) => !e.forward);
  return both ? pair.map((e) => e.id) : [];
}

/** A single car ferry in both directions. The pier can have the very same name. */
async function ferryEdges(
  point: Position,
  matcher: SourceContext["matcher"],
  event: TrafficEvent,
): Promise<number[]> {
  const ferries = (await matcher.locate(point, FERRY_SNAP_M)).filter(
    (e) => e.use === "ferry" && e.distanceM <= FERRY_SNAP_M,
  );
  const [a, b, extra] = ferries;
  if (!a || !b || extra || !a.wayId || a.wayId !== b.wayId || a.forward === b.forward) return [];
  if (!a.polyline || a.polyline !== b.polyline) return [];
  // A route that only comes up to the pier shouldn't get a blocked-road warning.
  event.closedRoads = [a.polyline, encodePolyline(decodePolyline(a.polyline, 6).reverse(), 6)];
  event.ferry = true;
  return [a.id, b.id];
}

export async function digitrafficSnapshot(
  items: DigitrafficItem[],
  ctx: SourceContext,
): Promise<SourceSnapshot> {
  const atPoint = items.filter((i) => i.at);
  const snapshot = await applyItems(
    items.map((i) => (i.at ? { event: i.event, lines: [], rampOnly: false } : i)),
    ctx,
    "digitraffic",
  );
  await mapConcurrent(atPoint, 4, async ({ event, at }) => {
    if (!at) return;
    let edges: number[] = [];
    try {
      edges =
        "ferry" in at
          ? await ferryEdges(at.point, ctx.matcher, event)
          : await pointEdges(at, ctx.matcher);
    } catch (err) {
      ctx.log(`digitraffic: locating ${event.id} failed: ${describeError(err)}`);
    }
    for (const id of edges)
      snapshot.edgeSpeeds.set(id, { speedKph: 0, closed: true, origin: event.id });
    if (edges.length) snapshot.matchedCount++;
    else snapshot.unmatched.push(event.id);
  });
  return snapshot;
}

export async function fetchDigitraffic(url: string, ctx: SourceContext): Promise<unknown> {
  const res = await fetch(url, {
    // Digitraffic asks callers to say who they are in a header of its own
    headers: { "user-agent": ctx.userAgent, "digitraffic-user": ctx.userAgent },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

export function createDigitrafficSource(): TrafficSource {
  /** Roadworks: half a megabyte, planned days ahead. */
  const WORKS_EVERY_MS = 15 * 60_000;
  let works: { at: number; features: DigitrafficFeature[] } | undefined;

  async function load(ctx: SourceContext, type: "TRAFFIC_ANNOUNCEMENT" | "ROAD_WORK") {
    const { features } = (await fetchDigitraffic(messagesUrl(type), ctx)) as {
      features?: DigitrafficFeature[];
    };
    if (!Array.isArray(features)) throw new Error(`Digitraffic ${type}: no features`);
    return features;
  }

  return {
    info: {
      id: "digitraffic",
      name: "Digitraffic – liikennetiedotteet ja tietyöt",
      country: "FI",
      publisher: "Fintraffic",
      license: "CC BY 4.0",
      attribution: "Fintraffic / digitraffic.fi (CC BY 4.0)",
      homepage: "https://www.digitraffic.fi/en/road-traffic/",
      provides: ["events", "closures"],
      pollIntervalS: 180,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const announcements = await load(ctx, "TRAFFIC_ANNOUNCEMENT");
      if (!works || now - works.at >= WORKS_EVERY_MS)
        works = { at: now, features: await load(ctx, "ROAD_WORK") };
      const items = [...announcements, ...works.features].flatMap((f) => parseDigitraffic(f, now));
      return digitrafficSnapshot(items, ctx);
    },
  };
}
