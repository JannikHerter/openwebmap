import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { boxAround, distanceM, type LatLon } from "./geo.ts";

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
  distance?: number;
  legGeometry: { points: string; precision: number; length: number };
  rental?: Record<string, unknown>;
  [k: string]: unknown;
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

/** `{stopId, duration (seconds), mode}`: a precomputed way to or from a stop. */
export interface PlanOffset {
  stopId: string;
  duration: number;
  mode: "WALK" | "BIKE" | "CAR";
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

export class Motis {
  private readonly base: string;
  private readonly fetch: typeof fetch;
  /** MOTIS' `stops_max_results` limit (data/transit/live/config.yml). */
  private readonly maxStops: number;

  constructor(base: string, fetchFn: typeof fetch = fetch, maxStops = 2000) {
    this.base = base;
    this.fetch = fetchFn;
    this.maxStops = maxStops;
  }

  private async get(path: string, signal?: AbortSignal): Promise<unknown> {
    const res = await this.fetch(`${this.base}${path}`, { signal: withTimeout(signal, 10_000) });
    const text = await res.text();
    if (!res.ok) throw new MotisError(res.status, text);
    return JSON.parse(text);
  }

  /**
   * A GET whose answer may be megabytes, with node:http: undici's fetch (Node 24) fails an
   * assertion that ends the process when a large answer is ended by closing the connection,
   * as MOTIS' are (no Content-Length).
   */
  private getLarge(path: string, signal?: AbortSignal): Promise<unknown> {
    const url = `${this.base}${path}`;
    const get = url.startsWith("https:") ? httpsGet : httpGet;
    return new Promise((resolve, reject) => {
      const req = get(url, { signal: withTimeout(signal, 10_000) }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", reject);
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const status = res.statusCode ?? 0;
          if (status < 200 || status > 299) reject(new MotisError(status, text));
          else {
            try {
              resolve(JSON.parse(text));
            } catch (e) {
              reject(e);
            }
          }
        });
      });
      req.on("error", reject);
    });
  }

  /**
   * Every stop reachable from stop `stopId` leaving at `time` within `maxMinutes` (MOTIS'
   * one-to-all, limited by `onetoall_max_travel_minutes` and `onetoall_max_results`): the
   * hikes a trip can reach (hikes.ts).
   */
  async oneToAll(
    stopId: string,
    time: Date,
    maxMinutes: number,
    signal?: AbortSignal,
  ): Promise<Array<{ stop: MotisStop; minutes: number }>> {
    const q = new URLSearchParams({
      one: stopId,
      time: time.toISOString(),
      maxTravelTime: String(Math.floor(maxMinutes)),
    });
    const res = (await this.getLarge(`/api/v1/one-to-all?${q}`, signal)) as {
      all?: Array<{ place: MotisStop; duration: number }>;
    };
    return (res.all ?? [])
      .filter((r) => r.place.stopId)
      .map((r) => ({ stop: r.place, minutes: r.duration }));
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

  /** POST /api/v6/plan: the query string as for GET, the offsets in the body. */
  async plan(
    query: URLSearchParams,
    fromOffsets: PlanOffset[],
    toOffsets: PlanOffset[],
    signal?: AbortSignal,
  ): Promise<MotisPlan> {
    const res = await this.fetch(`${this.base}/api/v6/plan?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fromOffsets, toOffsets }),
      // MOTIS itself stops at routing_max_timeout_seconds (20 s)
      signal: withTimeout(signal, 30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new MotisError(res.status, text);
    return JSON.parse(text) as MotisPlan;
  }
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, t]) : t;
}
