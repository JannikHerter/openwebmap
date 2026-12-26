import type { MotisLeg, MotisPlan } from "../motis.ts";
import { type PlanDeps, parsePlace, plan } from "../plan.ts";
import {
  aboard,
  type Broken,
  believed,
  brokenAt,
  type FollowedRide,
  isKnownGone,
  type Known,
  type LastKnown,
  type Riding,
  remember,
  restOf,
  rideIn,
  rideOf,
  type Seat,
  seatsOf,
  type Whereabouts,
  whereabouts,
  withKnown,
} from "./underway.ts";

/**
 * The answer for somebody on their way (`POST /v6/follow`): their trip with the times of now, and a
 * plan from where they are. docs/data-sources/transit.md, "Following a trip".
 */

const ms = (iso: string) => Date.parse(iso);

/** A trip that somebody is on, as the apps send it. */
export interface Followed {
  rides: FollowedRide[];
  /** The plan's parameters (`/v6/plan`), and its two ends. */
  query: URLSearchParams;
  from: { lat: number; lon: number };
  to: { lat: number; lon: number };
  /** When they were to leave: an earlier way isn't better for who follows their trip hours before it. */
  start: string;
  said?: Known["said"];
  /**
   * What the app shows them already, so that it doesn't come and go with each minute of a delay: that
   * they will miss a ride, and that there is a better way.
   */
  told?: { missed?: number; better?: boolean };
  /** Of each ride, from the answer before ({@link Following.known}). */
  known?: LastKnown[];
}

const MAX_RIDES = 12;

/** No delay that an app sends back is longer. */
const MAX_LATE_MS = 2 * 86_400_000;

/** Who is stranded is told of a walk to their destination up to this long. */
const WALK_S = 1800;

export function parseFollowed(text: string): Followed | undefined {
  let body: Partial<
    Record<"query" | "rides" | "start" | "said" | "told" | "known", unknown>
  > | null;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body?.query !== "string" || !Array.isArray(body.rides)) return undefined;
  const query = new URLSearchParams(body.query);
  const [from, to] = [parsePlace(query.get("fromPlace")), parsePlace(query.get("toPlace"))];
  const isTime = (x: unknown) => typeof x === "string" && !Number.isNaN(ms(x));
  const isNear = (x: unknown, planned: string) =>
    isTime(x) && Math.abs(ms(x as string) - ms(planned)) < MAX_LATE_MS;
  const isId = (x: unknown) => typeof x === "string" && x !== "";
  const mayBeId = (x: unknown) => x === undefined || typeof x === "string";
  const rides = body.rides.filter(
    (r): r is FollowedRide =>
      !!r &&
      isId(r.tripId) &&
      isId(r.fromStopId) &&
      isId(r.toStopId) &&
      mayBeId(r.fromParentId) &&
      mayBeId(r.toParentId) &&
      isTime(r.departure) &&
      isTime(r.arrival) &&
      Number.isFinite(r.walk) &&
      r.walk >= 0,
  );
  const { start } = body;
  if (!isTime(start)) return undefined;
  if (!from || !to || !rides.length || rides.length > MAX_RIDES) return undefined;
  if (rides.length !== body.rides.length) return undefined;
  const said = body.said as Followed["said"] | undefined;
  const known =
    said && Number.isInteger(said.ride) && !!rides[said.ride] && typeof said.aboard === "boolean";
  const told = body.told as Followed["told"] | undefined;
  const heard = Array.isArray(body.known) && body.known.length === rides.length ? body.known : [];
  const last = heard.map((it: Partial<LastKnown> | null, i): LastKnown => {
    const ends = (["departure", "arrival"] as const).flatMap((end) => {
      const { time, at } = it?.[end] ?? {};
      const planned = (rides[i] as FollowedRide)[end];
      return isNear(time, planned) && isTime(at) ? [[end, { time, at }]] : [];
    });
    const off = (["cancelled", "skipped"] as const).flatMap((what) =>
      isTime(it?.[what]) ? [[what, it?.[what]]] : [],
    );
    return Object.fromEntries([...ends, ...off]);
  });
  return {
    ...{ rides, query, from, to, start: start as string },
    ...(known ? { said } : {}),
    told: {
      ...(Number.isInteger(told?.missed) ? { missed: told?.missed as number } : {}),
      better: told?.better === true,
    },
    ...(last.length ? { known: last } : {}),
  };
}

/** What the apps show of a trip that runs. */
export interface Following {
  /** Its rides with the times of now, without their way on the map. None: the timetable is another one now. */
  rides?: MotisLeg[];
  /**
   * Without: there. A ride here and in `broken` is one from getting on to getting off: the first of
   * those that one stays in.
   */
  at?: Whereabouts;
  broken?: Broken;
  /** What one can do from here, with `chancesId` for `/v6/chances`, which suggests one of the ways. */
  plan?: MotisPlan;
  /** The first of them is what is left of the trip: they can still take its next ride. */
  own?: boolean;
  /** What is known of each ride, for the app to send with the next question. */
  known?: LastKnown[];
  /** There is no live data for all that is still to come: some of it is what was known then. */
  since?: string;
}

/** How the trip does, and what else there is from where somebody on it is. */
export async function follow(
  deps: PlanDeps,
  { rides: asked, query, from, to, start, said, told, known: last }: Followed,
  signal?: AbortSignal,
): Promise<Following> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const seats = seatsOf(asked);
  const found = await Promise.all(asked.map((r) => deps.motis.vehicle(r.tripId, signal)));
  const vehicles = found.map((vehicle, i) => {
    const seat = seats.findLast((s) => s.first <= i) as Seat;
    return seat.parts.reduce(
      (v, ride, j) => v && withKnown(v, ride, last?.[seat.first + j] ?? {}),
      vehicle,
    );
  });
  const live = vehicles.flatMap((v, i) => (v && rideOf(v, asked[i] as FollowedRide)?.leg) || []);
  // (what they say and were told is about a ride of the plan)
  const seatOf = (ride: number) => seats.findLastIndex((s) => s.first <= ride);
  const riding = seats.flatMap((seat) => {
    const of = vehicles.slice(seat.first, seat.first + seat.parts.length).flatMap((v) => v ?? []);
    const found = rideIn(seat, of);
    if (!found) return [];
    const inIt = said?.aboard && seats[seatOf(said.ride)] === seat;
    return [inIt && found.leg.cancelled ? believed(found) : found];
  });
  if (live.length !== asked.length || riding.length !== seats.length) return {};
  const rides = riding.map((r) => r.leg);
  const walks = seats.map((s) => s.walk);
  const known = {
    said: said && { ...said, ride: seatOf(said.ride) },
    warned: told?.missed === undefined ? undefined : seatOf(told.missed),
  };
  const outside = <T extends { ride: number }>(it: T): T => ({
    ...it,
    ride: (seats[it.ride] as Seat).first,
  });
  const clock = whereabouts(rides, walks, now, known);
  const heard = asked.map((ride, i) => {
    const as = found[i] && rideOf(found[i], ride);
    return as ? remember(as.leg, last?.[i] ?? {}, now) : { known: {}, since: [] };
  });
  const stale = heard.flatMap((h) => h.since).sort()[0];
  const lastKnown = heard.map((h) => h.known);
  const answer = {
    rides: live,
    known: lastKnown,
    ...(stale ? { since: stale } : {}),
  };
  if (!clock) return answer;
  const sits = clock.aboard ? aboard(riding[clock.ride] as Riding, now) : undefined;
  // (a train that has ended before their stop: they are where it left them)
  const ended =
    sits && rides[clock.ride]?.to.cancelled === true && !(ms(sits.last.arrival ?? "") > now);
  const [here, left] = ended ? [undefined, sits.last] : [sits, undefined];
  const at: Whereabouts = left
    ? { ride: clock.ride, aboard: false, since: ms(left.arrival ?? "") || now }
    : clock;
  const ride = rides[at.ride] as MotisLeg;
  const missed = said?.aboard === false && ms(ride.startTime) <= now;
  const broken = missed ? { ride: at.ride, why: "missed" as const } : brokenAt(rides, walks, known);
  const own = broken?.ride !== at.ride;
  const end = { name: "END", lat: to.lat, lon: to.lon };
  // where they are: where the vehicle is next, at the stop once they have had the time to get there,
  // where the last vehicle left them until then, or still at the start
  const before = rides[at.ride - 1];
  const there = at.aboard
    ? now
    : before
      ? at.since + (walks[at.ride - 1] ?? 0) * 1000
      : ms(ride.scheduledStartTime);
  const waiting = said?.aboard === false || there <= now;
  const place = here ? here.next : (left ?? (waiting ? ride.from : before?.to));
  const { lat, lon } = place ?? from;
  const params = new URLSearchParams(query);
  params.set("fromPlace", `${lat},${lon}`);
  const since = at.aboard ? now : place ? at.since : ms(start);
  params.set("time", new Date(Math.max(now, since)).toISOString());
  const deadline = query.get("arriveBy") === "true" ? ms(query.get("time") ?? "") : Number.NaN;
  for (const p of ["arriveBy", "pageCursor", "directModes"]) params.delete(p);
  // (stranded, it may be near enough to walk)
  params.set("directModes", own || at.aboard ? "" : "WALK");
  params.set("maxDirectTime", String(WALK_S));
  // (MOTIS takes these trains to be in time)
  if (stale) params.delete("chances");
  if (at.aboard) params.set("preTransitModes", "");
  // (a bike or a car is where it was left)
  else if (place) params.set("preTransitModes", "WALK");
  const following = {
    isGone: (leg: MotisLeg) => isKnownGone(leg, asked, lastKnown),
    ...(own ? { rest: restOf(rides, walks, at.ride, end) } : {}),
    ...(broken ? { broken: true } : {}),
    ...(told?.better ? { suggested: true } : {}),
    ...(here ? { aboard: here } : {}),
    ...(Number.isNaN(deadline) ? {} : { deadline }),
  };
  const ways = await plan({ ...deps, following }, params, signal);
  // (in a wheelchair only a walk that is known to have no steps)
  const direct = ways.direct.filter((d) => !d.legs.some((l) => l.steps || l.stepsUnchecked));
  return {
    ...answer,
    at: outside(at),
    ...(broken ? { broken: outside(broken) } : {}),
    plan: { ...ways, direct },
    own,
  };
}
