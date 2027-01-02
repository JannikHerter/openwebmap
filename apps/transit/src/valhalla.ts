import { decodePolyline } from "@openwebmap/shared/polyline";
import { type LatLon, nearDistanceM } from "./geo.ts";
import { routerUrl } from "./router-url.ts";
import { type CompactExpansion, ExpansionTree, parseExpansion, withNewWays } from "./tree.ts";

/**
 * Valhalla costings we use, with the speeds MOTIS' street router (osr) assumes. "wheelchair"
 * is Valhalla's pedestrian costing with `type: "wheelchair"` (no steps, escalators or steep
 * kerbs).
 */
export type Costing = "pedestrian" | "wheelchair" | "bicycle" | "auto";

/** The midpoint to exclude, and where the walk started or ended on this edge. */
interface StepSpot extends LatLon {
  start?: LatLon;
  end?: LatLon;
}

interface WalkPins {
  start?: LatLon;
  end?: LatLon;
  /** A direct walk's geometry includes the original snaps just inside the pins. */
  direct?: string;
}

const STEP_SEARCH_M = 5;

/** Walking, on foot or in a wheelchair. */
export const isWalk = (c: Costing): boolean => c === "pedestrian" || c === "wheelchair";

/** The costing name Valhalla knows. */
const valhallaCosting = (c: Costing): string => (c === "wheelchair" ? "pedestrian" : c);

export const expansionMinutes = (seconds: number): number => Math.max(1, Math.ceil(seconds / 60));

export interface ValhallaOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Walking speed in m/s (osr's foot profile: 1.2). */
  walkSpeed: number;
  /** Cycling speed in m/s (osr's bike profile: 4.2), for search radii. */
  bikeSpeed: number;
  /**
   * Valhalla's `cycling_speed` (km/h). Valhalla adds time at junctions and on hills, osr
   * doesn't: 18 km/h (with use_hills/use_roads 1) gives the same ride times as osr's 4.2 m/s
   * (median ratio 1.006 over 130 rides from MOTIS answers).
   */
  bikeValhallaKmh?: number;
}

/** A semaphore: Valhalla has a few worker threads, don't queue unbounded work on it. */
export class Limiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }
  async run<T>(f: () => Promise<T>): Promise<T> {
    if (this.active < this.max) this.active++;
    else await new Promise<void>((resolve) => this.queue.push(resolve));
    try {
      return await f();
    } finally {
      // The next one waiting takes over this place. Were it free until that one goes on, a call
      // that comes in between would take it too, and one too many would run.
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

export class Valhalla {
  private readonly opts: ValhallaOptions;
  private readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  private readonly limiter: Limiter;

  constructor(opts: ValhallaOptions, limiter = new Limiter(8)) {
    this.opts = opts;
    this.fetch =
      opts.fetch ?? (async (url, init) => fetch(await routerUrl(url, init.signal), init));
    this.limiter = limiter;
  }

  get walkSpeed(): number {
    return this.opts.walkSpeed;
  }
  get bikeSpeed(): number {
    return this.opts.bikeSpeed;
  }

  costingOptions(costing: Costing, preferLifts = false): Record<string, unknown> {
    if (costing === "pedestrian")
      return { pedestrian: { walking_speed: this.opts.walkSpeed * 3.6 } };
    if (costing === "wheelchair")
      return {
        pedestrian: {
          type: "wheelchair",
          walking_speed: this.opts.walkSpeed * 3.6,
          ...(preferLifts && { elevator_penalty: 0 }),
        },
      };
    if (costing === "bicycle")
      return {
        bicycle: {
          cycling_speed: this.opts.bikeValhallaKmh ?? 18,
          use_hills: 1,
          use_roads: 1,
        },
      };
    return {};
  }

  /**
   * Ground heights at the points (Valhalla's /height), in their order; undefined where it has
   * none: the serve host keeps no elevation tiles (ADR 0017), so there it answers null for all.
   */
  async heights(points: LatLon[], signal?: AbortSignal): Promise<Array<number | undefined>> {
    const res = (await this.post(
      "/height",
      { shape: points.map((p) => ({ lat: p.lat, lon: p.lon })) },
      signal,
    )) as { height?: Array<number | null> };
    return points.map((_, i) => {
      const h = res.height?.[i];
      return typeof h === "number" ? h : undefined;
    });
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    return JSON.parse((await this.postBytes(path, body, signal)).toString("utf8"));
  }

  private async postBytes(path: string, body: unknown, signal?: AbortSignal): Promise<Buffer> {
    return this.limiter.run(async () => {
      const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 10_000);
      const res = await this.fetch(`${this.opts.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const bytes = await readLimited(res, MAX_RESPONSE_BYTES);
      if (!res.ok) throw new ValhallaError(res.status, bytes.toString("utf8", 0, 300));
      return bytes;
    });
  }

  /**
   * Travel times between points (null: no way). Split into requests of at most
   * `pairsPerRequest` pairs (Valhalla's public matrix limit is 100).
   */
  async matrix(
    sources: LatLon[],
    targets: LatLon[],
    costing: Costing,
    signal?: AbortSignal,
    pairsPerRequest = 100,
    /** Costing options instead of `costing`'s own (a hike's, tourstarts.ts). */
    options?: Record<string, unknown>,
  ): Promise<Array<Array<{ timeS: number; distM: number } | null>>> {
    const out = sources.map(() => targets.map((): { timeS: number; distM: number } | null => null));
    if (!sources.length || !targets.length) return out;
    const perCall = Math.max(1, Math.floor(pairsPerRequest / targets.length));
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < sources.length; i += perCall) {
      const src = sources.slice(i, i + perCall);
      for (let j = 0; j < targets.length; j += pairsPerRequest) {
        const tgt = targets.slice(j, j + pairsPerRequest);
        jobs.push(
          (async () => {
            try {
              const json = (await this.post(
                "/sources_to_targets",
                {
                  sources: src.map((p) => ({ lat: p.lat, lon: p.lon })),
                  targets: tgt.map((p) => ({ lat: p.lat, lon: p.lon })),
                  costing: valhallaCosting(costing),
                  costing_options: options ?? this.costingOptions(costing),
                },
                signal,
              )) as {
                sources_to_targets: Array<Array<{ time: number | null; distance: number | null }>>;
              };
              for (const [a, row] of json.sources_to_targets.entries()) {
                const r = out[i + a];
                if (!r) continue;
                for (const [b, c] of row.entries())
                  if (c.time !== null && c.distance !== null)
                    r[j + b] = { timeS: c.time, distM: c.distance * 1000 };
              }
            } catch (e) {
              if (!(e instanceof ValhallaError && e.status === 400)) throw e;
            }
          })(),
        );
      }
    }
    await Promise.all(jobs);
    return out;
  }

  /**
   * Everything reachable from `origin` (or, with `reverse`, everything from which `origin`
   * is reachable) within `maxSeconds`. Returns undefined when Valhalla can't place the point
   * on its network (e.g. in the sea), like MOTIS without a street match.
   */
  async expansion(
    origin: LatLon,
    costing: Costing,
    maxSeconds: number,
    reverse = false,
    signal?: AbortSignal,
    placements?: boolean[],
  ): Promise<ExpansionTree | undefined> {
    for (const surface of placements ?? (await this.placements(origin, signal))) {
      const at = place(origin, surface);
      const x = await this.expand(at, costing, maxSeconds, reverse, signal);
      if (!x) continue;
      const tree = new ExpansionTree(x, origin, reverse, this.opts.walkSpeed);
      if (!isWalk(costing) || !tree.fewerNodesThan(JOINED_NODES)) return tree;
      // The end of a small network, or a piece of one that is joined to nothing. In the second
      // case Valhalla names the nearest larger one too.
      const joined = { ...at, minimum_reachability: JOINED_NODES, search_cutoff: JOINED_WITHIN_M };
      const y = await this.expand(
        { ...joined, search_filter: { ...at.search_filter, exclude_ferry: true } },
        costing,
        maxSeconds,
        reverse,
        signal,
      ).catch(() => {
        signal?.throwIfAborted();
        return undefined; // the first answer is good without it
      });
      const all = y && withNewWays(x, y);
      return all ? new ExpansionTree(all, origin, reverse, this.opts.walkSpeed, x.n) : tree;
    }
    return undefined;
  }

  /** One tree of ways, or undefined where Valhalla finds no way at the location. */
  private async expand(
    location: Location,
    costing: Costing,
    maxSeconds: number,
    reverse: boolean,
    signal?: AbortSignal,
  ): Promise<CompactExpansion | undefined> {
    try {
      const bytes = await this.postBytes(
        "/expansion",
        {
          locations: [location],
          costing: valhallaCosting(costing),
          costing_options: this.costingOptions(costing),
          contours: [{ time: expansionMinutes(maxSeconds) }],
          action: "isochrone",
          reverse,
          // walking: both directions of two-way edges, each with its own time (closer to
          // MOTIS' own walking times, measured). Riding: one direction per edge (a 15 min
          // bike tree in Berlin has ~60k edges; one-ways stay one-way).
          skip_opposites: !isWalk(costing),
          expansion_properties: ["duration", "distance", "edge_id", "pred_edge_id"],
          format: "pbf",
        },
        signal,
      );
      return parseExpansion(bytes);
    } catch (e) {
      // 171 "No suitable edges near location", 442 "No path could be found"
      if (e instanceof ValhallaError && e.status === 400) return undefined;
      throw e;
    }
  }

  /** A single route (geometry, seconds, metres), or undefined if there is none. */
  async route(
    from: LatLon,
    to: LatLon,
    costing: Costing,
    signal?: AbortSignal,
  ): Promise<{ timeS: number; distM: number; shape: string; ferry?: boolean } | undefined> {
    const [a, b] = await Promise.all([this.placements(from, signal), this.placements(to, signal)]);
    const tries =
      a[0] || b[0]
        ? [
            [a[0] as boolean, b[0] as boolean],
            [false, false],
          ]
        : [[false, false]];
    for (const [sa, sb] of tries as Array<[boolean, boolean]>) {
      try {
        const json = (await this.post(
          "/route",
          {
            locations: [place(from, sa), place(to, sb)],
            costing: valhallaCosting(costing),
            costing_options: this.costingOptions(costing),
            directions_type: "none",
          },
          signal,
        )) as {
          trip: {
            summary: { time: number; length: number; has_ferry?: boolean };
            legs: Array<{ shape: string }>;
          };
        };
        const leg = json.trip.legs[0];
        if (!leg) return undefined;
        return {
          ...(json.trip.summary.has_ferry ? { ferry: true } : {}),
          timeS: json.trip.summary.time,
          distM: json.trip.summary.length * 1000,
          shape: leg.shape,
        };
      } catch (e) {
        if (!(e instanceof ValhallaError && e.status === 400)) throw e;
      }
    }
    return undefined;
  }

  /**
   * How to place a point: off the nearest edge first ([true, false]) when that is a road
   * tunnel or a ferry, else as it is ([false]). See `place`.
   */
  async placements(p: LatLon, signal?: AbortSignal): Promise<boolean[]> {
    try {
      const res = (await this.post(
        "/locate",
        { locations: [{ lat: p.lat, lon: p.lon }], costing: "pedestrian", verbose: true },
        signal,
      )) as Array<{
        edges?: Array<{
          edge?: {
            tunnel?: boolean;
            access?: { car?: boolean };
            classification?: { use?: string };
          };
        }>;
      }>;
      const e = res[0]?.edges?.[0]?.edge;
      const roadTunnel = e?.tunnel && e.access?.car;
      return roadTunnel || e?.classification?.use === "ferry" ? [true, false] : [false];
    } catch (e) {
      if (e instanceof ValhallaError && e.status === 400) return [false];
      throw e;
    }
  }

  /** Metres from each point to the nearest street one can walk on, undefined where none is near. */
  async streetDistances(
    points: LatLon[],
    signal?: AbortSignal,
  ): Promise<Array<number | undefined>> {
    // (0: the nearest place on the street, not a junction up to 5 m from it)
    const locations = points.map(({ lat, lon }) => ({ lat, lon, node_snap_tolerance: 0 }));
    const res = (await this.post(
      "/locate",
      { locations, costing: "pedestrian", verbose: false },
      signal,
    )) as Array<{ edges?: Array<{ correlated_lat: number; correlated_lon: number }> | null }>;
    return points.map((p, i) => {
      const e = res[i]?.edges?.[0];
      return e && nearDistanceM(p, { lat: e.correlated_lat, lon: e.correlated_lon });
    });
  }

  /**
   * Where a walk (encoded polyline, precision 6) has steps or an escalator: the wheelchair
   * costing still takes escalators, and sometimes steps. Empty: none. Undefined when the walk
   * can't be matched to the network.
   */
  async stepsOn(polyline: string, signal?: AbortSignal): Promise<StepSpot[] | undefined> {
    try {
      const json = (await this.post(
        "/trace_attributes",
        {
          encoded_polyline: polyline,
          shape_match: "map_snap",
          costing: "pedestrian",
          filters: {
            attributes: ["shape", "edge.use", "edge.begin_shape_index", "edge.end_shape_index"],
            action: "include",
          },
        },
        signal,
      )) as {
        shape?: string;
        edges?: Array<{ use?: string; begin_shape_index?: number; end_shape_index?: number }>;
      };
      if (!json.edges?.length || !json.shape) return undefined;
      const shape = decodePolyline(json.shape, 6); // [lon, lat]
      const spots: StepSpot[] = [];
      for (const e of json.edges) {
        if (e.use !== "steps" && e.use !== "escalator") continue;
        // the middle of the edge: an excluded location snaps to the edge it is on
        const a = shape[e.begin_shape_index ?? 0];
        const b = shape[e.end_shape_index ?? e.begin_shape_index ?? 0] ?? a;
        if (a && b)
          spots.push({
            lat: (a[1] + b[1]) / 2,
            lon: (a[0] + b[0]) / 2,
            ...(e.begin_shape_index === 0 && { start: { lat: a[1], lon: a[0] } }),
            ...(e.end_shape_index === shape.length - 1 && { end: { lat: b[1], lon: b[0] } }),
          });
      }
      return spots;
    } catch (e) {
      if (e instanceof ValhallaError && e.status === 400) return undefined;
      throw e;
    }
  }

  /** A wheelchair route around the given spots. The caller still checks its edges. */
  async routeAvoiding(
    from: LatLon,
    to: LatLon,
    avoid: LatLon[],
    signal?: AbortSignal,
    pins?: WalkPins,
  ): Promise<{ timeS: number; distM: number; shape: string; nearby?: boolean } | undefined> {
    const start = pins?.start && nearDistanceM(from, pins.start) <= STEP_SEARCH_M;
    const end = pins?.end && nearDistanceM(to, pins.end) <= STEP_SEARCH_M;
    const ask = async (nearby: boolean) => {
      const json = (await this.post(
        "/route",
        {
          locations: [
            { ...place(from, false), ...(nearby && start && { radius: STEP_SEARCH_M }) },
            { ...place(to, false), ...(nearby && end && { radius: STEP_SEARCH_M }) },
          ],
          costing: "pedestrian",
          costing_options: this.costingOptions("wheelchair", nearby),
          exclude_locations: avoid.map((p) => ({ lat: p.lat, lon: p.lon })),
          ...(!nearby && { directions_type: "none" }),
        },
        signal,
      )) as {
        trip: {
          summary: { time: number; length: number; has_ferry?: boolean };
          legs: Array<{
            shape: string;
            maneuvers?: Array<{ type: number }>;
          }>;
        };
      };
      const leg = json.trip.legs[0];
      if (!leg) return undefined;
      if (nearby && pins) {
        const { summary } = json.trip;
        const line = decodePolyline(leg.shape, 6);
        if (
          !(summary.length > 0 && summary.time > 0) ||
          summary.has_ferry ||
          line.length < 2 ||
          !reachesPins(line, pins, from, to) ||
          // Steps (40) and escalators (41) can disappear when matching the line
          // to a parallel walkway. Check the actual directions as well.
          !leg.maneuvers?.length ||
          leg.maneuvers.some((m) => m.type === 40 || m.type === 41)
        )
          return undefined;
      }
      return {
        timeS: json.trip.summary.time,
        distM: json.trip.summary.length * 1000,
        shape: leg.shape,
        ...(nearby && { nearby: true }),
      };
    };
    try {
      return await ask(false);
    } catch (e) {
      if (!(e instanceof ValhallaError && e.status === 400)) throw e;
      // Excluding the edge under a pin can leave no route at all (442).
      if ((!start && !end) || signal?.aborted || e.code !== 442) return undefined;
      return ask(true);
    }
  }

  async status(signal = AbortSignal.timeout(5000)): Promise<{ tileset_last_modified?: number }> {
    const res = await this.fetch(`${this.opts.baseUrl}/status`, { signal });
    if (!res.ok) throw new ValhallaError(res.status, "status");
    return (await res.json()) as { tileset_last_modified?: number };
  }
}

/**
 * A radius adds candidates but doesn't limit where the route actually goes. Keep
 * the adjacent path close to both the pin and its old snap. A platform must be
 * reached within 5 m. At the other end of a direct walk the tree and /route
 * can project the same pin differently, so allow a small gap there too.
 */
function reachesPins(line: [number, number][], pins: WalkPins, from: LatLon, to: LatLon): boolean {
  const original = pins.direct && decodePolyline(pins.direct, 6);
  const reaches = (pin: LatLon, old: LatLon | undefined, i: number) => {
    const point = line.at(i);
    if (!point) return false;
    const at = { lon: point[0], lat: point[1] };
    const close = nearDistanceM(pin, at) <= STEP_SEARCH_M;
    if (old) return close && nearDistanceM(old, at) <= STEP_SEARCH_M;
    if (close || !original) return close;
    // The original path may itself have ended farther than 5 m from the pin.
    const previous = original.at(i === 0 ? 1 : -2);
    return !!previous && nearDistanceM({ lon: previous[0], lat: previous[1] }, at) <= STEP_SEARCH_M;
  };
  return reaches(from, pins.start, 0) && reaches(to, pins.end, -1);
}

/**
 * Valhalla takes a piece of the network with 50 nodes for joined to the rest (its default). The
 * footways in an airport's terminal can be such a piece, and no walk leaves them. A walk's tree
 * with fewer nodes than this, the most Valhalla can count, is asked for once more.
 */
const JOINED_NODES = 100;
/** How far from the point the joined ways may be: a terminal's length, not another shore. */
const JOINED_WITHIN_M = 300;

interface Location extends LatLon {
  search_filter?: Record<string, boolean>;
  minimum_reachability?: number;
  search_cutoff?: number;
}

/**
 * A location for Valhalla, optionally kept off tunnels and ferries: the nearest edge can be
 * a road tunnel (e.g. the supply tunnel under the Reichstag) or, for a point on the water, a
 * ferry line, from which every walk is a long detour or none at all. Placed that way only
 * when the nearest edge is one of those (`placements`), so station passages (footway
 * tunnels) stay allowed.
 */
function place(p: LatLon, surface: boolean): Location {
  return surface
    ? { lat: p.lat, lon: p.lon, search_filter: { exclude_tunnel: true, exclude_ferry: true } }
    : { lat: p.lat, lon: p.lon };
}

/** Expansions of long car or bike trips can be tens of MB: never parse more than this. */
const MAX_RESPONSE_BYTES = 48 * 1024 * 1024;

async function readLimited(res: Response, max: number): Promise<Buffer> {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > max) {
    await res.body?.cancel();
    throw new ValhallaError(413, `response of ${len} bytes`);
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  // straight into one buffer, of the size Valhalla announces: a plan reads several trees of
  // up to ~30 MB at once, and joining chunks takes each of them twice
  let bytes = Buffer.allocUnsafeSlow(len || 65536);
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const at = total;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new ValhallaError(413, `response over ${max} bytes`);
    }
    if (total > bytes.length) {
      const larger = Buffer.allocUnsafeSlow(Math.max(total, 2 * bytes.length));
      larger.set(bytes.subarray(0, at));
      bytes = larger;
    }
    bytes.set(value, at);
  }
  return bytes.subarray(0, total);
}

export class ValhallaError extends Error {
  readonly status: number;
  readonly code?: number;
  constructor(status: number, body: string) {
    super(`valhalla ${status}: ${body}`);
    this.name = "ValhallaError";
    this.status = status;
    try {
      this.code = JSON.parse(body).error_code;
    } catch {
      // The gateway can also send plain text.
    }
  }
}
