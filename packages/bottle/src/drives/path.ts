import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { type Edge, type Graph, lonLat, metres, type Spot, spotOf } from "../world/roads.ts";
import { placeOn, project } from "../world/router.ts";
import type { AppRoute } from "./app.ts";

/** A straight piece of what is really driven. */
export interface Piece {
  a: Position;
  b: Position;
  lengthM: number;
  kph: number;
  tunnel: boolean;
  /** Turning, joining and stopping happen here, not on motorways. */
  motorway: boolean;
  /** Where on the shown route it begins and ends (m); `to` < `from`: driven against it. */
  on?: { from: number; to: number };
}

/** Standing somewhere, or a slow stretch. */
export interface Halt {
  atM: number;
  seconds: number;
}
export interface Slow {
  fromM: number;
  toM: number;
  kph: number;
}

/** A draw that didn't give a drive of the wanted kind: the next one may. */
export class NoDrive extends Error {}
const no = (why: string): never => {
  throw new NoDrive(why);
};

const pairOf = (a: Position, b: Position) => `${a}|${b}`;

/** The roads under lines that the router drew. */
export class Roadbook {
  private readonly graph: Graph;
  private readonly pairs = new Map<string, Edge>();
  private readonly nodes = new Map<string, number>();

  constructor(graph: Graph) {
    this.graph = graph;
    for (const edge of graph.edges) {
      const line = edge.shape.map(lonLat);
      line.slice(1).forEach((b, i) => {
        this.pairs.set(pairOf(line[i] as Position, b), edge);
      });
      this.nodes.set(String(line[0]), edge.from);
    }
  }

  /** The directed edge a straight piece lies on. */
  under(a: Position, b: Position): Edge | undefined {
    const known = this.pairs.get(pairOf(a, b));
    if (known) return known;
    // begins or ends between two points of the road
    const [p, q] = [spotOf(a), spotOf(b)];
    return this.graph.edges.find((e) =>
      e.shape.some((v, i) => i > 0 && within(e.shape[i - 1] as Spot, v, p, q) === 1),
    );
  }

  /** Where roads go on from a point of a line; none: it isn't a node. */
  from(at: Position): Edge[] {
    const node = this.nodes.get(String(at));
    return node === undefined ? [] : (this.graph.out.get(node) ?? []);
  }

  /** Straight on from a place on an edge, at every junction the way that turns least. */
  straightOn(edge: Edge, along: number, forM: number, usable: (e: Edge) => boolean): Position[] {
    const line: Spot[] = [placeOn(edge.shape, along)];
    let left = forM;
    let [on, from] = [edge, along];
    for (let edges = 0; edges < 50; edges++) {
      const rest = on.lengthM * (1 - from);
      const to = left < rest ? from + left / on.lengthM : 1;
      let at = 0;
      on.shape.slice(1).forEach((p, i) => {
        at += metres(on.shape[i] as Spot, p) / on.lengthM;
        if (at > from + 1e-9 && at < to - 1e-9) line.push(p);
      });
      line.push(placeOn(on.shape, to));
      if (left <= rest) return line.map(lonLat);
      left -= rest;
      const here = on;
      const [next] = this.onward(here, usable);
      if (!next || next.turn > 60) break;
      [on, from] = [next.edge, 0];
    }
    return no("the road ends");
  }

  /** The ways on after an edge, the straightest first. */
  onward(edge: Edge, usable: (e: Edge) => boolean): Array<{ edge: Edge; turn: number }> {
    const back = [edge.shape.at(-2), edge.shape.at(-1)] as [Spot, Spot];
    return (this.graph.out.get(edge.to) ?? [])
      .filter((e) => e !== edge.opposite && usable(e))
      .map((e) => ({ edge: e, turn: turnOf(...back, e.shape[1] as Spot) }))
      .sort((a, b) => a.turn - b.turn);
  }
}

/** Degrees between the ways a→b and b→c: 0 straight on, 180 back. */
export function turnOf(a: Spot, b: Spot, c: Spot): number {
  const deg = (p: Spot, q: Spot) => (Math.atan2(q[0] - p[0], q[1] - p[1]) * 180) / Math.PI;
  const d = Math.abs(deg(b, c) - deg(a, b)) % 360;
  return Math.min(d, 360 - d);
}

/** Whether p→q lies on the straight u→v: 1 the same way, -1 the other, 0 it doesn't. */
function within(u: Spot, v: Spot, p: Spot, q: Spot): 1 | 0 | -1 {
  if (project([u, v], p).distanceM > 0.3 || project([u, v], q).distanceM > 0.3) return 0;
  return (v[0] - u[0]) * (q[0] - p[0]) + (v[1] - u[1]) * (q[1] - p[1]) >= 0 ? 1 : -1;
}

/** Metres along a line at each of its points, as the apps count them. */
export function cumulative(shape: Position[]): number[] {
  let sum = 0;
  return shape.map((p, i) => {
    if (i) sum += distanceM(shape[i - 1] as Position, p);
    return sum;
  });
}

export const between = (a: Position, b: Position, share: number): Position => [
  a[0] + (b[0] - a[0]) * share,
  a[1] + (b[1] - a[1]) * share,
];

/** A route with the metres along it. */
export class Line {
  readonly route: AppRoute;
  readonly shape: Position[];
  readonly cum: number[];
  readonly lengthM: number;
  /** Where its stops on the way are. */
  readonly stops: number[];
  private readonly pairs = new Map<string, number[]>();

  constructor(route: AppRoute) {
    this.route = route;
    this.shape = route.shape;
    this.cum = cumulative(route.shape);
    this.lengthM = this.cum.at(-1) as number;
    this.stops = route.maneuvers
      .filter((m) => m.stop !== undefined)
      .map((m) => this.cum[m.beginShapeIndex] as number);
    this.shape.slice(1).forEach((b, i) => {
      const pair = pairOf(this.shape[i] as Position, b);
      this.pairs.set(pair, [...(this.pairs.get(pair) ?? []), i]);
    });
  }

  /** Its straight pieces between two places, each with where it begins and ends. */
  slice(fromM: number, toM: number): Array<{ a: Position; b: Position; from: number; to: number }> {
    return this.shape.slice(1).flatMap((b, i) => {
      const a = this.shape[i] as Position;
      const [begin, end] = [this.cum[i] as number, this.cum[i + 1] as number];
      const [from, to] = [Math.max(begin, fromM), Math.min(end, toM)];
      if (to - from < 1e-6) return [];
      const at = (m: number) => between(a, b, (m - begin) / (end - begin));
      return [{ a: from === begin ? a : at(from), b: to === end ? b : at(to), from, to }];
    });
  }

  /**
   * Where on the route a piece of another line lies, `lastM`: where the car was last. Along it
   * or against it, and only where there is no doubt which pass of a road it is.
   */
  find(a: Position, b: Position, lastM: number | undefined): Piece["on"] {
    const there = (this.pairs.get(pairOf(a, b)) ?? []).map((i) => [i, i + 1]);
    const back = (this.pairs.get(pairOf(b, a)) ?? []).map((i) => [i + 1, i]);
    const all = [...there, ...back].map(([i, j]) => ({
      from: this.cum[i as number] as number,
      to: this.cum[j as number] as number,
    }));
    if (!all.length) {
      const [p, q] = [spotOf(a), spotOf(b)];
      const spots = this.shape.map(spotOf);
      if (spots.some((v, i) => i > 0 && within(spots[i - 1] as Spot, v, p, q)))
        no("part of a piece of the route");
      return undefined;
    }
    if (lastM === undefined) return all.length === 1 ? all[0] : no("twice on the route");
    return all.find((on) => Math.abs(on.from - lastM) < 0.01) ?? no("jumps along the route");
  }
}

/** What is really driven, put together from routes, parts of routes and own ways. */
export class Path {
  readonly shown: Line;
  readonly pieces: Piece[] = [];
  readonly halts: Halt[] = [];
  readonly slow: Slow[] = [];
  /** Where on the path the stops on the way are visited, in their order. */
  readonly visits: number[] = [];
  lengthM = 0;
  private readonly roads: Roadbook;

  constructor(shown: Line, roads: Roadbook) {
    this.shown = shown;
    this.roads = roads;
  }

  /** Along the shown route, or back along it (`toM` < `fromM`). */
  along(fromM = 0, toM = this.shown.lengthM): this {
    const back = toM < fromM;
    const cut = this.shown.slice(Math.min(fromM, toM), Math.max(fromM, toM));
    for (const { a, b, from, to } of back ? cut.reverse() : cut)
      if (back) this.add(b, a, { from: to, to: from });
      else this.add(a, b, { from, to });
    return this;
  }

  /** Along a line, wherever it leads: on the shown route where that has the same road. */
  drive(line: Position[], kph?: number): this {
    line.slice(1).forEach((b, i) => {
      const a = line[i] as Position;
      if (distanceM(a, b) < 0.05) return;
      // on it: as the piece before ended, off it: wherever it comes back
      const last = this.pieces.at(-1)?.on?.to;
      this.add(a, b, kph ? undefined : this.shown.find(a, b, last), kph);
    });
    return this;
  }

  private add(a: Position, b: Position, on: Piece["on"], kph?: number) {
    const lengthM = distanceM(a, b);
    const edge = kph ? undefined : this.roads.under(a, b);
    this.pieces.push({
      a,
      b,
      lengthM,
      kph: kph ?? edge?.speedKph ?? this.pieces.at(-1)?.kph ?? 30,
      tunnel: edge?.way.tunnel ?? false,
      motorway: edge?.way.roadClass === "motorway",
      ...(on && { on }),
    });
    this.lengthM += lengthM;
  }

  /** Standing here. */
  halt(seconds: number): this {
    this.halts.push({ atM: this.lengthM, seconds });
    return this;
  }

  visit(seconds: number): this {
    this.visits.push(this.lengthM);
    return this.halt(seconds);
  }
}
