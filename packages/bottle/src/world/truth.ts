import type { Closure, Jam, Plan } from "./plan.ts";
import { type Edge, type Graph, metres, type Spot } from "./roads.ts";
import { placeOn } from "./router.ts";

const MIN = 60_000;

/** What is really so in the country at any time: the rules compare the services with this. */
export class Truth {
  readonly plan: Plan;
  readonly closures: Closure[];
  readonly jams: Jam[];
  /** Lasting names of edges work in every build of the graph; this one's lengths and speeds do too. */
  private readonly graph: Graph;

  constructor(plan: Plan, graph: Graph) {
    this.plan = plan;
    this.graph = graph;
    this.closures = plan.items.filter((i) => i.kind === "closure");
    this.jams = plan.items.filter((i) => i.kind === "jam");
  }

  edge(key: string): Edge {
    return this.graph.byKey.get(key) as Edge;
  }

  /** Every directed edge a closure closes: both directions of a two-way road. */
  closes(closure: Closure): string[] {
    return closure.edges.flatMap((key) => {
      const edge = this.edge(key);
      return edge.opposite.car ? [key, edge.opposite.key] : [key];
    });
  }

  /** Whether the closure is in force: within its times, and not lifted before its end. */
  inForce(closure: Closure, t: number): boolean {
    if (closure.means !== "closed" || t >= closure.shown[1]) return false;
    return closure.windows.some(([from, to]) => from <= t && (to === null || t < to));
  }

  /** Whether what is known now says that it will be in force all through a time ahead. */
  announced(closure: Closure, now: number, [from, to]: [number, number]): boolean {
    if (closure.means !== "closed" || closure.form === "none") return false;
    if (closure.shown[0] > now || now >= closure.shown[1]) return false;
    return closure.windows.some(([a, b]) => a <= from && (b === null || to <= b));
  }

  /** Closures in force that the feed has. */
  told(closure: Closure, t: number): boolean {
    return t >= closure.shown[0] && this.inForce(closure, t);
  }

  /** Edges nobody can drive now. */
  closed(t: number): Set<string> {
    return new Set(this.closures.filter((c) => this.told(c, t)).flatMap((c) => this.closes(c)));
  }

  /** km/h cars drive on an edge. */
  speed(key: string, t: number): number {
    const free = this.edge(key).speedKph;
    let speed = free;
    for (const jam of this.jams) {
      if (!jam.edges.includes(key)) continue;
      const depth = Math.max(
        0,
        Math.min(1, (t - jam.from) / (10 * MIN), 1 - (t - jam.to) / (10 * MIN)),
      );
      speed = Math.min(speed, free + (jam.speedKph - free) * depth);
    }
    return Math.max(3, speed);
  }

  /** The line a feed draws for a closure. */
  line(closure: Closure): Spot[] {
    const edges = closure.edges.map((key) => this.edge(key));
    const line = along(edges, closure.cut);
    // the ends only; our service places no line with more than 6 km between two points
    let kept = line[0] as Spot;
    const drawn = closure.coarse
      ? line.filter((p, i) => {
          const next = line[i + 1];
          if (i && next && metres(kept, next) < 5000) return false;
          kept = p;
          return true;
        })
      : line;
    return closure.against ? drawn.toReversed() : drawn;
  }
}

/** The line over edges in a row, from a place on the first to one on the last. */
export function along(edges: Edge[], [from, to]: [number, number]): Spot[] {
  const line: Spot[] = [];
  edges.forEach((edge, i) => {
    const a = i === 0 ? from : 0;
    const b = i === edges.length - 1 ? to : 1;
    const points = [placeOn(edge.shape, a)];
    let at = 0;
    for (let k = 1; k < edge.shape.length - 1; k++) {
      at += metres(edge.shape[k - 1] as Spot, edge.shape[k] as Spot);
      if (at > a * edge.lengthM && at < b * edge.lengthM) points.push(edge.shape[k] as Spot);
    }
    points.push(placeOn(edge.shape, b));
    for (const p of points) if (!line.length || metres(line.at(-1) as Spot, p) > 0.5) line.push(p);
  });
  return line;
}
