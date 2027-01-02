import { stat } from "node:fs/promises";
import { get as httpGet, request as httpRequest } from "node:http";
import { get as httpsGet, request as httpsRequest } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import type { StopTime } from "./departures.ts";
import { boxAround, distanceM, type LatLon } from "./geo.ts";
import { routerUrl } from "./router-url.ts";
import { checkTransfers, type ShortTransfers } from "./short-transfers.ts";
import { delaysForMotis } from "./strategy/delays.ts";

/** The parts of MOTIS' API (v2.11, /api/v6) this service reads and writes. */
export interface MotisPlace {
  name: string;
  stopId?: string;
  lat: number;
  lon: number;
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  vertexType?: string;
  [k: string]: unknown;
}

export interface MotisLeg {
  mode: string;
  from: MotisPlace;
  to: MotisPlace;
  duration: number;
  startTime: string;
  endTime: string;
  scheduledStartTime: string;
  scheduledEndTime: string;
  realTime: boolean;
  scheduled?: boolean;
  routeId?: string;
  agencyId?: string;
  tripShortName?: string;
  /** What the apps show: the line's name, else the trip's. */
  displayName?: string;
  alerts?: unknown[];
  intermediateStops?: MotisPlace[];
  distance?: number;
  legGeometry: { points: string; precision: number; length: number };
  rental?: Record<string, unknown>;
  [k: string]: unknown;
}

/** A vehicle's whole way ({@link Motis.vehicle}). */
export interface MotisVehicle extends MotisLeg {
  /** The trip ids under which it runs, one after the other. */
  numbers: string[];
}

/** One way of the parts of a vehicle's, with the name of the one that is `tripId`. */
export function joined(legs: MotisLeg[], tripId: string): MotisVehicle | undefined {
  // (when one number of it is cancelled the rest still runs)
  const gone = (leg: MotisLeg, stop: MotisPlace) =>
    leg.cancelled === true ? { ...stop, cancelled: true } : stop;
  const parts = legs.map((leg) => ({
    ...{ from: gone(leg, leg.from), to: gone(leg, leg.to), tripId: leg.tripId },
    ...{ startTime: leg.startTime, endTime: leg.endTime },
    between: (leg.intermediateStops ?? []).map((stop) => gone(leg, stop)),
  }));
  const [first, last] = [parts[0], parts.at(-1)];
  const named = legs.find((l) => l.tripId === tripId) ?? legs[0];
  if (!first || !last || !named) return undefined;
  const between = parts.flatMap((leg, i): MotisPlace[] => {
    const next = parts[i + 1];
    // (it is at the same stop when its number changes: there with one, gone with the other)
    const change = next && {
      ...next.from,
      arrival: leg.to.arrival,
      scheduledArrival: leg.to.scheduledArrival,
      arrivalTimestampReason: leg.to.arrivalTimestampReason,
      dropoffType: leg.to.dropoffType,
      cancelled: leg.to.cancelled === true && next.from.cancelled === true,
    };
    return [...leg.between, ...(change ? [change] : [])];
  });
  return {
    ...named,
    from: first.from,
    to: last.to,
    intermediateStops: between,
    startTime: first.startTime,
    endTime: last.endTime,
    numbers: parts.flatMap((l) => (typeof l.tripId === "string" ? [l.tripId] : [])),
  };
}

export interface MotisItinerary {
  duration: number;
  startTime: string;
  endTime: string;
  transfers: number;
  legs: MotisLeg[];
  [k: string]: unknown;
}

export interface MotisPlan {
  from?: MotisPlace;
  to?: MotisPlace;
  direct: MotisItinerary[];
  itineraries: MotisItinerary[];
  previousPageCursor?: string;
  nextPageCursor?: string;
  [k: string]: unknown;
}

export interface MotisStop {
  stopId: string;
  name: string;
  lat: number;
  lon: number;
  modes?: string[];
  parentId?: string;
}

/** A stop one-to-all reaches, `minutes` after leaving. */
export interface ReachedStop {
  stop: { stopId: string; name: string; lat: number; lon: number };
  minutes: number;
}

/**
 * The elements of the arrays directly in a JSON answer's top object (one-to-all's `all`), each
 * parsed on its own as its text arrives in pieces: a 20 MB answer never becomes one string or
 * one object tree. Everything else (`one`) is skipped.
 */
export class JsonArrayItems {
  /** The open objects and arrays, `{` or `[`. */
  private readonly open: string[] = [];
  private inString = false;
  private escaped = false;
  /** A closed connection alone is no guarantee we got all the stops. */
  complete = false;
  /** The current element's text so far, while one is being read. */
  private item: string | undefined;
  private readonly onItem: (value: unknown) => void;

  constructor(onItem: (value: unknown) => void) {
    this.onItem = onItem;
  }

  push(chunk: string): void {
    // where the current element starts in this chunk (0: it began in an earlier one)
    let from = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === 0x5c) this.escaped = true;
        else if (c === 0x22) this.inString = false;
        continue;
      }
      if (c === 0x22) this.inString = true;
      else if (c === 0x7b || c === 0x5b) {
        // an element: an object right inside an array of the top object
        if (this.open.length === 2 && this.open[1] === "[") {
          this.item = "";
          from = i;
        }
        this.open.push(c === 0x7b ? "{" : "[");
      } else if (c === 0x7d || c === 0x5d) {
        this.open.pop();
        if (this.open.length === 0 && c === 0x7d) this.complete = true;
        if (this.open.length === 2 && this.item !== undefined) {
          const text = this.item + chunk.slice(from, i + 1);
          this.item = undefined;
          this.onItem(JSON.parse(text));
        }
      }
    }
    if (this.item !== undefined) {
      this.item += chunk.slice(from);
    }
  }
}

/**
 * Only where the stops of a one-to-all answer are and the minutes there: an eighth of the time
 * JsonArrayItems takes, for an answer that needs dozens of them (reach.ts). Inside a name the
 * quotes are escaped, so these keys are only ever keys.
 */
export class ReachedPlaces {
  private static readonly PART = /"lat":([^,]+),"lon":([^,}]+)[,}]|"duration":(\d+)[,}]/g;
  private rest = "";
  private lat = Number.NaN;
  private lon = Number.NaN;
  private readonly onPlace: (lat: number, lon: number, minutes: number) => void;

  constructor(onPlace: (lat: number, lon: number, minutes: number) => void) {
    this.onPlace = onPlace;
  }

  push(chunk: string): void {
    const text = this.rest + chunk;
    let done = 0;
    for (const m of text.matchAll(ReachedPlaces.PART)) {
      done = m.index + m[0].length - 1;
      if (m[3] === undefined) {
        this.lat = Number(m[1]);
        this.lon = Number(m[2]);
      } else this.onPlace(this.lat, this.lon, Number(m[3]));
    }
    this.rest = text.slice(done);
  }

  /** As JsonArrayItems': the end of the list (its last stop, or none), and of the answer. */
  get complete(): boolean {
    return /(?:\}|"all":\s*\[)\s*\]\s*\}\s*$/.test(this.rest);
  }
}

/** `{stopId, duration (seconds), mode}`: a precomputed way to or from a stop. */
export interface PlanOffset {
  stopId: string;
  duration: number;
  mode: "WALK" | "BIKE" | "CAR";
}

/** Seconds MOTIS may look for the chances of a plan's trips: without an answer there are none. */
export const STRATEGY_S = 8;

/** What is left of a time limit for MOTIS' answer to get here, once its search is over. */
const ANSWER_MS = 300;

/** One of several departures to the same destination (Motis.departures). */
export interface Departure {
  time: string;
  /** Minutes. Without: MOTIS' longest, five days. */
  maxTravelTime?: number | undefined;
  fromOffsets: PlanOffset[];
}

/** What is asked of Motis.strategy, besides the plan's query. */
export interface StrategyQuestion {
  /** As of when the delays are, not after the query's time. */
  now: string;
  /** Nothing that arrives later is looked at. */
  until: string;
  trips: Array<{
    /** By the timetable. */
    rides: Array<{
      tripId: string;
      fromStopId: string;
      departure: string;
      toStopId: string;
      arrival: string;
    }>;
    /** Seconds from the last stop to the destination. */
    egress: number;
    /** One already sits in the first of them. */
    aboard?: true;
  }>;
}

/** When one is there, with a trip and with what is best when it doesn't work out. */
export interface ArrivalChances {
  /** The chance of each minute, ascending; none: nothing can be said. */
  arrivals: Array<{ time: string; chance: number }>;
  /** Of not being there by `until`. */
  never: number;
  /** The delays of one of its vehicles aren't measured. */
  guessed: boolean;
}

export class MotisError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`motis ${status}`);
    this.name = "MotisError";
    this.status = status;
    this.body = body;
  }
}

/**
 * fetch with node:http, for MOTIS: undici's (Node 24) fails an assertion that ends the process when
 * a large answer is ended by closing the connection, as MOTIS' are (no Content-Length).
 */
export const httpFetch = (async (input: string, init: RequestInit = {}) => {
  const url = await routerUrl(input, init.signal);
  return new Promise<Response>((resolve, reject) => {
    const { method = "GET", headers, body, signal } = init;
    const request = url.startsWith("https:") ? httpsRequest : httpRequest;
    const req = request(
      url,
      { method, headers: headers as Record<string, string>, ...(signal ? { signal } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("error", reject);
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502 })),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}) as typeof fetch;

/**
 * Waits until MOTIS may be asked, and then asks (line.ts). Fails with the signal's reason as soon
 * as that ends, also while MOTIS is still at it.
 */
export type Turn = <T>(ask: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/** For who sits in a vehicle when a trip starts: MOTIS doesn't know that its first change is out of that. */
export interface ChangeFirst {
  /** The trip with the ride they are on. */
  withRide(it: MotisItinerary): MotisItinerary;
  /** Seconds for that change that the offsets have. */
  changeS: number;
}

export class Motis {
  private readonly base: string;
  private readonly fetch: typeof fetch;
  /** MOTIS' `stops_max_results` limit (data/transit/live/config.yml). */
  private readonly maxStops: number;

  private readonly shortTransfers: ShortTransfers | undefined;

  constructor(
    base: string,
    fetchFn: typeof fetch = httpFetch,
    maxStops = 2000,
    shortTransfers?: ShortTransfers,
  ) {
    this.shortTransfers = shortTransfers;
    this.base = base;
    this.fetch = fetchFn;
    this.maxStops = maxStops;
  }

  private async get(path: string, signal?: AbortSignal, timeoutMs = 10_000): Promise<unknown> {
    const res = await this.fetch(`${this.base}${path}`, { signal: withTimeout(signal, timeoutMs) });
    const text = await res.text();
    if (!res.ok) throw new MotisError(res.status, text);
    return JSON.parse(text);
  }

  /**
   * A GET whose answer is tens of megabytes, with node:http (see httpFetch). The elements of the
   * answer's array go through `items` as they arrive: the whole answer is never held at once.
   */
  private async getItems(
    path: string,
    items: JsonArrayItems | ReachedPlaces,
    signal?: AbortSignal,
  ): Promise<void> {
    const until = withTimeout(signal, 10_000);
    const url = await routerUrl(`${this.base}${path}`, until);
    const get = url.startsWith("https:") ? httpsGet : httpGet;
    return new Promise((resolve, reject) => {
      const req = get(url, { signal: until }, (res) => {
        const status = res.statusCode ?? 0;
        res.setEncoding("utf8");
        res.on("error", reject);
        if (status < 200 || status > 299) {
          let text = "";
          res.on("data", (c: string) => {
            if (text.length < 10_000) text += c;
          });
          res.on("end", () => reject(new MotisError(status, text)));
          return;
        }
        res.on("data", (c: string) => {
          try {
            items.push(c);
          } catch (e) {
            req.destroy();
            reject(e);
          }
        });
        res.on("end", () => {
          // Don't rank or reuse a partial list if MOTIS closed mid-answer.
          if (items.complete) resolve();
          else reject(new Error("motis: incomplete one-to-all answer"));
        });
      });
      req.on("error", reject);
    });
  }

  async stopTimes(query: string, signal?: AbortSignal): Promise<{ stopTimes: StopTime[] }> {
    return (await this.get(`/api/v6/stoptimes${query}`, signal)) as { stopTimes: StopTime[] };
  }

  /** A vehicle's whole way with its live times; undefined: MOTIS doesn't have it (any more). */
  async vehicle(tripId: string, signal?: AbortSignal): Promise<MotisVehicle | undefined> {
    // (one that goes on under another number comes in parts, as in a plan)
    const query = new URLSearchParams({
      ...{ tripId, detailedLegs: "false", joinInterlinedLegs: "false" },
    });
    try {
      const { legs } = (await this.get(`/api/v6/trip?${query}`, signal)) as MotisItinerary;
      return joined(legs, tripId);
    } catch (e) {
      if (e instanceof MotisError && e.status < 500) return undefined;
      throw e;
    }
  }

  /**
   * MOTIS v2.11.4 src/endpoints/one_to_all.cc passes nullptr as the realtime timetable.
   * Without a street graph, from a stop, the result depends only on the imported timetable.
   * Never assume this for another version. A timetable swap replaces the file and restarts
   * both services (swap-staged.sh). A missing file or unknown server disables reuse.
   */
  async oneToAllTimetable(file: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      // This small, optional check mustn't hold up a search for the full routing timeout.
      const { serverConfig } = (await this.get("/api/v1/map/initial", signal, 500)) as {
        serverConfig?: { motisVersion?: string; hasStreetRouting?: boolean };
      };
      if (serverConfig?.motisVersion !== "v2.11.4" || serverConfig.hasStreetRouting !== false)
        return;
      const s = await stat(file, { bigint: true });
      if (s.isFile()) return `${s.dev}:${s.ino}:${s.mtimeNs}`;
    } catch {
      signal?.throwIfAborted();
      return;
    }
  }

  /**
   * Every stop reachable from stop `stopId` leaving at `time` within `maxMinutes` (MOTIS'
   * one-to-all, limited by `onetoall_max_travel_minutes` and `onetoall_max_results`): the
   * hikes a trip can reach (hikes.ts). Only what that needs of each stop is kept: an answer
   * is ~20 MB for 90,000 stops.
   */
  async oneToAll(
    stopId: string,
    time: Date,
    maxMinutes: number,
    signal?: AbortSignal,
  ): Promise<ReachedStop[]> {
    const out: ReachedStop[] = [];
    await this.getItems(
      oneToAllPath(stopId, time, maxMinutes),
      new JsonArrayItems((v) => {
        const r = v as { place?: Partial<MotisStop>; duration?: unknown };
        const p = r.place;
        if (!p?.stopId || typeof r.duration !== "number") return;
        if (typeof p.lat !== "number" || typeof p.lon !== "number") return;
        out.push({
          stop: { stopId: p.stopId, name: p.name ?? "", lat: p.lat, lon: p.lon },
          minutes: r.duration,
        });
      }),
      signal,
    );
    return out;
  }

  /** Where those stops are, and the minutes to each; `modes`: only with these (`transitModes`). */
  async reachedPlaces(
    stopId: string,
    time: Date,
    maxMinutes: number,
    modes?: string,
  ): Promise<Array<{ lat: number; lon: number; minutes: number }>> {
    const out: Array<{ lat: number; lon: number; minutes: number }> = [];
    await this.getItems(
      oneToAllPath(stopId, time, maxMinutes, modes),
      new ReachedPlaces((lat, lon, minutes) => out.push({ lat, lon, minutes })),
    );
    return out;
  }

  /**
   * Stops with departures within `radiusM` of a point. A box with more stops than MOTIS
   * returns at once is split into four.
   */
  async stopsNear(p: LatLon, radiusM: number, signal?: AbortSignal): Promise<MotisStop[]> {
    const [minLat, minLon, maxLat, maxLon] = boxAround(p, radiusM);
    const out = new Map<string, MotisStop>();
    const box = async (
      a: number,
      b: number,
      c: number,
      d: number,
      depth: number,
    ): Promise<void> => {
      let list: MotisStop[] | undefined;
      try {
        list = (await this.get(
          `/api/v6/map/stops?min=${a},${b}&max=${c},${d}`,
          signal,
        )) as MotisStop[];
      } catch (e) {
        // more than stops_max_results: MOTIS answers 422 "too many stops", not a list
        if (!(e instanceof MotisError && e.status === 422 && depth < 6)) throw e;
      }
      if (!list || (list.length >= this.maxStops && depth < 6)) {
        const mLat = (a + c) / 2;
        const mLon = (b + d) / 2;
        await Promise.all([
          box(a, b, mLat, mLon, depth + 1),
          box(a, mLon, mLat, d, depth + 1),
          box(mLat, b, c, mLon, depth + 1),
          box(mLat, mLon, c, d, depth + 1),
        ]);
        return;
      }
      for (const s of list) if (s.modes?.length && distanceM(p, s) <= radiusM) out.set(s.stopId, s);
    };
    await box(minLat, minLon, maxLat, maxLon, 0);
    return [...out.values()];
  }

  /**
   * Whether MOTIS takes several departures in one request, which only our build does
   * (scripts/data/transit-motis, nigiri.departures). Not asked again: another build comes with a
   * new timetable, and with that this service restarts too.
   */
  private takesDepartures = true;

  /**
   * The chances of `question.trips`, in the same order, with every vehicle there is for when one of
   * theirs is late, missed or doesn't run (our build's `strategy`, scripts/data/transit-motis).
   * `undefined`: a build that doesn't know it, which answers with ordinary trips.
   */
  async strategy(
    query: URLSearchParams,
    question: StrategyQuestion,
    fromOffsets: PlanOffset[],
    toOffsets: PlanOffset[],
    signal?: AbortSignal,
    turn?: Turn,
  ): Promise<ArrivalChances[] | undefined> {
    const q = new URLSearchParams(query);
    q.set("timeout", String(STRATEGY_S));
    const body = () => {
      return { fromOffsets, toOffsets, strategy: { ...question, delays: delaysForMotis() } };
    };
    const answer = await this.postPlan(q, body, signal, turn);
    return (answer.strategy as { trips: ArrivalChances[] } | undefined)?.trips;
  }

  /**
   * The trips of each departure, in the same order. `undefined`: not searched within `limitMs`.
   * MOTIS is told about the limit: it doesn't notice when nobody waits for its answer any more.
   */
  async departures(
    query: URLSearchParams,
    departures: Departure[],
    toOffsets: PlanOffset[],
    limitMs: number,
    signal?: AbortSignal,
    turn?: Turn,
  ): Promise<Array<MotisItinerary[] | undefined>> {
    const [first, ...others] = departures;
    if (!first) return [];
    const one = (d: Departure) => {
      const q = new URLSearchParams(query);
      q.set("time", d.time);
      if (d.maxTravelTime === undefined) q.delete("maxTravelTime");
      else q.set("maxTravelTime", String(d.maxTravelTime));
      return q;
    };
    const out = new Array<MotisItinerary[] | undefined>(departures.length).fill(undefined);
    if (limitMs < 2 * ANSWER_MS) return out;
    const began = Date.now();
    // These follow-up searches share a deadline. An invalid change alone
    // means the way on is unknown, not that there is no later connection.
    const ways = (trips: MotisItinerary[]) => {
      if (!this.shortTransfers || !trips.length) return trips;
      const eligible = trips.filter((it) => !this.shortTransfers?.(it, query));
      return eligible.length ? eligible : undefined;
    };
    if (this.takesDepartures) {
      // (the first one also as MOTIS' own parameters, for a build that knows only these)
      const q = one(first);
      const body = () => {
        // (what waiting for its turn took is gone)
        const left = Math.floor(began + limitMs - ANSWER_MS - Date.now());
        const departuresTimeout = Math.max(1, left);
        return { fromOffsets: first.fromOffsets, toOffsets, departures, departuresTimeout };
      };
      const result = await this.postPlan(q, body, signal, turn);
      const { debugOutput } = result;
      const done = (debugOutput as { n_departures?: number } | undefined)?.n_departures;
      if (done !== undefined) {
        for (let i = 0; i < done; i++)
          out[i] = ways(result.itineraries.filter((it) => it.departure === i));
        return out;
      }
      this.takesDepartures = false;
      console.warn(`${new Date().toISOString()} MOTIS takes one departure at a time: slower`);
      out[0] = ways(result.itineraries);
    } else others.unshift(first);
    const next = others.entries();
    const skipped = departures.length - others.length;
    const worker = async () => {
      for (const [i, d] of next) {
        const found = await this.postPlan(
          one(d),
          () => ({ fromOffsets: d.fromOffsets, toOffsets }),
          signal,
          turn,
        ).catch(() => null);
        if (found) out[i + skipped] = ways(found.itineraries);
      }
    };
    const all = Promise.all(Array.from({ length: 4 }, worker));
    // what is there by then counts
    const late = delay(Math.max(0, began + limitMs - ANSWER_MS - Date.now()), undefined, {
      ref: false,
    });
    await Promise.race([all, late]);
    return [...out];
  }

  /** POST /api/v6/plan: the query string as for GET, the offsets in the body. */
  async plan(
    query: URLSearchParams,
    fromOffsets: PlanOffset[],
    toOffsets: PlanOffset[],
    signal?: AbortSignal,
    turn?: Turn,
    aboard?: ChangeFirst,
  ): Promise<MotisPlan> {
    const search = (q: URLSearchParams, offsets = fromOffsets) =>
      this.postPlan(q, () => ({ fromOffsets: offsets, toOffsets }), signal, turn);
    const plan = await search(query);
    const check = this.shortTransfers;
    if (!check) return plan;
    if (!aboard) return checkTransfers(check, query, plan, (q) => search(q), signal);
    // (its time for a change is for those that it knows)
    const again = (q: URLSearchParams) => {
      const more = Math.max(0, Number(q.get("minTransferTime")) * 60 - aboard.changeS);
      return search(
        q,
        fromOffsets.map((o) => ({ ...o, duration: o.duration + more })),
      );
    };
    return checkTransfers((it, q) => check(aboard.withRide(it), q), query, plan, again, signal);
  }

  private postPlan(
    query: URLSearchParams,
    body: () => unknown,
    signal?: AbortSignal,
    turn?: Turn,
  ): Promise<MotisPlan> {
    // without the signal: MOTIS goes on when its client is gone, so its turn isn't over then
    return turn
      ? turn(() => this.sendPlan(query, body()), signal)
      : this.sendPlan(query, body(), signal);
  }

  private async sendPlan(
    query: URLSearchParams,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<MotisPlan> {
    const res = await this.fetch(`${this.base}/api/v6/plan?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      // MOTIS itself stops at routing_max_timeout_seconds (20 s)
      signal: withTimeout(signal, 30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new MotisError(res.status, text);
    return JSON.parse(text) as MotisPlan;
  }
}

function oneToAllPath(stopId: string, time: Date, maxMinutes: number, modes?: string): string {
  const q = new URLSearchParams({
    one: stopId,
    time: time.toISOString(),
    maxTravelTime: String(Math.floor(maxMinutes)),
    ...(modes ? { transitModes: modes } : {}),
  });
  return `/api/v1/one-to-all?${q}`;
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, t]) : t;
}
