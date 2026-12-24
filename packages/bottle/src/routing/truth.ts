import type { Edge, Restriction, Roads, Way } from "../world/roads.ts";
import { lengthOf } from "./country.ts";

/**
 * The fastest way by definition: a plain search that is slow and easy to check. The rules are in
 * the README ("Routing questions"). Nothing of a real or an artificial router is in here.
 */

export type Direction = "forward" | "backward";
export type Ms = number;

/** A part of a way in one direction that is closed (0 km/h) or slow for a while. */
export interface Change {
  way: number;
  direction: Direction;
  /** Shares of the way's length, counted in the order of its nodes whatever the direction. */
  from: number;
  to: number;
  since: Ms;
  until: Ms;
  kph: number;
}

export interface RoadMap {
  roads: Roads;
  /** Both directions of every piece of road between two junctions, drivable or not. */
  edges: Edge[];
  /** Where an edge begins and ends on its way, as shares: begins > ends against the way's direction. */
  shares: Map<Edge, [begins: number, ends: number]>;
  out: Map<number, Edge[]>;
  /** km/h by way: its `maxspeed`, a ferry's by its `duration`. */
  kph: Map<Way, number>;
}

export function mapOf(roads: Roads, edges: Edge[]): RoadMap {
  const shares: RoadMap["shares"] = new Map();
  const out: RoadMap["out"] = new Map();
  const kph: RoadMap["kph"] = new Map();
  for (const way of roads.ways) {
    const length = lengthOf(way, roads.nodes);
    const speed = way.minutes ? length / 1000 / (way.minutes / 60) : way.limit;
    if (typeof speed !== "number") throw new Error(`way ${way.id} has no speed`);
    kph.set(way, speed);
    let begins = 0;
    // (in the order of the way's pieces)
    for (const edge of edges.filter((e) => e.way === way && e.forward)) {
      const ends = begins + edge.lengthM / length;
      shares.set(edge, [begins, ends]);
      shares.set(edge.opposite, [ends, begins]);
      begins = ends;
    }
  }
  for (const edge of edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge]);
  return { roads, edges, shares, out, kph };
}

/** Edges one after the other, by the first and by the last of them. */
export interface Sequences {
  byFirst: Map<Edge, Edge[][]>;
  byLast: Map<Edge, Edge[][]>;
}

/** The rules of the road for one question. */
export interface World {
  map: RoadMap;
  /** Edges that must not be driven one directly after the other (`sequencesOf`). */
  sequences: Sequences;
  changes: Change[];
  mayDrive: (edge: Edge) => boolean;
  /** Everybody may drive through private roads and those for residents. */
  openAccess?: boolean;
}

/** `along`: 0 = the edge's start, 1 = its end. */
export interface Place {
  edge: Edge;
  along: number;
}

export interface Leg {
  edge: Edge;
  from: number;
  to: number;
  starts: Ms;
  ends: Ms;
}
export interface Trip {
  legs: Leg[];
  seconds: number;
  /** It stood before a closure until that was over. */
  waited: boolean;
}

/**
 * What a turn restriction forbids, as edges one after the other. `no_*`: from, via and to.
 * `only_*`: from, via and everything else that leaves there. `strict`: who comes from `from` must
 * also take the way of an `only_*`'s via ways (OSM doesn't say, routers differ).
 */
export function sequencesOf(map: RoadMap, restrictions: Restriction[], strict = false): Sequences {
  const byWay = new Map<number, Edge[]>();
  for (const e of map.edges) byWay.set(e.way.id, [...(byWay.get(e.way.id) ?? []), e]);
  const leaving = (edge: Edge) => map.out.get(edge.to) ?? [];
  const all = restrictions.flatMap(({ rule, from, via, to }) => {
    let runs = (byWay.get(from) ?? []).map((e) => [e]);
    if ("node" in via) runs = runs.filter(([e]) => e?.to === via.node);
    const forbidden: Edge[][] = [];
    const only = rule.startsWith("only");
    for (const id of "ways" in via ? via.ways : []) {
      if (byWay.get(id)?.length !== 2) throw new Error(`via way ${id} has a junction in it`);
      const longer: Edge[][] = [];
      for (const run of runs) {
        const next = leaving(run.at(-1) as Edge);
        const onward = next.filter((e) => e.way.id === id).map((e) => [...run, e]);
        longer.push(...onward);
        if (only && strict && onward.length)
          forbidden.push(...next.filter((e) => e.way.id !== id).map((e) => [...run, e]));
      }
      runs = longer;
    }
    for (const run of runs) {
      const next = leaving(run.at(-1) as Edge);
      if (!next.some((e) => e.way.id === to)) continue;
      const not = next.filter((e) => (e.way.id === to) !== only);
      forbidden.push(...not.map((e) => [...run, e]));
    }
    return forbidden;
  });
  const by = (end: 0 | -1) => {
    const groups = new Map<Edge, Edge[][]>();
    for (const s of all) {
      const edge = s.at(end) as Edge;
      groups.set(edge, [...(groups.get(edge) ?? []), s]);
    }
    return groups;
  };
  return { byFirst: by(0), byLast: by(-1) };
}

const DAY = 86_400_000;
const endsWith = (path: Edge[], tail: Edge[]) =>
  tail.length <= path.length && tail.every((e, i) => e === path[path.length - tail.length + i]);

/** Where the car is, and what of its way so far still matters. */
interface State {
  /** The last edges driven: as many as a restriction that has begun needs, at least one. */
  recent: Edge[];
  /** Still on the restricted roads it started on, on public ones, or on those of its destination. */
  zone: "start" | "public" | "end";
  at: Ms;
  waited: boolean;
  leg: Leg;
  before?: State;
  arrived: boolean;
}

/** The fastest way, without the edge `without` and there before `until`; undefined: there is none. */
export function fastest(
  world: World,
  from: Place,
  to: Place,
  leaves: Ms,
  without?: Edge,
  until = Number.POSITIVE_INFINITY,
): Trip | undefined {
  const { map, sequences } = world;
  /** Latest first: the next one to go on from is at the end. */
  const open: State[] = [];
  /** When it can be in a state, by what counts for the way on: `recent` and `zone`. */
  const earliest = { start: new Map(), public: new Map(), end: new Map(), arrived: new Map() };
  const hasBegun = (path: Edge[]) =>
    sequences.byFirst.get(path[0] as Edge)?.some((s) => begins(s, path));
  const goOver = (edge: Edge, along: number, before?: State) => {
    if (edge === without || !world.mayDrive(edge)) return;
    const path = [...(before?.recent ?? []), edge];
    if (sequences.byLast.get(edge)?.some((s) => endsWith(path, s))) return;
    const zone = zoneOf(edge, before?.zone);
    if (!zone) return;
    let recent = path;
    while (recent.length > 1 && !hasBegun(recent)) recent = recent.slice(1);
    const starts = before?.at ?? leaves;
    const goals = [1];
    if (edge === to.edge) goals.push(to.along);
    if (edge === to.edge.opposite) goals.push(1 - to.along);
    goals.forEach((goal, i) => {
      if (goal < along) return;
      const drive = driveOver(world, edge, along, goal, starts);
      if (!drive) return;
      const arrived = i > 0;
      const known: Map<string, Ms> = earliest[arrived ? "arrived" : zone];
      const key = arrived ? "" : keyOf(recent);
      if ((known.get(key) ?? Number.POSITIVE_INFINITY) <= drive.at) return;
      known.set(key, drive.at);
      const leg = { edge, from: along, to: goal, starts, ends: drive.at };
      const waited = drive.waited || !!before?.waited;
      const state = { recent, zone, at: drive.at, waited, leg, arrived };
      let place = open.length;
      while (place > 0 && (open[place - 1] as State).at <= drive.at) place--;
      open.splice(place, 0, { ...state, ...(before && { before }) });
    });
  };
  const zoneOf = ({ way }: Edge, before?: State["zone"]): State["zone"] | undefined => {
    if (world.openAccess || (!way.private && !way.destination))
      return before === "end" ? undefined : "public";
    return !before || before === "start" ? "start" : "end";
  };

  goOver(from.edge, from.along);
  goOver(from.edge.opposite, 1 - from.along);
  for (let state = open.pop(); state; state = open.pop()) {
    if (state.at > until) return undefined;
    // (it got there earlier another way)
    if (!state.arrived && state.at > earliest[state.zone].get(keyOf(state.recent))) continue;
    if (state.arrived) {
      const legs: Leg[] = [];
      for (let s: State | undefined = state; s; s = s.before) legs.unshift(s.leg);
      return { legs, seconds: (state.at - leaves) / 1000, waited: state.waited };
    }
    const { edge } = state.leg;
    const onward = (map.out.get(edge.to) ?? []).filter((e) => e !== edge.opposite);
    // it turns round only where the road ends
    const ends = !onward.some(world.mayDrive);
    for (const e of ends ? [edge.opposite] : onward) goOver(e, 0, state);
  }
  return undefined;
}

const keyOf = (edges: Edge[]) =>
  edges.length > 1 ? edges.map((e) => e.key).join(" ") : (edges[0] as Edge).key;
/** Is `path` the beginning of a forbidden sequence, but not all of it? */
const begins = (sequence: Edge[], path: Edge[]) =>
  path.length < sequence.length && path.every((e, i) => e === sequence[i]);

/** Drives over a part of an edge from the time `at` on; undefined: closed for more than a day. */
function driveOver(world: World, edge: Edge, from: number, to: number, at: Ms) {
  const [begins, ends] = world.map.shares.get(edge) as [number, number];
  const direction: Direction = edge.forward ? "forward" : "backward";
  const changes = world.changes
    .filter((c) => c.way === edge.way.id && c.direction === direction)
    .map((c) => {
      const [a, b] = [(c.from - begins) / (ends - begins), (c.to - begins) / (ends - begins)];
      return { ...c, from: Math.min(a, b), to: Math.max(a, b) };
    })
    .filter((c) => c.from < to && c.to > from);
  const usual = world.map.kph.get(edge.way) as number;
  if (!changes.length)
    return { at: at + ((to - from) * edge.lengthM) / (usual / 3.6 / 1000), waited: false };
  const cuts = [from, to, ...changes.flatMap((c) => [c.from, c.to])]
    .filter((x) => x >= from && x <= to)
    .sort((a, b) => a - b);
  let now = at;
  let waited = false;
  for (let i = 1; i < cuts.length; i++) {
    const [a, b] = [cuts[i - 1] as number, cuts[i] as number];
    const here = changes.filter((c) => c.from < b && c.to > a);
    if (a === b) continue;
    // it can't drive onto a closed part, but off one that closes while it is there
    for (;;) {
      const closed = here.find((c) => c.kph === 0 && c.since <= now && now < c.until);
      if (!closed) break;
      if (closed.until - now >= DAY) return undefined;
      now = closed.until;
      waited = true;
    }
    const slow = here.filter((c) => c.kph > 0);
    for (let rest = (b - a) * edge.lengthM; rest > 0; ) {
      const inForce = slow.filter((c) => c.since <= now && now < c.until);
      const metresPerMs = Math.min(usual, ...inForce.map((c) => c.kph)) / 3.6 / 1000;
      const later = slow.flatMap((c) => [c.since, c.until]).filter((t) => t > now);
      const until = Math.min(now + rest / metresPerMs, ...later);
      rest = until === now + rest / metresPerMs ? 0 : rest - (until - now) * metresPerMs;
      now = until;
    }
  }
  return { at: now, waited };
}

export const sameWay = (a: Trip | undefined, b: Trip | undefined) =>
  a?.legs.map((l) => l.edge.key).join() === b?.legs.map((l) => l.edge.key).join();

/** Is there another way that takes at most `seconds`? Any other lacks one of the trip's edges. */
export const isThereAnother = (
  world: World,
  from: Place,
  to: Place,
  leaves: Ms,
  trip: Trip,
  seconds: number,
) => trip.legs.some(({ edge }) => fastest(world, from, to, leaves, edge, leaves + seconds * 1000));

/** Does a way have this sequence of edges in it? */
export const contains = (path: Edge[], sequence: Edge[]) =>
  path.some((_, i) => endsWith(path.slice(0, i + 1), sequence));
