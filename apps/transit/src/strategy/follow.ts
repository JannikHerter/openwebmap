import type { MotisLeg, MotisPlan } from "../motis.ts";
import { type PlanDeps, parsePlace, plan } from "../plan.ts";
import {
  aboard,
  type Broken,
  brokenAt,
  type FollowedRide,
  type Known,
  type Riding,
  restOf,
  rideOf,
  type Whereabouts,
  whereabouts,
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
}

const MAX_RIDES = 12;

export function parseFollowed(text: string): Followed | undefined {
  let body: { query?: unknown; rides?: unknown; start?: unknown; said?: unknown; told?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body?.query !== "string" || !Array.isArray(body.rides)) return undefined;
  const query = new URLSearchParams(body.query);
  const [from, to] = [parsePlace(query.get("fromPlace")), parsePlace(query.get("toPlace"))];
  const isTime = (x: unknown) => typeof x === "string" && !Number.isNaN(ms(x));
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
  return {
    ...{ rides, query, from, to, start: start as string },
    ...(known ? { said } : {}),
    told: {
      ...(Number.isInteger(told?.missed) ? { missed: told?.missed as number } : {}),
      better: told?.better === true,
    },
  };
}

/** What the apps show of a trip that runs. */
export interface Following {
  /** Its rides with the times of now, without their way on the map. None: the timetable is another one now. */
  rides?: MotisLeg[];
  /** Without: there. */
  at?: Whereabouts;
  broken?: Broken;
  /** What one can do from here, with `chancesId` for `/v6/chances`, which suggests one of the ways. */
  plan?: MotisPlan;
  /** The first of them is what is left of the trip: they can still take its next ride. */
  own?: boolean;
}

/** How the trip does, and what else there is from where somebody on it is. */
export async function follow(
  deps: PlanDeps,
  { rides: asked, query, from, to, start, said, told }: Followed,
  signal?: AbortSignal,
): Promise<Following> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const vehicles = await Promise.all(asked.map((r) => deps.motis.vehicle(r.tripId, signal)));
  const riding = vehicles.flatMap((v, i) => (v && rideOf(v, asked[i] as FollowedRide)) || []);
  if (riding.length !== asked.length) return {};
  const rides = riding.map((r) => r.leg);
  const walks = asked.map((r) => r.walk);
  const known = { said, warned: told?.missed };
  const at = whereabouts(rides, walks, now, known);
  if (!at) return { rides };
  const ride = rides[at.ride] as MotisLeg;
  const missed = said?.aboard === false && ms(ride.startTime) <= now;
  const broken = missed ? { ride: at.ride, why: "missed" as const } : brokenAt(rides, walks, known);
  const own = broken?.ride !== at.ride;
  const end = { name: "END", lat: to.lat, lon: to.lon };
  const here = at.aboard ? aboard(riding[at.ride] as Riding, now) : undefined;
  // where they are: where the vehicle is next, where the last one left them, at the stop, or still
  // at the start
  const waiting = !!said || ms(ride.scheduledStartTime ?? ride.startTime) <= now;
  const place = here ? here.next : waiting ? ride.from : rides[at.ride - 1]?.to;
  const { lat, lon } = place ?? from;
  const params = new URLSearchParams(query);
  params.set("fromPlace", `${lat},${lon}`);
  const since = at.aboard ? now : place ? at.since : ms(start);
  params.set("time", new Date(Math.max(now, since)).toISOString());
  const deadline = query.get("arriveBy") === "true" ? ms(query.get("time") ?? "") : Number.NaN;
  for (const p of ["arriveBy", "pageCursor", "directModes"]) params.delete(p);
  params.set("directModes", "");
  if (at.aboard) params.set("preTransitModes", "");
  // (a bike or a car is where it was left)
  else if (place) params.set("preTransitModes", "WALK");
  const following = {
    ...(own ? { rest: restOf(rides, walks, at.ride, end) } : {}),
    ...(broken ? { broken: true } : {}),
    ...(told?.better ? { suggested: true } : {}),
    ...(here ? { aboard: here } : {}),
    ...(Number.isNaN(deadline) ? {} : { deadline }),
  };
  const found = await plan({ ...deps, following }, params, signal);
  return { rides, at, ...(broken ? { broken } : {}), plan: found, own };
}
