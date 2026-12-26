import type { MotisLeg, MotisPlan } from "../motis.ts";
import { type PlanDeps, parsePlace, plan } from "../plan.ts";
import {
  aboard,
  type Broken,
  brokenAt,
  type FollowedRide,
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
  /** What they say themselves: the clock can't know who missed a train that was in time. */
  said?: { ride: number; aboard: boolean };
}

const MAX_RIDES = 12;

export function parseFollowed(text: string): Followed | undefined {
  let body: { query?: unknown; rides?: unknown; said?: unknown };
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
  const rides = body.rides.filter(
    (r): r is FollowedRide =>
      !!r &&
      isId(r.tripId) &&
      isId(r.fromStopId) &&
      isId(r.toStopId) &&
      isTime(r.departure) &&
      isTime(r.arrival) &&
      Number.isFinite(r.walk) &&
      r.walk >= 0,
  );
  if (!from || !to || !rides.length || rides.length > MAX_RIDES) return undefined;
  if (rides.length !== body.rides.length) return undefined;
  const said = body.said as Followed["said"] | undefined;
  const known =
    said && Number.isInteger(said.ride) && !!rides[said.ride] && typeof said.aboard === "boolean";
  return { rides, query, from, to, ...(known ? { said } : {}) };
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
  { rides: asked, query, from, to, said }: Followed,
  signal?: AbortSignal,
): Promise<Following> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const vehicles = await Promise.all(asked.map((r) => deps.motis.vehicle(r.tripId, signal)));
  const rides = vehicles.flatMap((v, i) => {
    const ride = v && rideOf(v, asked[i] as FollowedRide);
    return ride ? [ride] : [];
  });
  if (rides.length !== asked.length) return {};
  const walks = asked.map((r) => r.walk);
  const at = said ? heard(said, rides, now) : whereabouts(rides, walks, now);
  if (!at) return { rides };
  const missed = !at.aboard && !!said && ms((rides[at.ride] as MotisLeg).startTime) <= now;
  const broken = missed ? { ride: at.ride, why: "missed" as const } : brokenAt(rides, walks);
  const own = at.aboard || broken?.ride !== at.ride;
  const [ride, vehicle] = [rides[at.ride] as MotisLeg, vehicles[at.ride] as MotisLeg];
  const end = { name: "END", lat: to.lat, lon: to.lon };
  const here = at.aboard ? aboard(vehicle, ride, now) : undefined;
  // where they are: where the vehicle is next, where the last one left them, or still at the start
  const place = at.aboard ? here?.next : rides[at.ride - 1]?.to;
  const { lat, lon } = place ?? from;
  const params = new URLSearchParams(query);
  params.set("fromPlace", `${lat},${lon}`);
  params.set("time", new Date(at.aboard ? now : Math.max(now, at.since)).toISOString());
  const deadline = query.get("arriveBy") === "true" ? ms(query.get("time") ?? "") : Number.NaN;
  for (const p of ["arriveBy", "pageCursor", "directModes"]) params.delete(p);
  params.set("directModes", "");
  if (at.aboard) params.set("preTransitModes", "");
  // (a bike or a car is where it was left)
  else if (at.ride > 0) params.set("preTransitModes", "WALK");
  const following = {
    ...(own ? { rest: restOf(rides, walks, at.ride, end) } : {}),
    ...(broken ? { broken: true } : {}),
    ...(here ? { aboard: here } : {}),
    ...(Number.isNaN(deadline) ? {} : { deadline }),
  };
  const found = await plan({ ...deps, following }, params, signal);
  return { rides, at, ...(broken ? { broken } : {}), plan: found, own };
}

/** Where they are when they say it themselves. */
function heard(
  { ride, aboard }: NonNullable<Followed["said"]>,
  rides: MotisLeg[],
  now: number,
): Whereabouts | undefined {
  const leg = rides[ride] as MotisLeg;
  if (aboard) return ms(leg.endTime) > now ? { ride, aboard } : undefined;
  return { ride, aboard, since: now };
}
