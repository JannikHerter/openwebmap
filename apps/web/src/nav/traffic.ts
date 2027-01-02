import type { TrafficEvent } from "@openwebmap/shared";
import type { Route } from "../directions/valhalla.ts";
import { distanceM, type LngLat, snapToLine, snapWithin } from "../lib/geo.ts";
import { closedStretches, routeEventMatcher } from "../traffic/routeEvents.ts";

/**
 * Live traffic while navigating: the next traffic report ahead on the route, and whether a
 * route the router picks now (with the traffic of now) is worth switching to.
 */

/** Keep the strongest warning visible for as long as we follow these directions. */
export function routeWarning(
  route: Pick<Route, "timeRestricted" | "passesClosure" | "trafficIncomplete"> | null | undefined,
) {
  if (route?.timeRestricted) return "routeTimeRestricted";
  if (route?.passesClosure) return "routePassesClosure";
  if (route?.trafficIncomplete) return "routeTrafficIncomplete";
}

/** Reports further ahead than this aren't shown yet. */
export const AHEAD_MAX_M = 30_000;
/** A report this close ahead is announced (once). */
export const ANNOUNCE_M = 2_000;

export interface EventAhead {
  event: TrafficEvent;
  /** Distance from the current position to where the report starts on the route. */
  aheadM: number;
}

/** Where on the route an event starts (its first point that lies on the route). */
function startAlong(event: TrafficEvent, near: ReturnType<typeof snapWithin>): number | undefined {
  const coords: LngLat[] =
    event.geometry.type === "Point" ? [event.geometry.coordinates] : event.geometry.coordinates;
  for (const p of coords) {
    const snap = near(p);
    if (snap) return snap.alongM;
  }
  return undefined;
}

interface PositionedEvent {
  event: TrafficEvent;
  start: number;
  end: number;
}

/** Reports move only when the feed or route changes. Match them once between GPS fixes. */
export function positionEvents(events: TrafficEvent[], shape: LngLat[]): PositionedEvent[] {
  if (!events.length) return [];
  const near = snapWithin(shape, 40);
  const out: PositionedEvent[] = [];
  for (const event of events) {
    // the closed road, where it is known: the publisher's line may be farther off, or run against
    // the drive. A route can come over it more than once.
    if (event.closedRoads?.length) {
      for (const stretch of closedStretches(shape, event.closedRoads))
        out.push({ event, ...stretch });
      continue;
    }
    const start = startAlong(event, near);
    if (start === undefined) continue;
    let end = start;
    if (event.geometry.type === "LineString") {
      const last = event.geometry.coordinates[event.geometry.coordinates.length - 1];
      const snap = last ? near(last) : undefined;
      if (snap) end = Math.max(start, snap.alongM);
    }
    out.push({ event, start, end });
  }
  return out;
}

/**
 * The reports on the route that start ahead of the position, nearest first. A report that has
 * begun behind the position (we are in the jam) counts as 0 m ahead until we have passed its
 * end.
 */
export function eventsAhead(events: PositionedEvent[], alongM: number): EventAhead[] {
  const out: EventAhead[] = [];
  for (const { event, start, end } of events) {
    if (end < alongM) continue;
    const aheadM = Math.max(0, start - alongM);
    if (aheadM <= AHEAD_MAX_M) out.push({ event, aheadM });
  }
  return out.sort((a, b) => a.aheadM - b.aheadM);
}

/** A point every `stepM` metres along a line (and its end), for comparing long routes. */
function sample(line: LngLat[], stepM: number): LngLat[] {
  const first = line[0];
  if (!first) return [];
  const out: LngLat[] = [first];
  let carry = 0; // metres since the last sample
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as LngLat;
    const b = line[i] as LngLat;
    const kx = 111_320 * Math.cos((a[1] * Math.PI) / 180);
    const len = Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110_540);
    let at = stepM - carry;
    while (at <= len) {
      const f = at / len;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      at += stepM;
    }
    carry = len - (at - stepM);
  }
  const last = line[line.length - 1] as LngLat;
  const tail = out[out.length - 1];
  if (tail && (tail[0] !== last[0] || tail[1] !== last[1])) out.push(last);
  return out;
}

/** Share (0–1) of the candidate route that runs along the other one (within 30 m). */
export function overlapShare(candidate: LngLat[], other: LngLat[]): number {
  if (candidate.length < 2 || other.length < 2) return 0;
  const points = sample(candidate, 200);
  const onOther = snapWithin(other, 30);
  let near = 0;
  for (const p of points) if (onOther(p)) near++;
  return near / points.length;
}

/** Below this a different route isn't worth the surprise of switching. */
export function minSavingS(remainingS: number): number {
  return Math.max(180, remainingS * 0.1);
}

/**
 * Two routes this close run on the same road: their shapes there come from the same edges and
 * lie on each other. A lane behind a barrier 8 m beside the motorway is another road.
 */
const SAME_ROAD_M = 3;

/** "Onwards along the driven route" allows this much the other way (where a shape begins). */
const ONWARDS_SLACK_M = 10;

/** A long straight piece of a route is checked every so far, not only at its ends. */
const SAME_ROAD_STEP_M = 20;

/**
 * Whether a car at `at`, on the route being driven, can still follow a fresh route: it is on
 * it, and for `leadM` more the fresh route runs along the driven one, onwards from the car.
 * Not enough: being near it. A ramp runs 30 m beside the motorway long after its exit, a way
 * that starts by going back the way the car came lies on the driven route too, and a way
 * whose turn-off is closer than its instruction is told is one the driver has missed already.
 */
export function canStillFollow(
  candidate: LngLat[],
  current: LngLat[],
  at: LngLat,
  leadM: number,
): boolean {
  const here = snapToLine(candidate, at);
  if (!here || here.distanceM > SAME_ROAD_M) return false;
  // how far along the driven route the shared stretch has got: it may only go on
  let reached = snapToLine(current, at)?.alongM;
  if (reached === undefined) return false;
  const onRoad = snapWithin(current, SAME_ROAD_M);
  const until = here.alongM + leadM;
  let along = 0;
  for (let i = 1; i < candidate.length; i++) {
    const a = candidate[i - 1] as LngLat;
    const b = candidate[i] as LngLat;
    const length = distanceM(a, b);
    // Along the piece, not only at its end: two routes that part at a fork and meet again
    // 800 m on may both be one straight piece with nothing in between.
    const steps = Math.max(1, Math.ceil(length / SAME_ROAD_STEP_M));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const pointAlong = along + length * t;
      if (pointAlong <= here.alongM) continue;
      const p: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const onCurrent = onRoad(p);
      if (!onCurrent) return false;
      if (onCurrent.alongM < reached - ONWARDS_SLACK_M) return false;
      reached = Math.max(reached, onCurrent.alongM);
      if (pointAlong >= until) return true;
    }
    along += length;
  }
  // the fresh route ends before that (the destination is near): nothing to miss
  return true;
}

/**
 * Seconds a fresh route saves over the one being driven, if it is another way and saves
 * enough to switch; undefined otherwise. `chosenGapS`: how much slower the driver's own choice
 * was than the fastest route when they started (an alternative they picked on purpose isn't
 * replaced by the fastest one at the first check).
 */
export function worthSwitching(opts: {
  remainingS: number;
  remainingShape: LngLat[];
  candidateTimeS: number;
  candidateShape: LngLat[];
  chosenGapS: number;
}): number | undefined {
  const saving = opts.remainingS - opts.candidateTimeS;
  if (saving < minSavingS(opts.remainingS) + opts.chosenGapS) return undefined;
  // the same roads, only with other times: nothing to switch to
  if (overlapShare(opts.candidateShape, opts.remainingShape) >= 0.9) return undefined;
  return saving;
}

/** A fresh route passing this close to where the current route meets an open bridge uses it. */
const SAME_SPOT_M = 5;

/**
 * Whether a fresh route gets round the closures ahead on the route being driven. Its timing
 * can't tell (it goes round a closed road), and a short closure on a long trip leaves the way
 * round nearly the same roads. A line closure: it doesn't lie on the fresh route (in its
 * direction). A point closure (an open bridge): the fresh route doesn't pass the spot where
 * the current route comes closest to it. No distance alone tells a bridge's own carriageway
 * (15 m from the report at Leimuiden) from a road beside it (15 m at the Euvelgunnerbrug);
 * the router, which knows which edges are closed, does: beside the bridge it keeps the road.
 */
export function avoidsClosures(
  closures: TrafficEvent[],
  candidateShape: LngLat[],
  currentShape: LngLat[],
  /**
   * Whether an uncertain report (an open bridge 12–40 m away, maybe another road's) may make
   * the switch: not when the driver is on an alternative they chose, which a fresh route
   * leaves anyway, as if it went round the bridge.
   */
  uncertainOk = true,
): boolean {
  const matches = routeEventMatcher(candidateShape);
  const passes = (c: TrafficEvent) => {
    if (c.geometry.type !== "Point") return matches(c);
    const spot = snapToLine(currentShape, c.geometry.coordinates)?.point;
    if (!spot) return false;
    const pass = snapToLine(candidateShape, spot);
    return !!pass && pass.distanceM <= SAME_SPOT_M;
  };
  const certain = closures.filter((c) => !uncertainPoint(c, currentShape));
  // the closures surely on our road must all be gone round; an uncertain one beside it (the
  // N7 by the Euvelgunnerbrug) must not stop that
  if (certain.length) return certain.every((c) => !passes(c));
  // only uncertain ones: going round one of them is the router saying it was on our road
  return uncertainOk && closures.some((c) => !passes(c));
}

/** An open bridge reported 12–40 m from the route: our road's or another road's. */
function uncertainPoint(c: TrafficEvent, shape: LngLat[]): boolean {
  if (c.geometry.type !== "Point") return false;
  const snap = snapToLine(shape, c.geometry.coordinates);
  return !snap || snap.distanceM > POINT_SHOWN_M;
}

/**
 * The closures still to come on the route being driven. Not one we are in already: there is no
 * way round it from inside, and the route on from here would read as "round it".
 */
export function closuresAhead(ahead: EventAhead[]): TrafficEvent[] {
  return ahead.filter((a) => a.event.blocking && a.aheadM > 0).map((a) => a.event);
}

/**
 * An open bridge is on our road within a few metres; one 15–40 m away may be another road's
 * (the N7 by the Euvelgunnerbrug): it isn't shown or announced as ahead. If it is our road's
 * other carriageway (Leimuiden, 15 m), the check for a way round finds that and says so when
 * it switches; with no way round it goes unannounced (open bridges close for minutes).
 */
const POINT_SHOWN_M = 12;

/** The reports ahead to show and announce. */
export function shownAhead(ahead: EventAhead[], shape: LngLat[]): EventAhead[] {
  return ahead.filter((a) => {
    if (a.event.geometry.type !== "Point" || !a.event.blocking) return true;
    const snap = snapToLine(shape, a.event.geometry.coordinates);
    return !!snap && snap.distanceM <= POINT_SHOWN_M;
  });
}

/**
 * Whether the voice may say that the road is closed: the whole carriageway, now, for everyone,
 * and the service named the road (`closedRoads`), so that `routeEventMatcher` has checked that
 * the route drives along it. Not a closed slip road, an open bridge or a ferry that isn't
 * running: those keep their title.
 */
export function isClosedRoad(event: TrafficEvent): boolean {
  const road = !!event.closedRoads?.length && !event.rampOnly && !event.ferry;
  return event.blocking && road && !event.advisory;
}

/** Two reports that start this close to each other are records of the same closure. */
const SAME_CLOSURE_M = 100;

/**
 * Whether the driver knows of closure `a` from `told`. Nobody gets to what lies behind a closed
 * road, so another report there (a second record, the next section) is news only once the first
 * is passed. A lesser closure (a slip road) covers only its own second record.
 */
function covers(told: EventAhead, a: EventAhead): boolean {
  if (told.event.kind !== "closure" || a.event.kind !== "closure") return false;
  const behindM = a.aheadM - told.aheadM;
  if (behindM < -SAME_CLOSURE_M) return false;
  return isClosedRoad(told.event) || (!isClosedRoad(a.event) && behindM <= SAME_CLOSURE_M);
}

/**
 * The ids that are announced with `said`: its own and those of its other records, which a later
 * answer may have without it.
 */
export function recordsOf(said: EventAhead, shown: EventAhead[]): string[] {
  const others = shown.filter(
    (a) => covers(said, a) && Math.abs(a.aheadM - said.aheadM) <= SAME_CLOSURE_M,
  );
  return [said.event.id, ...others.map((a) => a.event.id)];
}

/** The report to announce next: close enough, still in force, and news (`announced`: the ids). */
export function reportToSay(
  shown: EventAhead[],
  announced: ReadonlySet<string>,
  now: number,
): EventAhead | undefined {
  // (reports are up to two minutes old, or more without a connection)
  const inForce = shown.filter((a) => !(a.event.endsAt && Date.parse(a.event.endsAt) <= now));
  const told = inForce.filter((a) => announced.has(a.event.id));
  return inForce.find(
    (a) =>
      !announced.has(a.event.id) &&
      a.aheadM >= 100 &&
      a.aheadM <= ANNOUNCE_M &&
      !told.some((t) => covers(t, a)),
  );
}
