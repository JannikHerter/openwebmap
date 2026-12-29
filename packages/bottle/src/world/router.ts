import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { Position } from "@openwebmap/shared";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { decodeGraphId, tileKeyOf } from "@openwebmap/valhalla-traffic";
import type { Files } from "../sim/files.ts";
import type { WireRequest, WireResponse } from "../sim/network.ts";
import { exitsOf, NUMBER } from "./osm.ts";
import {
  CLASS_RANK,
  type Edge,
  type Graph,
  lonLat,
  metres,
  type RoadClass,
  type Roads,
  type Spot,
  spotOf,
  type Way,
} from "./roads.ts";

/**
 * A stand-in for Valhalla: the endpoints and the behaviour our services and apps rely on, over a
 * graph of the bottle and the very `traffic.tar` our traffic service writes. What it copies from
 * Valhalla 3.9.3 on purpose:
 * - live speeds count only for a trip with a time (`date_time`) that asks for "current", and less
 *   the later the car gets there; what is closed now is closed whenever it leaves;
 * - alternatives exist only for trips without a time;
 * - closed edges aren't used, nor can a trip start or end on one, unless `ignore_closures`;
 * - it opens `traffic.tar` when it starts and keeps that file, also when another takes its name;
 * - a place from which less than 50 junctions can be reached (an island, a village behind a closure)
 *   gets the nearest road elsewhere too, so a trip may begin or end far from it;
 * - a heading keeps a trip's begin to the roads that lead there; where none does it is ignored;
 * - its error codes (171 no road near, 442 no path, 443 no exact match, 444 no match).
 *
 * How true it is to the real one: src/fidelity/compare.ts asks both the same questions.
 */
export class Router {
  readonly graph: Graph;
  private readonly now: () => number;
  private readonly slots: () => Buffer;
  /** Where each tile's speeds begin in traffic.tar. */
  private readonly tiles = new Map<number, number>();
  private readonly near = new Map<string, Edge[]>();
  private readonly exits: Map<number, string>;
  private readonly rampClasses: Map<Way, RoadClass>;

  constructor(graph: Graph, files: Files, tar: string, now: () => number) {
    this.graph = graph;
    this.now = now;
    this.exits = exitsOf(graph.roads);
    this.rampClasses = rampClasses(graph.roads);
    const path = files.at(tar);
    // the file as it is under this name now: a later one with this name is another file
    const fd = openShared(path);
    const data = readWhole(fd);
    for (let at = 0; at + 512 <= data.length && data[at] !== 0; ) {
      const size = Number.parseInt(data.toString("latin1", at + 124, at + 135), 8);
      this.tiles.set(Number(data.readBigUInt64LE(at + 512)), at + 512 + 32);
      at += 512 + Math.ceil(size / 512) * 512;
    }
    this.slots = () => readWhole(fd);
    for (const edge of graph.edges)
      for (const cell of cellsOf(edge.shape)) {
        const list = this.near.get(cell);
        if (list) list.push(edge);
        else this.near.set(cell, [edge]);
      }
  }

  handle(request: WireRequest): WireResponse {
    const path = new URL(request.url).pathname;
    const body = request.body?.length ? JSON.parse(new TextDecoder().decode(request.body)) : {};
    try {
      switch (path) {
        case "/status":
          return json({ version: "3.9.3-bottle", tileset_last_modified: this.graph.builtAt });
        case "/route":
          return json(this.route(body));
        case "/trace_attributes":
          return json(this.traceAttributes(body));
        case "/trace_route":
          return json(this.traceRoute(body));
        case "/locate":
          return json(this.locate(body));
        default:
          return json({ error_code: 106, error: `${path} isn't in the bottle's router` }, 404);
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const { code, message } = error;
      return json(
        { error_code: code, error: message, status_code: 400, status: "Bad Request" },
        400,
      );
    }
  }

  /** The way a car is led now, as a line; undefined if there is none. */
  way(from: Spot, to: Spot): Spot[] | undefined {
    const locations = [from, to].map((spot) => {
      const [lon, lat] = lonLat(spot);
      return { lon, lat };
    });
    const costing_options = { auto: { speed_types: ["current"] } };
    const body = { locations, costing: "auto", costing_options, date_time: { type: 0 } };
    try {
      const { trip } = this.route(body) as { trip: { legs: Array<{ shape: string }> } };
      return trip.legs.flatMap(({ shape }) => decodePolyline(shape, 6).map(spotOf));
    } catch (error) {
      if (error instanceof Refusal) return undefined;
      throw error;
    }
  }

  // --- live speeds -----------------------------------------------------------------------

  /** km/h now by edge (0 = closed), undefined = no live speed. Reads the file once. */
  liveSpeeds(): (edge: { id: number }) => number | undefined {
    const data = this.slots();
    return ({ id }) => {
      const start = this.tiles.get(tileKeyOf(id));
      if (start === undefined) return undefined;
      const at = start + decodeGraphId(id).id * 8;
      const low = data.readUInt32LE(at);
      const high = data.readUInt32LE(at + 4);
      // breakpoint1 = 0: no data; an overall speed of 127: unknown
      const breakpoint = ((low >>> 28) | (high << 4)) & 0xff;
      const speed = low & 0x7f;
      return breakpoint === 0 || speed === 127 ? undefined : speed * 2;
    };
  }

  // --- routes ------------------------------------------------------------------------------

  /** What an edge costs a trip that gets there `afterS` seconds after it left. */
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private costs(body: any, mode: Mode, excluded: Set<Edge> = new Set()): Costs {
    const options = body.costing_options?.[body.costing ?? "auto"] ?? {};
    // whenever it leaves: what is closed now is closed, without a time nothing is
    const live = mode === "car" && options.speed_types?.includes("current") && !!body.date_time;
    const speeds = live ? this.liveSpeeds() : () => undefined;
    const leavesInS = live ? this.leavesIn(body.date_time) : 0;
    const usual = Number(options.walking_speed ?? (mode === "foot" ? 5.1 : 18));
    return (edge, afterS) => {
      if (!edge[mode] || excluded.has(edge)) return undefined;
      if (mode !== "car" && edge.way.use !== "ferry") {
        const seconds = (edge.lengthM / usual) * 3.6;
        const busy = LEVEL_PENALTY[edge.level] as number;
        return { seconds, weight: seconds * (mode === "bike" ? busy : 1) };
      }
      const now = speeds(edge);
      if (now === 0 && !options.ignore_closures) return undefined;
      // the later the car gets there, the less today's jam says
      const fresh = now ? Math.max(0, 1 - (leavesInS + afterS) / FADE_S) : 0;
      let kph = edge.speedKph + ((now ?? 0) - edge.speedKph) * fresh;
      if (options.top_speed) kph = Math.min(kph, options.top_speed);
      const seconds = (edge.lengthM / kph) * 3.6 + (edge.way.use === "ferry" ? 300 : 0);
      let weight = seconds;
      if (edge.way.use === "ferry" && options.use_ferry === 0) weight *= 20;
      if (edge.way.roadClass === "motorway" && options.use_highways === 0) weight *= 8;
      if (edge.way.private) weight += 600;
      return { seconds, weight };
    };
  }

  /** Seconds until a trip leaves: Valhalla's `date_time`, on the clock of both countries. */
  private leavesIn({ type, value }: { type: number; value?: string }): number {
    if (type === 0 || type === 3 || !value) return 0;
    const here = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Berlin",
      dateStyle: "short",
      timeStyle: "medium",
    }).format(this.now());
    return Math.max(0, (Date.parse(`${value}Z`) - Date.parse(`${here.replace(" ", "T")}Z`)) / 1000);
  }

  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private route(body: any): object {
    const mode = modeOf(body.costing);
    const excluded = new Set<Edge>();
    // all roads at the nearest spot, with a heading only those that lead there
    for (const { lon, lat, heading: to, heading_tolerance = 60 } of body.exclude_locations ?? [])
      for (const { edge, along } of this.nearest(spotOf([lon, lat]), 0.1, (e) => e[mode])) {
        if (leadsThere(edge, along, to, heading_tolerance)) excluded.add(edge);
      }
    const cost = this.costs(body, mode, excluded);
    const stops = (body.locations as Place[]).map(
      ({ lon, lat, radius = 0, heading: to, heading_tolerance = 60 }) => {
        const usable = (edge: Edge) => !!cost(edge, 0);
        const near = this.nearest(spotOf([lon, lat]), Math.max(5, radius), usable);
        // the way the car is driving, unless no road here leads there
        const there = near.filter((c) => leadsThere(c.edge, c.along, to, heading_tolerance));
        const found = there.length ? there : near;
        if (!found.length) throw new Refusal(171, "No suitable edges near location");
        // from roads that lead nowhere (an island, a village cut off) also the nearest that do
        if (found.some((c) => this.leadsOn(c.edge, usable))) return found;
        const main = this.nearest(
          spotOf([lon, lat]),
          Math.max(5, radius),
          (edge) => usable(edge) && this.leadsOn(edge, usable),
        );
        return [
          ...found,
          ...main.map((c) => ({ ...c, extra: Math.min(c.distanceM ** 2, FAR_COST) })),
        ];
      },
    );
    const trip = (penalty: Map<Edge, number>) => {
      let seconds = 0;
      const legs = stops.slice(1).map((to, i) => {
        const begun = seconds;
        const path = this.shortest(
          stops[i] as Candidate[],
          to,
          (edge, afterS) => cost(edge, begun + afterS),
          penalty,
          undefined,
          i === 0 && body.locations[0].heading !== undefined,
        );
        if (!path) throw new Refusal(442, "No path could be found for input");
        seconds += path.reduce((sum, s) => sum + s.seconds, 0);
        return path;
      });
      return { legs };
    };
    const best = trip(new Map());
    const alternates: object[] = [];
    // with a time of departure Valhalla looks for one way only
    if (body.alternates && stops.length === 2 && !body.date_time) {
      const taken = [best];
      const time = timeOf(best);
      const penalty = new Map<Edge, number>();
      for (let i = 0; i < body.alternates + 1 && alternates.length < body.alternates; i++) {
        for (const leg of (taken.at(-1) as Trip).legs)
          for (const { edge } of leg) penalty.set(edge, (penalty.get(edge) ?? 1) * 1.7);
        const other = trip(penalty);
        taken.push(other);
        if (timeOf(other) > time * 1.5) continue;
        if (taken.slice(0, -1).some((t) => shared(other, t) > 0.7)) continue;
        alternates.push({ trip: this.describe(other, body, mode) });
      }
    }
    return {
      trip: this.describe(best, body, mode),
      ...(alternates.length && { alternates }),
      ...(body.id && { id: body.id }),
    };
  }

  /** The cheapest way from one of some places on edges to one of others. */
  private shortest(
    from: Candidate[],
    to: Candidate[],
    cost: Costs,
    penalty: Map<Edge, number> = new Map(),
    limit = Number.POSITIVE_INFINITY,
    /** Also ways that pass a junction twice: round the block, for a car that can't turn round. */
    twice = false,
  ): Step[] | undefined {
    const part = (edge: Edge, share: number, afterS: number): Cost | undefined => {
      const c = cost(edge, afterS);
      return (
        c && {
          seconds: c.seconds * share,
          weight: c.weight * share * (penalty.get(edge) ?? 1),
        }
      );
    };
    let best: { cost: number; steps: () => Step[] } | undefined;
    // both on one edge, in its direction
    for (const a of from)
      for (const b of to) {
        if (a.edge !== b.edge || b.along < a.along) continue;
        const share = part(a.edge, b.along - a.along, 0);
        if (!share) continue;
        const all = share.weight + (a.extra ?? 0) + (b.extra ?? 0);
        if (all < (best?.cost ?? limit))
          best = { cost: all, steps: () => [step(a.edge, a.along, b.along, cost, 0)] };
      }
    /** At the end of `via`, come there from `before` or, on the first road, from `start`. */
    type Label = { cost: number; seconds: number; via: Edge; before?: Label; start?: Candidate };
    const done = new Map<number | Edge, Label>();
    const heap: Label[] = [];
    const reach = (label: Label) => {
      const at = twice ? label.via : label.via.to;
      const known = done.get(at);
      if (label.cost >= limit || (known && known.cost <= label.cost)) return;
      done.set(at, label);
      push(heap, label);
    };
    for (const a of from) {
      const w = part(a.edge, 1 - a.along, 0);
      const cost = (w?.weight ?? 0) + (a.extra ?? 0);
      if (w) reach({ cost, seconds: w.seconds, via: a.edge, start: a });
    }
    const ends = new Map<number, Candidate[]>();
    for (const b of to) ends.set(b.edge.from, [...(ends.get(b.edge.from) ?? []), b]);
    while (heap.length) {
      const label = pop(heap);
      const { cost: so, via } = label;
      const node = via.to;
      if (done.get(twice ? via : node) !== label) continue;
      if (so >= (best?.cost ?? limit)) break;
      for (const b of ends.get(node) ?? []) {
        const share = part(b.edge, b.along, label.seconds);
        if (!share) continue;
        const all = so + share.weight + (b.extra ?? 0);
        if (all >= (best?.cost ?? limit)) continue;
        best = {
          cost: all,
          steps: () => {
            const steps = [step(b.edge, 0, b.along, cost, label.seconds)];
            for (let at = label; ; at = at.before as Label) {
              const { via, start, before } = at;
              if (start) return [step(start.edge, start.along, 1, cost, 0), ...steps];
              steps.unshift(step(via, 0, 1, cost, (before as Label).seconds));
            }
          },
        };
      }
      for (const edge of this.graph.out.get(node) ?? []) {
        const w = part(edge, 1, label.seconds);
        // no turning round on the road, except where it ends
        if (!w) continue;
        if (edge === via.opposite && (this.graph.out.get(node) ?? []).length > 1) continue;
        const seconds = label.seconds + w.seconds;
        reach({ cost: so + w.weight + 1, seconds, via: edge, before: label });
      }
    }
    return best?.steps();
  }

  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private describe(trip: Trip, body: any, mode: string): object {
    const legs = trip.legs.map((steps) => {
      const { shape, indices } = shapeOf(steps);
      const km = steps.reduce((sum, s) => sum + s.lengthM, 0) / 1000;
      const time = steps.reduce((sum, s) => sum + s.seconds, 0);
      const lons = shape.map((p) => p[0]);
      const lats = shape.map((p) => p[1]);
      const summary = {
        time: round3(time),
        length: round3(km),
        has_time_restrictions: false,
        has_toll: false,
        has_highway: steps.some(({ edge: { way } }) => isMotorway(way)),
        has_ferry: steps.some((s) => s.edge.way.use === "ferry"),
        min_lon: Math.min(...lons),
        max_lon: Math.max(...lons),
        min_lat: Math.min(...lats),
        max_lat: Math.max(...lats),
        cost: round3(time),
        admins: [...new Set(steps.map((s) => s.edge.way.country))].map((c) => ({
          country_code: c,
        })),
      };
      return {
        summary,
        shape: encodePolyline(shape, 6),
        ...(body.directions_type !== "none" && {
          maneuvers: maneuvers(steps, indices, shape.length - 1, mode, this.exits),
        }),
        ...(body.elevation_interval && {
          elevation_interval: body.elevation_interval,
          elevation: Array.from(
            { length: Math.ceil((km * 1000) / body.elevation_interval) + 1 },
            (_, i) => Math.round(20 + 5 * Math.sin(i / 9)),
          ),
        }),
      };
    });
    const sum = (key: "time" | "length") =>
      round3(legs.reduce((total, leg) => total + leg.summary[key], 0));
    return {
      locations: body.locations.map((l: object, i: number) => ({
        ...l,
        type: "break",
        original_index: i,
      })),
      legs,
      summary: { ...legs[0]?.summary, time: sum("time"), length: sum("length"), cost: sum("time") },
      status_message: "Found route between points",
      status: 0,
      units: "kilometers",
      language: body.directions_options?.language ?? "en-US",
    };
  }

  // --- places on edges ----------------------------------------------------------------------

  /** Directed edges near a place, nearest first (by id where they are equally near). */
  private candidates(at: Spot, radius: number, usable: (edge: Edge) => boolean): Candidate[] {
    const found: Candidate[] = [];
    const seen = new Set<Edge>();
    const reach = Math.ceil(radius / CELL);
    const [cx, cy] = [Math.floor(at[0] / CELL), Math.floor(at[1] / CELL)];
    for (let ring = 0; ring <= reach; ring++) {
      for (let x = cx - ring; x <= cx + ring; x++)
        for (let y = cy - ring; y <= cy + ring; y++) {
          if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== ring) continue;
          for (const edge of this.near.get(`${x},${y}`) ?? []) {
            if (seen.has(edge)) continue;
            seen.add(edge);
            const place = project(edge.shape, at);
            if (place.distanceM <= radius && usable(edge)) found.push({ edge, ...place });
          }
        }
      // nothing in a farther ring can be nearer than this
      if (found.some((c) => c.distanceM < ring * CELL)) break;
    }
    return found.sort((a, b) => a.distanceM - b.distanceM || a.edge.id - b.edge.id);
  }

  /** The nearest edges and those up to `more` metres farther away, however far they are. */
  private nearest(at: Spot, more: number, usable: (edge: Edge) => boolean): Candidate[] {
    const found = this.candidates(at, SEARCH_CUTOFF, usable);
    const limit = (found[0]?.distanceM ?? 0) + more;
    return found.filter((c) => c.distanceM <= limit);
  }

  /** At least 50 junctions can be reached from an edge, and it from 50 (`minimum_reachability`). */
  private leadsOn(edge: Edge, usable: (edge: Edge) => boolean): boolean {
    return [true, false].every((onward) => {
      const seen = new Set([onward ? edge.to : edge.from]);
      for (const node of seen) {
        if (seen.size >= REACHABLE) break;
        for (const e of this.graph.out.get(node) ?? [])
          if (usable(onward ? e : e.opposite)) seen.add(e.to);
      }
      return seen.size >= REACHABLE;
    });
  }

  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private locate(body: any): object[] {
    return body.locations.map(({ lon, lat, radius = 0 }: Record<string, number>) => {
      // (the radius is no limit: with nothing in it, the nearest road however far it is)
      const all = this.candidates(
        spotOf([lon as number, lat as number]),
        SEARCH_CUTOFF,
        (e) => e.car,
      );
      const limit = Math.max(radius as number, (all[0]?.distanceM ?? 0) + 0.1);
      const found = all.filter((c) => c.distanceM <= limit);
      return {
        input_lon: lon,
        input_lat: lat,
        nodes: [],
        edges: found.map(({ edge, distanceM, along }) => {
          const { way } = edge;
          const forwardShape = edge.forward ? edge.shape : edge.opposite.shape;
          return {
            edge_id: { value: edge.id, ...decodeGraphId(edge.id) },
            // (as many digits as Valhalla writes; the last ones differ between ARM and x86)
            distance: rounded(distanceM, 1),
            percent_along: rounded(along, 5),
            heading: rounded(heading(edge, along), 1),
            edge: {
              forward: edge.forward,
              bridge: way.bridge === true,
              classification: {
                classification: this.rampClasses.get(way) ?? way.roadClass,
                use: way.roadClass === "service_other" ? "service_road" : way.use,
              },
              geo_attributes: { length: Math.round(edge.lengthM) },
              speeds: { default: edge.speedKph },
            },
            edge_info: {
              way_id: way.id,
              names: way.names,
              shape: encodePolyline(forwardShape.map(lonLat), 6),
              speed_limit: way.limit ?? 0,
            },
          };
        }),
      };
    });
  }

  // --- matching a line to the roads --------------------------------------------------------

  /** The roads under a line, in pieces where it breaks. */
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private under(body: any): Step[][] {
    const mode = modeOf(body.costing);
    const cost = this.costs(body, mode);
    const line: Spot[] = (
      body.encoded_polyline
        ? decodePolyline(body.encoded_polyline, 6)
        : body.shape.map((p: { lon: number; lat: number }): Position => [p.lon, p.lat])
    ).map(spotOf);
    if (body.shape_match !== "map_snap") {
      const exact = this.pieces(line, 6, mode, Number.POSITIVE_INFINITY);
      const total = line.slice(1).reduce((sum, p, i) => sum + metres(line[i] as Spot, p), 0);
      const found = (exact[0] ?? []).reduce((sum, s) => sum + s.lengthM, 0);
      // it may run over a road that is closed now, but not begin or end on one
      const ends = [exact[0]?.[0], exact[0]?.at(-1)].every((s) => s && cost(s.edge, 0));
      if (exact.length === 1 && ends && Math.abs(found - total) <= Math.max(5, total * 0.01))
        return exact;
      if (body.shape_match === "edge_walk")
        throw new Refusal(443, "Exact route match algorithm failed to find path");
    }
    const { search_radius = 40, breakage_distance = 2000 } = body.trace_options ?? {};
    // a snapped line breaks where a road is closed
    const open = this.pieces(line, search_radius, mode, breakage_distance).flatMap((steps) => {
      const parts: Step[][] = [[]];
      for (const s of steps)
        if (cost(s.edge, 0)) parts.at(-1)?.push(s);
        else parts.push([]);
      return parts.filter((part) => part.length);
    });
    if (!open.length) throw new Refusal(444, "Map Match algorithm failed to find path");
    return open;
  }

  /** The time a line takes. Further pieces of it are `alternates`. */
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private traceRoute(body: any): object {
    const pieces = this.under(body);
    // (with `lanes` in its steps where OSM has them: the country has none)
    if (body.format === "osrm") return { matchings: pieces.map(() => ({ legs: [{ steps: [] }] })) };
    const mode = modeOf(body.costing);
    const costing = body.costing ?? "auto";
    const open = { ...body.costing_options?.[costing], ignore_closures: true };
    const cost = this.costs({ ...body, costing_options: { [costing]: open } }, mode);
    const trips = pieces.map((steps) => {
      let seconds = 0;
      const leg = steps.map(({ edge, from, to }) => {
        const timed = step(edge, from, to, cost, seconds);
        seconds += timed.seconds;
        return timed;
      });
      const ends = [placeOn(leg[0]?.edge.shape as Spot[], leg[0]?.from as number)];
      ends.push(placeOn(leg.at(-1)?.edge.shape as Spot[], leg.at(-1)?.to as number));
      const locations = ends.map(lonLat).map(([lon, lat]) => ({ lon, lat }));
      return { trip: this.describe({ legs: [leg] }, { ...body, locations }, mode) };
    });
    return { ...trips[0], ...(trips.length > 1 && { alternates: trips.slice(1) }) };
  }

  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request
  private traceAttributes(body: any): object {
    const steps = this.under(body).flat();
    const wanted: string[] | undefined = body.filters?.attributes;
    const wants = (name: string) => !wanted || wanted.includes(name);
    const speeds = wants("edge.speeds_non_faded") ? this.liveSpeeds() : undefined;
    const { shape, indices } = shapeOf(steps);
    return {
      units: "kilometers",
      ...(wants("shape") && { shape: encodePolyline(shape, 6) }),
      edges: steps.map((s, i) => {
        const { edge } = s;
        const { way } = edge;
        const now = speeds?.(edge);
        const all: Record<string, unknown> = {
          id: edge.id,
          way_id: way.id,
          length: round3(s.lengthM / 1000),
          speed: edge.speedKph,
          speed_limit: way.limit,
          road_class: this.rampClasses.get(way) ?? way.roadClass,
          use: way.roadClass === "service_other" ? "service_road" : way.use,
          begin_shape_index: indices[i],
          end_shape_index: indices[i + 1],
          names: way.names.length ? way.names : undefined,
          source_percent_along: i === 0 ? round3(s.from) : undefined,
          target_percent_along: i === steps.length - 1 ? round3(s.to) : undefined,
          traversability: way.oneWay ? "forward" : "both",
          lane_count: way.lanes ?? 1,
          internal_intersection: false,
          roundabout: way.roundabout ?? false,
          traffic_signal: false,
          sidewalk: "both",
          speeds_non_faded: speeds && {
            no_flow: edge.speedKph,
            // (a closed road has none)
            ...(now && { current_flow: now }),
          },
        };
        return Object.fromEntries(
          Object.entries(all).filter(([k, v]) => v !== undefined && wants(`edge.${k}`)),
        );
      }),
    };
  }

  /** The likeliest way along the points: near them, and not much longer than from one to the next. */
  match(points: Spot[], radius: number, mode: Mode, breakage: number): Step[] {
    return this.pieces(points, radius, mode, breakage).flat();
  }

  private pieces(points: Spot[], radius: number, mode: Mode, breakage: number): Step[][] {
    const kept = points.filter((p, i) => {
      if (i === 0 || i === points.length - 1) return true;
      return metres(p, points[i - 1] as Spot) >= 1;
    });
    const cost = (edge: Edge): Cost | undefined =>
      edge[mode] ? { seconds: edge.lengthM, weight: edge.lengthM } : undefined;
    type State = { place: Candidate; score: number; steps?: Step[]; before?: State };
    let states: State[] = [];
    let last: Spot | undefined;
    const pieces: Step[][] = [];
    const finish = () => {
      const best = states.reduce<State | undefined>(
        (a, b) => (a && a.score <= b.score ? a : b),
        undefined,
      );
      const steps: Step[] = [];
      for (let s = best; s; s = s.before) if (s.steps) steps.unshift(...s.steps);
      if (steps.length) pieces.push(joined(steps));
    };
    for (const point of kept) {
      const places = this.candidates(point, radius, (e) => e[mode])
        .slice(0, 10)
        .sort((a, b) => a.edge.id - b.edge.id);
      if (!places.length) continue;
      const near = (c: Candidate) => c.distanceM ** 2 / (2 * SIGMA ** 2);
      const gap = last ? metres(last, point) : 0;
      let next: State[] = [];
      if (last && gap <= breakage) {
        for (const place of places) {
          let best: State | undefined;
          for (const before of states) {
            const steps = this.shortest([before.place], [place], cost, undefined, gap * 3 + 200);
            if (!steps) continue;
            const length = steps.reduce((sum, s) => sum + s.lengthM, 0);
            const score = before.score + near(place) + Math.abs(length - gap) / BETA;
            if (!best || score < best.score) best = { place, score, steps, before };
          }
          if (best) next.push(best);
        }
      }
      if (!next.length) {
        if (last) finish();
        next = places.map((place) => ({ place, score: near(place) }));
      }
      states = next;
      last = point;
    }
    finish();
    return pieces;
  }
}

type Mode = "car" | "bike" | "foot";
interface Cost {
  seconds: number;
  weight: number;
}
type Costs = (edge: Edge, afterS: number) => Cost | undefined;
interface Place {
  lon: number;
  lat: number;
  radius?: number;
  /** Where the car is driving to, and how far a road's direction may be off (degrees). */
  heading?: number;
  heading_tolerance?: number;
}
interface Candidate {
  edge: Edge;
  distanceM: number;
  /** 0 = its start, 1 = its end. */
  along: number;
  /** What it costs to begin or end here instead of nearer. */
  extra?: number;
}
interface Step {
  edge: Edge;
  from: number;
  to: number;
  lengthM: number;
  seconds: number;
}
interface Trip {
  legs: Step[][];
}

class Refusal extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const isMotorway = (way: Way) => way.roadClass === "motorway" && way.use === "road";

/** Valhalla counts a ramp to the lesser of the roads it joins. */
function rampClasses(roads: Roads): Map<Way, RoadClass> {
  const at = new Map<number, RoadClass[]>();
  for (const way of roads.ways)
    if (way.use !== "ramp")
      for (const n of way.nodes) at.set(n, [...(at.get(n) ?? []), way.roadClass]);
  const least = ({ nodes }: Way) =>
    [nodes[0], nodes.at(-1)]
      .flatMap((n) => at.get(n as number) ?? [])
      .reduce<RoadClass>(
        (a, b) => (CLASS_RANK.indexOf(b) > CLASS_RANK.indexOf(a) ? b : a),
        "motorway",
      );
  return new Map(roads.ways.filter((w) => w.use === "ramp").map((w) => [w, least(w)]));
}

const modeOf = (costing = "auto"): Mode =>
  costing === "pedestrian" ? "foot" : costing === "bicycle" ? "bike" : "car";

/** A live speed counts less the later the car gets there, and not at all after an hour. */
const FADE_S = 3600;
const CELL = 250;
/** Valhalla's `search_cutoff` (m) and `minimum_reachability` (nodes). */
const SEARCH_CUTOFF = 35_000;
const REACHABLE = 50;
/** The most Valhalla adds for a far edge (it adds the distance squared). */
const FAR_COST = 43_200;
const SIGMA = 4.07;
const BETA = 3;
/** Bikes rather take small roads. */
const LEVEL_PENALTY = [1.5, 1.25, 1];

const opened = new Set<number>();
function openShared(path: string): number {
  const fd = openSync(path, "r");
  opened.add(fd);
  return fd;
}
/** Ends what the routers of a world had open. */
export function closeRouters(): void {
  for (const fd of opened) closeSync(fd);
  opened.clear();
}
function readWhole(fd: number): Buffer {
  const data = Buffer.alloc(fstatSync(fd).size);
  readSync(fd, data, 0, data.length, 0);
  return data;
}

function step(edge: Edge, from: number, to: number, cost: Costs, afterS: number): Step {
  const share = to - from;
  const { seconds } = cost(edge, afterS) as Cost;
  return { edge, from, to, lengthM: edge.lengthM * share, seconds: seconds * share };
}

/** Steps on the same edge one after the other are one. */
function joined(steps: Step[]): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    const last = out.at(-1);
    if (last && last.edge === s.edge && Math.abs(last.to - s.from) < 1e-9) {
      last.to = s.to;
      last.lengthM += s.lengthM;
      last.seconds += s.seconds;
    } else out.push({ ...s });
  }
  // an edge only touched at its very end or start
  const real = out.filter((s, i) => s.lengthM > (i === 0 || i === out.length - 1 ? 1 : 0.01));
  return real.length ? real : out.slice(0, 1);
}

const timeOf = (trip: Trip) => trip.legs.flat().reduce((sum, s) => sum + s.seconds, 0);

/** Share of a trip's length on the edges of another. */
function shared(trip: Trip, other: Trip): number {
  const edges = new Set(other.legs.flat().map((s) => s.edge));
  const steps = trip.legs.flat();
  const all = steps.reduce((sum, s) => sum + s.lengthM, 0);
  return steps.reduce((sum, s) => sum + (edges.has(s.edge) ? s.lengthM : 0), 0) / all;
}

function cellsOf(shape: Spot[]): Set<string> {
  const cells = new Set<string>();
  for (let i = 1; i < shape.length; i++) {
    const [a, b] = [shape[i - 1] as Spot, shape[i] as Spot];
    const n = Math.ceil(metres(a, b) / (CELL / 4)) || 1;
    for (let k = 0; k <= n; k++)
      cells.add(
        `${Math.floor((a[0] + ((b[0] - a[0]) * k) / n) / CELL)},${Math.floor((a[1] + ((b[1] - a[1]) * k) / n) / CELL)}`,
      );
  }
  return cells;
}

/** The nearest place on a line. */
export function project(shape: Spot[], p: Spot): { distanceM: number; along: number } {
  let best = Number.POSITIVE_INFINITY;
  let bestAlong = 0;
  let length = 0;
  for (let i = 1; i < shape.length; i++) {
    const [a, b] = [shape[i - 1] as Spot, shape[i] as Spot];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    const d = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
    if (d < best) {
      best = d;
      bestAlong = length + Math.sqrt(l2) * t;
    }
    length += Math.sqrt(l2);
  }
  return { distanceM: best, along: length ? bestAlong / length : 0 };
}

/** A place on an edge, 0 = its start, 1 = its end. */
export function placeOn(shape: Spot[], along: number): Spot {
  let rest = along * shape.slice(1).reduce((sum, p, i) => sum + metres(shape[i] as Spot, p), 0);
  for (let i = 1; i < shape.length; i++) {
    const [a, b] = [shape[i - 1] as Spot, shape[i] as Spot];
    const l = metres(a, b);
    if (rest <= l || i === shape.length - 1) {
      const t = l ? Math.min(1, rest / l) : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    rest -= l;
  }
  return shape[0] as Spot;
}

/** Whether a road leads towards a heading there; without one every road does. */
function leadsThere(edge: Edge, along: number, to: number | undefined, tolerance: number): boolean {
  return to === undefined || Math.abs(((heading(edge, along) - to + 540) % 360) - 180) <= tolerance;
}

function heading(edge: Edge, along: number): number {
  const a = placeOn(edge.shape, Math.max(0, along - 0.01));
  const b = placeOn(edge.shape, Math.min(1, along + 0.01));
  return ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360;
}

/** The line of some steps, and where in it each of them begins (and the last one ends). */
function shapeOf(steps: Step[]): { shape: Position[]; indices: number[] } {
  const shape: Position[] = [];
  const indices: number[] = [];
  for (const { edge, from, to } of steps) {
    const total = edge.lengthM;
    const line: Spot[] = [placeOn(edge.shape, from)];
    let at = 0;
    for (let i = 1; i < edge.shape.length; i++) {
      at += metres(edge.shape[i - 1] as Spot, edge.shape[i] as Spot);
      if (at / total > from + 1e-9 && at / total < to - 1e-9) line.push(edge.shape[i] as Spot);
    }
    line.push(placeOn(edge.shape, to));
    const points = line.map(lonLat);
    const last = shape.at(-1);
    const first = points[0] as Position;
    // (elsewhere: a gap between two matched pieces)
    if (last && last[0] === first[0] && last[1] === first[1]) points.shift();
    indices.push(last && points.length < line.length ? shape.length - 1 : shape.length);
    shape.push(...points);
  }
  indices.push(shape.length - 1);
  return { shape, indices };
}

const TURNS: Array<[limit: number, type: number, words: string]> = [
  [-135, 14, "Make a sharp left"],
  [-45, 15, "Turn left"],
  [-20, 16, "Bear left"],
  [20, 8, "Continue"],
  [45, 9, "Bear right"],
  [135, 10, "Turn right"],
  [181, 11, "Make a sharp right"],
];

function maneuvers(
  steps: Step[],
  indices: number[],
  end: number,
  mode: string,
  exits: Map<number, string>,
): object[] {
  const out: Array<Record<string, unknown> & { length: number; time: number }> = [];
  const travel = {
    travel_mode: mode === "car" ? "drive" : mode === "bike" ? "bicycle" : "pedestrian",
    travel_type: mode === "car" ? "car" : mode === "bike" ? "hybrid" : "foot",
  };
  steps.forEach((s, i) => {
    const { way } = s.edge;
    const before = steps[i - 1];
    const motorway = isMotorway(way);
    // onto the motorway and along it is one maneuver, also where its number changes
    const same =
      before &&
      ((motorway && before.edge.way.roadClass === "motorway") ||
        (before.edge.way.use === way.use &&
          (before.edge.way.names[0] ?? "") === (way.names[0] ?? "")));
    let turn = 0;
    if (before) {
      const a = heading(before.edge, 1);
      const b = heading(s.edge, 0);
      turn = ((b - a + 540) % 360) - 180;
    }
    const last = out.at(-1);
    if (last && same && Math.abs(turn) < 45) {
      last.length += s.lengthM / 1000;
      last.time += s.seconds;
      last.end_shape_index = indices[i + 1];
      if (motorway) last.highway = true;
      return;
    }
    const [, turned, words] = TURNS.find(([limit]) => turn <= limit) as (typeof TURNS)[number];
    const exit = way.use === "ramp" ? exits.get(s.edge.from) : undefined;
    const onto = steps.slice(i).find((next) => next.edge.way.use !== "ramp")?.edge.way;
    const ref = onto?.roadClass === "motorway" && onto.names.find((n) => NUMBER.test(n));
    const type =
      way.use === "ferry"
        ? 28
        : way.use === "ramp"
          ? (exit ? 20 : 18) + (turn < 0 ? 1 : 0)
          : turned;
    const on = way.names[0] ? ` onto ${way.names[0]}` : "";
    out.push({
      type: before ? type : 1,
      instruction: before ? `${words}${on}.` : `Drive${way.names[0] ? ` on ${way.names[0]}` : ""}.`,
      verbal_transition_alert_instruction: `${words}${on}.`,
      verbal_pre_transition_instruction: `${words}${on}.`,
      verbal_post_transition_instruction: "Continue.",
      ...(way.names.length && { street_names: way.names }),
      ...(motorway && { highway: true }),
      ...(exit && { sign: { exit_number_elements: [{ text: exit }] } }),
      ...(!exit &&
        way.use === "ramp" &&
        ref && { sign: { exit_branch_elements: [{ text: ref }] } }),
      length: s.lengthM / 1000,
      time: s.seconds,
      cost: s.seconds,
      begin_shape_index: indices[i],
      end_shape_index: indices[i + 1],
      ...travel,
    });
  });
  for (const m of out) {
    m.length = round3(m.length);
    m.time = round3(m.time);
  }
  out.push({
    type: 4,
    instruction: "You have arrived at your destination.",
    verbal_transition_alert_instruction: "You will arrive at your destination.",
    verbal_pre_transition_instruction: "You have arrived at your destination.",
    length: 0,
    time: 0,
    cost: 0,
    begin_shape_index: end,
    end_shape_index: end,
    ...travel,
  });
  return out;
}

const rounded = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
const round3 = (n: number) => rounded(n, 3);

export const json = (value: unknown, status = 200): WireResponse => ({
  status,
  headers: { "content-type": "application/json;charset=utf-8" },
  body: new TextEncoder().encode(JSON.stringify(value)),
});

function push<T extends { cost: number }>(heap: T[], item: T) {
  let i = heap.push(item) - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    const p = heap[parent] as typeof item;
    if (p.cost <= item.cost) break;
    heap[i] = p;
    i = parent;
  }
  heap[i] = item;
}
function pop<T extends { cost: number }>(heap: T[]): T {
  const top = heap[0] as T;
  const last = heap.pop() as typeof top;
  if (heap.length) {
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (
        child + 1 < heap.length &&
        (heap[child + 1] as typeof top).cost < (heap[child] as typeof top).cost
      )
        child++;
      if ((heap[child] as typeof top).cost >= last.cost) break;
      heap[i] = heap[child] as typeof top;
      i = child;
    }
    heap[i] = last;
  }
  return top;
}
