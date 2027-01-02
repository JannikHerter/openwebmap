import { createHash, randomBytes } from "node:crypto";
import type { FeedsResponse } from "@openwebmap/shared";
import {
  clientKey,
  isPrivateAddress,
  limitsPrivateClients,
  RateLimiter,
} from "@openwebmap/shared/limits";
import { TRANSIT_CREDITS } from "@openwebmap/shared/transit-attribution";
import { type Context, Hono } from "hono";
import { TtlCache } from "./cache.ts";
import { type CreditedFeed, creditsPage } from "./credits.ts";
import { departures } from "./departures.ts";
import type { EndedStops } from "./ended.ts";
import type { GbfsStore } from "./gbfs/store.ts";
import { discoverHikes, type Heights, type HikingRoutes, stagesOfRoute } from "./hikes.ts";
import { Line, MAX_FAR_SEARCHES, MAX_SEARCHES, type Owner, reachOf, turnsIn } from "./line.ts";
import { MotisError, type MotisPlan, STRATEGY_S } from "./motis.ts";
import { nameTrains } from "./names.ts";
import { boardNotices, planNotices } from "./notices.ts";
import { type PlanDeps, PlanError, parsePlace, plan } from "./plan.ts";
import { HOUR_MS, type ReachQuery, reachedStops, thinned } from "./reach.ts";
import { reachAreas } from "./reach-area.ts";
import { type RtRelay, readCopy } from "./realtime.ts";
import type { SharingCredits, SharingPublisher } from "./sharing-credits.ts";
import { creditVehicles, forOldApps, namesPublishers } from "./sharing-credits.ts";
import { transitSources } from "./sources.ts";
import { askForChances, type ChancesOf, type TripChances } from "./strategy/chances.ts";
import { follow, parseFollowed } from "./strategy/follow.ts";
import { servedTimetable } from "./timetables.ts";
import { tourStarts } from "./tourstarts.ts";
import { ValhallaError } from "./valhalla.ts";

export interface AppDeps extends PlanDeps {
  addOccupancy?: (plan: MotisPlan) => void;
  /** GBFS status for /health and /v1/sources (feeds, vehicles, last update). */
  sharingStatus?: () => ReturnType<GbfsStore["status"]>;
  /** Feed id → the domain its system is asked at (gbfs/urls.ts), which /v1/sources groups by. */
  sharingHosts?: ReadonlyMap<string, string>;
  /** The realtime feeds MOTIS fetches from here (realtime.ts), and their status (the same two). */
  realtime?: Pick<RtRelay, "get" | "status">;
  /** Who publishes the running import's timetables (credits.ts). */
  credits?: CreditedFeed[];
  /** Who publishes each sharing system's data, and all of them for the credits page. */
  sharingCredits?: SharingCredits;
  sharingPublishers?: () => SharingPublisher[];
  /** From when until when the running import has timetables, epoch ms (for /v1/reach). */
  timetable?: { from: number; until: number } | undefined;
  /** Plans computed at once, and waiting beyond that of the far and the near ones (more: 503). */
  maxPlans?: number;
  maxQueued?: number;
  /** MOTIS' searches for plans at once, and those for far trips among them (config.ts). */
  maxSearches?: number;
  maxFarSearches?: number;
  /** Per client (X-Client-IP from the gateway): all plans, and plans with shared vehicles. */
  limits?: { plans: RateLimiter; sharing: RateLimiter };
  /** The folders with the files this server gives out (timetables.ts); none: no files. */
  served?: Parameters<typeof servedTimetable>[0];
  /** Per client: downloads of those files. */
  fileLimit?: RateLimiter;
  /**
   * The waymarked hiking routes (hikes.ts); none: no hikes by public transport. A promise while they
   * load: hikes wait for them, everything else doesn't.
   */
  hikingRoutes?: HikingRoutes | Promise<HikingRoutes>;
  /** MOTIS' timetable file when the two services share it. */
  hikeTimetable?: string;
  /** The stops whose timetable has ended (ended.ts). */
  endedStops?: EndedStops | undefined;
  /** Ground heights along a hiking Stage (heights.ts); none: Valhalla's `/height`. */
  heights?: Heights;
}

/** Plans computed at once, unless `maxPlans` says otherwise. */
export const MAX_PLANS = 16;

/**
 * The app asks for a quick and a full plan per trip, sometimes a second pair with longer
 * walks, and pages: 30 at once then one every 2 s is far above a person planning trips. A
 * plan with shared vehicles costs Valhalla seconds of CPU: 10 at once, then one per 5 s. Not more
 * at once: each holds one of the MAX_PLANS places while it waits for its turn (RentalPlanner), and
 * trips in cities get all but one of them (Line). One client's burst has to leave some of those to
 * others, whose plans with shared vehicles hold a place for as long.
 */
export function defaultLimits() {
  return { plans: new RateLimiter(30, 0.5), sharing: new RateLimiter(10, 0.2) };
}

function remoteOf(c: { env?: unknown }): string | undefined {
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming
    ?.socket?.remoteAddress;
}

/** A plan waits this long at most, then 503: the apps say so, and give up by themselves at 15 s. */
const MAX_WAIT_MS = 10_000;
/** Shared vehicles take their own look at Valhalla: such plans have a limit of their own. */
const isSharing = (params: URLSearchParams) =>
  ["preTransitModes", "postTransitModes", "directModes"].some((p) =>
    (params.get(p) ?? "").toUpperCase().includes("RENTAL"),
  );
/** Characters of a trip to follow: one of ten rides has 2,500. */
const MAX_FOLLOWED = 20_000;

/** A Tour to a goal starts at most this far (hiking time) from it: 4 h up, 4 h down. */
const MAX_TOUR_HALF_S = 4 * 3600;
/** A Stage's length (DIN time) asked for: from 1 h to a long day. */
const STAGE_MIN_S = 3600;
const STAGE_MAX_S = 10 * 3600;
/** The trip there, at most: MOTIS' onetoall_max_travel_minutes (import-transit.sh). */
const MAX_HIKE_TRAVEL_S = 3 * 3600;
/** Travel-time areas (minutes), and how many at once: beyond, most of a country is in reach. */
const REACH_CONTOUR = { min: 5, max: 90, most: 4 };
/** Stops in an answer without areas. */
const REACH_STOPS = 1500;
/** Somebody switches between 30, 60 and 90 minutes and back: answers of up to 200 kB. */
const REACH_KEPT = 20;
const REACH_KEPT_MS = 10 * 60_000;
/** Waiting for its turn (an answer takes up to 6 s then): the apps give up at 30 s. */
const REACH_WAIT_MS = 15_000;
/**
 * Areas per client, working or waiting, and as many hikes: a new one takes the place of the oldest waiting.
 * The apps ask for one of each at a time, and an address can be several people's.
 */
const PER_CLIENT = 2;
const ownerOf = (client: string, kind: "area" | "hike"): Owner => ({
  client,
  kind,
  most: isPrivateAddress(client) && !limitsPrivateClients() ? undefined : PER_CLIENT,
});

/**
 * An answer in JSON Lines when there is something to show before it is ready: the first line is that,
 * the second the answer. There is none when it fails. Otherwise just the answer.
 */
async function inTwoLines(
  asked: AbortSignal,
  answer: (early: (first: unknown) => void, signal: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const gone = new AbortController();
  let early: (first: unknown) => void = () => {};
  const first = new Promise<unknown>((resolve) => {
    early = resolve;
  });
  const whole = answer(early, AbortSignal.any([asked, gone.signal]));
  const head = await Promise.race([whole, first]);
  if (head instanceof Response) return head;
  const utf8 = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(lines) {
      lines.enqueue(utf8.encode(`${JSON.stringify(head)}\n`));
      const last = await whole;
      const text = await last.text();
      if (gone.signal.aborted) return;
      if (last.ok) lines.enqueue(utf8.encode(`${text}\n`));
      lines.close();
    },
    cancel: () => gone.abort(),
  });
  // (the gateway compresses `application/json*`)
  return new Response(body, { headers: { "content-type": "application/jsonl" } });
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  // each plan with shared vehicles asks Valhalla for dozens of trees: don't pile them up
  const maxPlans = deps.maxPlans ?? MAX_PLANS;
  const plans = new Line(maxPlans, Math.ceil(maxPlans / 2), deps.maxQueued ?? 64);
  // (no limit on those waiting: only the plans above ask)
  const searches = new Line(
    deps.maxSearches ?? MAX_SEARCHES,
    deps.maxFarSearches ?? MAX_FAR_SEARCHES,
  );
  const limits = deps.limits ?? defaultLimits();
  // One at a time, and not in the line of the plans, which never wait for them: a search looks at
  // everything that runs between two places, with up to some 350 MB
  const chanceSearches = new Line(1, 1);
  /** By the plan's `chancesId`: the apps ask as soon as the plan is there. */
  const chances = new TtlCache<{ of: ChancesOf; trips?: Promise<TripChances[] | undefined> }>(
    200,
    5 * 60_000,
  );
  // (some 20 MB each, and the import asks once a day)
  const fileLimit = deps.fileLimit ?? new RateLimiter(5, 1 / 60);
  const sharingCredits: SharingCredits = deps.sharingCredits ?? new Map();
  const oldApps = forOldApps(sharingCredits);

  app.get("/api/v6/stoptimes", async (c) => {
    try {
      const board = await deps.motis.stopTimes(new URL(c.req.url).search, c.req.raw.signal);
      nameTrains(board.stopTimes); // (first: it finds some trains' numbers)
      const stopTimes = departures(board.stopTimes, c.req.query("arriveBy") === "true");
      boardNotices(stopTimes);
      const noTimetable = deps.endedStops?.board(new URL(c.req.url).searchParams, board.stopTimes);
      return c.json({
        ...board,
        stopTimes,
        ...(noTimetable && { noTimetable }),
        credits: TRANSIT_CREDITS,
      });
    } catch (e) {
      if (e instanceof MotisError)
        return c.body(e.body, e.status as 400, { "content-type": "application/json" });
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      if (e instanceof Error && e.name === "TimeoutError") return c.json({ error: "timeout" }, 504);
      return c.json({ error: "departures failed" }, 502);
    }
  });

  app.get("/api/v6/plan", async (c) => {
    const params = new URL(c.req.url).searchParams;
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    if (!limits.plans.take(client) || (isSharing(params) && !limits.sharing.take(client)))
      return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    const from = parsePlace(params.get("fromPlace"));
    const to = parsePlace(params.get("toPlace"));
    const reach = from && to ? reachOf(from, to) : "near"; // (without both: a 400 at once)
    const until = Date.now() + MAX_WAIT_MS;
    const answer = (res: MotisPlan) => {
      deps.addOccupancy?.(res);
      for (const { legs } of res.itineraries) nameTrains(legs);
      planNotices(res.itineraries);
      const trips = [...res.direct, ...res.itineraries];
      const used = creditVehicles(trips, sharingCredits);
      // Android 0.9 puts the last answer's publishers under every trip on the screen, also one from
      // an answer before: it always gets all it can have vehicles of
      const sharing = namesPublishers(params) ? used : TRANSIT_CREDITS.sharing;
      const noTimetable = deps.endedStops?.trip([from, to], params);
      return {
        ...res,
        ...(noTimetable && { noTimetable }),
        credits: { ...TRANSIT_CREDITS, sharing },
      };
    };
    const whole = async (signal: AbortSignal, early?: (res: MotisPlan) => void) => {
      let leave: (() => void) | undefined;
      try {
        leave = await plans.enter(reach, until, signal);
        const turn = turnsIn(searches, reach, until);
        // (`deps` as it is now: main.ts replaces the car parks and airports when their files change)
        const res = await plan(
          {
            ...deps,
            forOldApps: oldApps,
            turn,
            chances: { set: (id, of) => chances.set(id, { of }) },
            early,
          },
          params,
          signal,
        );
        return c.json(answer(res));
      } catch (e) {
        if (e instanceof PlanError) return c.json({ error: e.message }, e.status as 400);
        // MOTIS' own answer for bad requests (unknown parameter values …), as it would be
        if (e instanceof MotisError && e.status >= 400 && e.status < 500)
          return c.body(e.body, e.status as 400, { "content-type": "application/json" });
        if (signal.aborted) return c.body(null, 499 as 400);
        if (e instanceof Error && e.name === "TimeoutError")
          return c.json({ error: "timeout" }, 504);
        console.error(
          `${new Date().toISOString()} plan failed:`,
          e instanceof Error ? e.message : e,
        );
        const status = e instanceof ValhallaError || e instanceof MotisError ? 502 : 500;
        return c.json({ error: "plan failed" }, status);
      } finally {
        leave?.();
      }
    };
    // (shared vehicles: what takes long is before the first trips are there)
    if (params.get("early") !== "true" || isSharing(params)) return whole(c.req.raw.signal);
    // (the trips share their rides with those of the plan, which are still to be worked on)
    return inTwoLines(c.req.raw.signal, (early, signal) =>
      whole(signal, (res) => early(answer(structuredClone(res)))),
    );
  });

  // When one gets there with each trip of a plan that was asked for with `chances=true`, by its
  // `chancesId`, in the same order
  app.get("/api/v6/chances", async (c) => {
    if (!limits.plans.take(clientKey(c.req.header("x-client-ip"), remoteOf(c))))
      return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    const plan = chances.get(c.req.query("id") ?? "");
    if (!plan) return c.json({ error: "unknown plan" }, 404);
    const { of } = plan;
    // (one search a plan, however often it is asked for, also when who asked first has gone)
    plan.trips ??= askForChances(of, Date.now(), (query, question) => {
      const signal = AbortSignal.timeout(MAX_WAIT_MS);
      // (one that starts still has the time MOTIS may take)
      const turn = turnsIn(chanceSearches, "near", Date.now() + MAX_WAIT_MS - STRATEGY_S * 1000);
      return deps.motis.strategy(query, question, of.fromOffsets, of.toOffsets, signal, turn);
    });
    try {
      const trips = await plan.trips;
      return trips ? c.json({ trips }) : c.json({ error: "no chances" }, 501);
    } catch (e) {
      delete plan.trips;
      if (e instanceof PlanError || (e as Error).name === "TimeoutError")
        return c.json({ error: "busy" }, 503);
      // (such a question, with stops on the way for example, it doesn't take)
      if (e instanceof MotisError && e.status < 500) return c.json({ error: "no chances" }, 501);
      console.error(`${new Date().toISOString()} chances failed:`, e);
      return c.json({ error: "chances failed" }, 502);
    }
  });

  // How a trip does that somebody is on, and what else they can do from where they are. In a body:
  // the trip is nobody's business but theirs, and a query would be in logs
  app.post("/api/v6/follow", async (c) => {
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    const tooMany = () =>
      c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    if (!limits.plans.take(client)) return tooMany();
    const text = await c.req.text();
    const trip = text.length <= MAX_FOLLOWED ? parseFollowed(text) : undefined;
    if (!trip) return c.json({ error: "bad trip" }, 400);
    if (isSharing(trip.query) && !limits.sharing.take(client)) return tooMany();
    const until = Date.now() + MAX_WAIT_MS;
    const { signal } = c.req.raw;
    let leave: (() => void) | undefined;
    try {
      const reach = reachOf(trip.from, trip.to);
      leave = await plans.enter(reach, until, signal);
      const turn = turnsIn(searches, reach, until);
      const keep = { set: (id: string, of: ChancesOf) => chances.set(id, { of }) };
      const res = await follow({ ...deps, turn, chances: keep }, trip, signal);
      if (res.plan) {
        for (const { legs } of res.plan.itineraries) nameTrains(legs);
        planNotices(res.plan.itineraries);
      }
      return c.json({ ...res, credits: TRANSIT_CREDITS });
    } catch (e) {
      if (e instanceof PlanError) return c.json({ error: e.message }, e.status as 400);
      if (signal.aborted) return c.body(null, 499 as 400);
      if (e instanceof Error && e.name === "TimeoutError") return c.json({ error: "timeout" }, 504);
      console.error(
        `${new Date().toISOString()} follow failed:`,
        e instanceof Error ? e.message : e,
      );
      return c.json({ error: "follow failed" }, 502);
    } finally {
      leave?.();
    }
  });

  // Park-and-ride and hiking car parks near a point (an Outing by car looks for one for hikers)
  app.get("/api/v1/carparks", (c) => {
    const lat = Number(c.req.query("lat"));
    const lon = Number(c.req.query("lon"));
    const radius = Number(c.req.query("radius") ?? "1000");
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || !(radius > 0 && radius <= 5000))
      return c.json({ error: "lat, lon and radius (≤ 5000 m) needed" }, 400);
    const list = deps.carParks?.near({ lat, lon }, radius).slice(0, 50) ?? [];
    return c.json(
      list.map(({ distanceM: _, ...p }) => p),
      200,
      {
        "cache-control": "public, max-age=3600",
      },
    );
  });

  // Whose timetables these are, for people (credits.ts)
  app.get("/api/v1/credits", (c) =>
    c.html(
      creditsPage(
        deps.credits ?? [],
        `${c.req.query("lang") ?? ""},${c.req.header("accept-language") ?? ""}`,
        deps.sharingPublishers?.(),
        deps.realtime?.status(),
      ),
      200,
      { "cache-control": "public, max-age=60", vary: "Accept-Language" },
    ),
  );

  // Publishers' files for the import, where only our server can load them, and our times to change for
  // publishers whose portal asks for them (timetables.ts)
  app.get("/api/v1/timetables/:name", async (c) => {
    if (!deps.served) return c.json({ error: "no such file" }, 404);
    if (!fileLimit.take(clientKey(c.req.header("x-client-ip"), remoteOf(c))))
      return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "60" });
    return servedTimetable(deps.served, c.req.param("name"), c.req.raw);
  });

  // How the live feeds are doing (sources.ts): the monitor reports the ones that are too old
  app.get("/api/v1/sources", (c) =>
    c.json<FeedsResponse>({
      sources: transitSources(deps.realtime?.status(), deps.sharingStatus?.(), deps.sharingHosts),
    }),
  );

  // Where a Tour to a goal can start and end, with hiking times (tourstarts.ts)
  app.get("/api/v1/tour-starts", async (c) => {
    const lat = Number(c.req.query("lat"));
    const lon = Number(c.req.query("lon"));
    const sac = Number(c.req.query("sac") ?? "3");
    const max = Number(c.req.query("max") ?? "10800");
    const min = Number(c.req.query("min") ?? "0");
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || !(sac >= 1 && sac <= 6))
      return c.json({ error: "lat, lon and sac (1–6) needed" }, 400);
    if (!(max >= 600 && max <= MAX_TOUR_HALF_S))
      return c.json({ error: `max: 600–${MAX_TOUR_HALF_S} s` }, 400);
    if (!(min >= 0 && min < max)) return c.json({ error: "min: 0 up to max" }, 400);
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    if (!limits.plans.take(client))
      return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    try {
      return c.json(await tourStarts(deps, { lat, lon }, max, sac, c.req.raw.signal, min));
    } catch (e) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      console.error(
        `${new Date().toISOString()} tour starts failed:`,
        e instanceof Error ? e.message : e,
      );
      return c.json({ error: "tour starts failed" }, 502);
    }
  });

  // Hikes by public transport: Stages of waymarked routes a trip reaches, and the Stages of
  // one route (hikes.ts). Each answer asks MOTIS and Valhalla a lot: limited like plans with
  // shared vehicles.
  // one at a time: a discovery reads MOTIS' answers of ~90,000 stops (~20 MB each) and looks
  // each stop up among the routes; the heap that takes is what the container has to spare
  const hikes = new Line(1, 1, 8);

  // Where public transport takes one in time (reach.ts): the stops, or with `contours` the areas on
  // the map. One at a time, and not next to a hike: the answers read are as big.
  const kept = new TtlCache<string>(REACH_KEPT, REACH_KEPT_MS);
  const salt = randomBytes(16);
  app.get("/api/v1/reach", async (c) => {
    const q = (k: string) => c.req.query(k);
    const from = { lat: Number(q("lat") || Number.NaN), lon: Number(q("lon") || Number.NaN) };
    const time = Number(q("time") ?? Date.now());
    const contours = q("contours")?.split(",").map(Number);
    const maxS = contours ? Math.max(...contours) * 60 : Number(q("max") ?? "3600");
    const modes = q("transitModes");
    if (!(Math.abs(from.lat) <= 90 && Math.abs(from.lon) <= 180) || !(Math.abs(time) < 8e15))
      return c.json({ error: "lat, lon and time (epoch ms) needed" }, 400);
    const { min, max, most } = REACH_CONTOUR;
    if (contours && !(contours.length <= most && contours.every((m) => m >= min && m <= max)))
      return c.json({ error: `contours: at most ${most}, ${min}–${max} min` }, 400);
    if (!(maxS >= 300 && maxS <= MAX_HIKE_TRAVEL_S))
      return c.json({ error: `max: 300–${MAX_HIKE_TRAVEL_S} s` }, 400);
    if (modes !== undefined && !/^[A-Z_]+(,[A-Z_]+){0,40}$/.test(modes))
      return c.json({ error: "transitModes: names of MOTIS' modes" }, 400);
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    const tooMany = () =>
      c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    if (!limits.plans.take(client)) return tooMany();
    const { timetable } = deps;
    if (timetable && (time + HOUR_MS <= timetable.from || time >= timetable.until)) {
      const none = "outside-timetable";
      const empty = { type: "FeatureCollection", features: [], none, timetable };
      return c.json(contours ? { ...empty, credits: TRANSIT_CREDITS } : { stops: [], none });
    }
    // (no place somebody starts from is kept as such)
    const key = createHash("sha256")
      .update(salt)
      .update(JSON.stringify([from, time, contours ?? maxS, modes]))
      .digest("hex");
    const json = { "content-type": "application/json" };
    const known = kept.get(key);
    if (known) return c.body(known, 200, json);
    if (!limits.sharing.take(client)) return tooMany();
    const { signal } = c.req.raw;
    let leave: (() => void) | undefined;
    try {
      const owner = ownerOf(client, "area");
      leave = await hikes.enter("near", Date.now() + REACH_WAIT_MS, signal, owner);
      const until = Date.now() + MAX_WAIT_MS;
      const query: ReachQuery = { from, time, maxS, modes };
      const turn = turnsIn(searches, "near", until);
      const found = await reachedStops({ ...deps, turn }, query, signal);
      const none = typeof found === "string" ? { none: found } : {};
      const stops = typeof found === "string" ? [] : found;
      const { walkSpeed } = deps.valhalla;
      const answer = contours
        ? {
            type: "FeatureCollection",
            features: stops.length
              ? await reachAreas(from, stops, contours, walkSpeed, signal)
              : [],
            ...none,
            credits: TRANSIT_CREDITS,
          }
        : { stops: thinned(stops, maxS, walkSpeed, REACH_STOPS), ...none };
      const body = JSON.stringify(answer);
      kept.set(key, body);
      return c.body(body, 200, json);
    } catch (e) {
      if (signal.aborted) return c.body(null, 499 as 400);
      if (e instanceof PlanError) return c.json({ error: e.message }, e.status as 503);
      // (a mode it doesn't know)
      if (e instanceof MotisError && e.status === 400) return c.json({ error: "bad request" }, 400);
      console.error(
        `${new Date().toISOString()} reach failed:`,
        e instanceof Error ? e.message : e,
      );
      return c.json({ error: "reach failed" }, 502);
    } finally {
      leave?.();
    }
  });
  const stageLimits = (q: (k: string) => string | undefined) => {
    const min = Number(q("min") ?? "10800");
    const max = Number(q("max") ?? "21600");
    return min >= STAGE_MIN_S && min < max && max <= STAGE_MAX_S ? { min, max } : undefined;
  };
  const hikesCall = async (c: Context, run: (routes: HikingRoutes) => Promise<Response>) => {
    const routes = await deps.hikingRoutes;
    if (c.req.raw.signal.aborted) return c.body(null, 499 as 400); // (gone while they loaded)
    if (!routes?.size) return c.json({ error: "no hiking routes" }, 503);
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    const tooMany = () =>
      c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
    if (!limits.plans.take(client) || !limits.sharing.take(client)) return tooMany();
    let leave: (() => void) | undefined;
    try {
      const owner = ownerOf(client, "hike");
      leave = await hikes.enter("near", Number.POSITIVE_INFINITY, c.req.raw.signal, owner);
      return await run(routes);
    } catch (e) {
      // (busy. Not 503: the apps then say that there are no hikes here)
      if (e instanceof PlanError) return tooMany();
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      console.error(
        `${new Date().toISOString()} hikes failed:`,
        e instanceof Error ? e.message : e,
      );
      return c.json({ error: "hikes failed" }, 502);
    } finally {
      leave?.();
    }
  };
  app.get("/api/v1/hikes", async (c) => {
    const q = (k: string) => c.req.query(k);
    const lat = Number(q("lat"));
    const lon = Number(q("lon"));
    const time = Number(q("time") ?? Date.now());
    const travel = Number(q("travel") ?? "7200");
    const minTravel = Number(q("mintravel") ?? "0");
    const stage = stageLimits(q);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || !Number.isFinite(time))
      return c.json({ error: "lat, lon and time (epoch ms) needed" }, 400);
    if (!stage) return c.json({ error: `min < max, ${STAGE_MIN_S}–${STAGE_MAX_S} s` }, 400);
    if (!(travel >= 900 && travel <= MAX_HIKE_TRAVEL_S && minTravel >= 0 && minTravel < travel))
      return c.json({ error: `travel: 900–${MAX_HIKE_TRAVEL_S} s, mintravel below it` }, 400);
    return hikesCall(c, async (hikingRoutes) => {
      const stages = await discoverHikes(
        { ...deps, hikingRoutes },
        { lat, lon },
        new Date(time),
        stage.min,
        stage.max,
        travel,
        c.req.raw.signal,
        minTravel,
      );
      return c.json({ stages });
    });
  });
  app.get("/api/v1/hikes/route", async (c) => {
    const q = (k: string) => c.req.query(k);
    const id = q("id") ?? "";
    const lat = Number(q("lat"));
    const lon = Number(q("lon"));
    const stage = stageLimits(q);
    if (!/^r\d+$/.test(id) || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
      return c.json({ error: "id (r…), lat and lon needed" }, 400);
    if (!stage) return c.json({ error: `min < max, ${STAGE_MIN_S}–${STAGE_MAX_S} s` }, 400);
    return hikesCall(c, async (hikingRoutes) => {
      const d = { motis: deps.motis, valhalla: deps.valhalla, heights: deps.heights, hikingRoutes };
      const stages = await stagesOfRoute(
        d,
        id,
        { lat, lon },
        stage.min,
        stage.max,
        c.req.raw.signal,
      );
      return stages ? c.json({ stages }) : c.json({ error: "no such hiking route" }, 404);
    });
  });

  // MOTIS' realtime feeds (realtime.ts). Not routed by the gateway: only MOTIS asks.
  app.get("/internal/gtfs-rt/:id", (c) => {
    const answer = deps.realtime?.get(c.req.param("id")) ?? { status: 404 as const };
    if (answer.status !== 200) return c.body(null, answer.status, { "cache-control": "no-store" });
    return c.body(readCopy(answer.file), 200, {
      "content-type": "application/x-protobuf",
      "cache-control": "no-store",
      ...(answer.lastModified && { "last-modified": answer.lastModified }),
    });
  });

  app.get("/health", (c) => {
    const m = process.memoryUsage();
    const mb = (n: number) => Math.round(n / 1e5) / 10;
    return c.json({
      ok: true,
      // MB; a heap cap (TRANSIT_HEAP_MB) well above heapUsed after a sharing plan is enough
      memory: {
        rss: mb(m.rss),
        heapUsed: mb(m.heapUsed),
        heapTotal: mb(m.heapTotal),
        external: mb(m.external),
      },
      // plans, and their searches in MOTIS
      plans: plans.status(),
      searches: searches.status(),
      sharing: deps.sharingStatus?.(),
      realtime: deps.realtime?.status(),
    });
  });
  return app;
}
