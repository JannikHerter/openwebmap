import type { Position } from "@openwebmap/shared";
import { encodeGraphId } from "@openwebmap/valhalla-traffic";
import {
  buildTar,
  graphTile,
  type TestEdge,
  trafficTile,
} from "@openwebmap/valhalla-traffic/testing";
import type { Random } from "../sim/random.ts";

/** Metres east and north of the country's middle, on the border between its two halves. */
export type Spot = [x: number, y: number];

const ORIGIN: Position = [6.98, 52.24];
const KY = 111_195;
const KX = KY * Math.cos((ORIGIN[1] * Math.PI) / 180);

/** To 6 decimals, as OSM and Valhalla's shapes have them. */
export const lonLat = ([x, y]: Spot): Position => [
  Math.round((ORIGIN[0] + x / KX) * 1e6) / 1e6,
  Math.round((ORIGIN[1] + y / KY) * 1e6) / 1e6,
];
export const spotOf = ([lon, lat]: Position): Spot => [
  (lon - ORIGIN[0]) * KX,
  (lat - ORIGIN[1]) * KY,
];
export const metres = (a: Spot, b: Spot) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export type RoadClass =
  | "motorway"
  | "trunk"
  | "primary"
  | "secondary"
  | "tertiary"
  | "unclassified"
  | "residential"
  | "service_other";

export interface Way {
  id: number;
  /** Numbers of its nodes, in the order of drawing. */
  nodes: number[];
  roadClass: RoadClass;
  use: "road" | "ramp" | "ferry" | "footway";
  /** Only in the order of its nodes. */
  oneWay: boolean;
  names: string[];
  /** km/h; undefined: not tagged. */
  limit?: number | "unlimited";
  country: "DE" | "NL";
  bridge?: boolean;
  tunnel?: boolean;
  roundabout?: boolean;
  /** Only for who lives there. */
  private?: boolean;
  /** No through traffic (`access=destination`). */
  destination?: boolean;
  toll?: boolean;
  /** How long a ferry takes from end to end. */
  minutes?: number;
  lanes?: number;
}

/** Who comes over way `from` and `via` must (`only_`) or must not (`no_`) go on over way `to`. */
export interface Restriction {
  id: number;
  rule: `${"no" | "only"}_${"left_turn" | "right_turn" | "straight_on" | "u_turn"}`;
  from: number;
  /** A node's number, or ways one after the other. */
  via: { node: number } | { ways: number[] };
  to: number;
}

/** What OSM would hold: points and lines, without a routing graph. */
export interface Roads {
  nodes: Spot[];
  ways: Way[];
  /** Only `routing/` has them: the router of a bottle's day (router.ts) doesn't know them. */
  restrictions?: Restriction[];
}

export interface Edge {
  /** Valhalla's GraphId in this build of the graph. */
  id: number;
  from: number;
  to: number;
  way: Way;
  /** Runs in the way's direction. */
  forward: boolean;
  shape: Spot[];
  lengthM: number;
  /** km/h without traffic. */
  speedKph: number;
  /** Cars may drive it in this direction. */
  car: boolean;
  bike: boolean;
  foot: boolean;
  level: 0 | 1 | 2;
  opposite: Edge;
  /** The same piece of road in every build of the graph: way, piece of it and direction. */
  key: string;
}

/** A shortcut over motorway edges, as Valhalla builds them on its upper levels. */
export interface Shortcut {
  id: number;
  over: Edge[];
}

export interface Graph {
  roads: Roads;
  /** `tileset_last_modified`, seconds. */
  builtAt: number;
  edges: Edge[];
  byId: Map<number, Edge>;
  byKey: Map<string, Edge>;
  out: Map<number, Edge[]>;
  shortcuts: Shortcut[];
  /** `valhalla_tiles.tar` and `traffic.tar` as Valhalla's tools write them. */
  tilesTar: Buffer;
  trafficTar: Buffer;
}

const LEVEL: Record<RoadClass, 0 | 1 | 2> = {
  motorway: 0,
  trunk: 0,
  primary: 0,
  secondary: 1,
  tertiary: 1,
  unclassified: 2,
  residential: 2,
  service_other: 2,
};
export const CLASS_RANK = Object.keys(LEVEL);
const DEFAULT_SPEED: Record<RoadClass, number> = {
  motorway: 105,
  trunk: 90,
  primary: 75,
  secondary: 60,
  tertiary: 50,
  unclassified: 40,
  residential: 30,
  service_other: 15,
};
const TILE_DEGREES = [4, 1, 0.25] as const;

function tileOf(level: 0 | 1 | 2, spot: Spot): number {
  const [lon, lat] = lonLat(spot);
  const size = TILE_DEGREES[level];
  return Math.floor((lat + 90) / size) * (360 / size) + Math.floor((lon + 180) / size);
}

function tilePath(level: number, tileId: number): string {
  const digits = String(tileId).padStart(level === 2 ? 9 : 6, "0");
  return `${level}/${digits.replace(/(\d{3})(?=\d)/g, "$1/")}.gph`;
}

/**
 * Builds the routing graph. The order of nodes and edges in their tiles comes from `random`,
 * as it does from the data in reality: another build gives the same road another id.
 */
export function buildGraph(roads: Roads, random: Random, builtAt: number): Graph {
  // a way is cut where another one meets it
  const uses = new Map<number, number>();
  for (const way of roads.ways)
    way.nodes.forEach((n, i) => {
      const end = i === 0 || i === way.nodes.length - 1;
      uses.set(n, (uses.get(n) ?? 0) + (end ? 2 : 1));
    });
  const edges: Edge[] = [];
  for (const way of roads.ways) {
    let start = 0;
    let piece = 0;
    for (let i = 1; i < way.nodes.length; i++) {
      if ((uses.get(way.nodes[i] as number) ?? 0) < 2) continue;
      const nodes = way.nodes.slice(start, i + 1);
      const shape = nodes.map((n) => roads.nodes[n] as Spot);
      edges.push(...both(way, piece++, nodes, shape));
      start = i;
    }
  }

  // Nodes live on the levels of their edges; order within a tile: this build's own
  const shuffled = shuffle([...new Set(edges.map((e) => e.from))], random);
  type Tile = { level: 0 | 1 | 2; tileId: number; nodes: number[] };
  const tiles = new Map<string, Tile>();
  const nodeId = new Map<string, number>();
  const at = (n: number, level: number) => nodeId.get(`${level}|${n}`) as number;
  const outgoing = new Map<string, Edge[]>();
  for (const edge of shuffle(edges, random)) {
    const key = `${edge.level}|${edge.from}`;
    outgoing.set(key, [...(outgoing.get(key) ?? []), edge]);
  }
  for (const n of shuffled)
    for (const level of [0, 1, 2] as const) {
      if (!outgoing.has(`${level}|${n}`)) continue;
      const tileId = tileOf(level, roads.nodes[n] as Spot);
      const key = `${level}|${tileId}`;
      const tile = tiles.get(key) ?? { level, tileId, nodes: [] };
      tiles.set(key, tile);
      nodeId.set(`${level}|${n}`, encodeGraphId({ level, tileId, id: tile.nodes.length }));
      tile.nodes.push(n);
    }

  const chains = motorwayChains(edges);
  const shortcuts: Shortcut[] = [];
  const shortcutsFrom = new Map<number, Edge[][]>();
  for (const chain of chains) {
    const from = (chain[0] as Edge).from;
    shortcutsFrom.set(from, [...(shortcutsFrom.get(from) ?? []), chain]);
  }

  const routing: Array<[string, Buffer]> = [];
  const traffic: Array<[string, Buffer]> = [];
  for (const tile of [...tiles.values()].sort((a, b) => a.level - b.level || a.tileId - b.tileId)) {
    const { level, tileId } = tile;
    let index = 0;
    // shortcuts come first among a node's edges, as in Valhalla
    const perNode = tile.nodes.map((n) => {
      const own = outgoing.get(`${level}|${n}`) as Edge[];
      const chainsHere = level === 0 ? (shortcutsFrom.get(n) ?? []) : [];
      const list: Array<Edge | Edge[]> = [...chainsHere, ...own];
      for (const item of list) {
        const id = encodeGraphId({ level, tileId, id: index++ });
        if (Array.isArray(item)) shortcuts.push({ id, over: item });
        else item.id = id;
      }
      return { list, chainsHere };
    });
    const nodes = perNode.map(({ list, chainsHere }) =>
      list.map((item): TestEdge => {
        const first = Array.isArray(item) ? (item[0] as Edge) : item;
        const last = Array.isArray(item) ? (item.at(-1) as Edge) : item;
        const mask = chainsHere.findIndex((c) => c[0] === first);
        const backList = outgoing.get(`${level}|${last.to}`) as Edge[];
        const backChains = level === 0 ? (shortcutsFrom.get(last.to) ?? []) : [];
        const back = Array.isArray(item)
          ? backChains.findIndex((c) => c[0] === last.opposite)
          : backChains.length + backList.indexOf(item.opposite);
        return {
          endNode: at(last.to, level),
          oppIndex: Math.max(0, back),
          length: Array.isArray(item)
            ? item.reduce((sum, e) => sum + Math.round(e.lengthM), 0)
            : Math.round(item.lengthM),
          speed: first.speedKph,
          use: first.way.use === "ramp" ? 10 : first.way.use === "ferry" ? 41 : 0,
          classification: CLASS_RANK.indexOf(first.way.roadClass),
          forwardAccess: access(first),
          reverseAccess: access(first.opposite),
          isShortcut: Array.isArray(item),
          shortcut: Array.isArray(item) ? 1 << mask : 0,
          superseded: !Array.isArray(item) && mask >= 0 ? 1 << mask : 0,
        };
      }),
    );
    const key = encodeGraphId({ level, tileId, id: 0 });
    routing.push([tilePath(level, tileId), graphTile(key, nodes)]);
    traffic.push([tilePath(level, tileId), trafficTile(key, index)]);
  }

  const out = new Map<number, Edge[]>();
  for (const edge of edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge]);
  return {
    roads,
    builtAt,
    edges,
    byId: new Map(edges.map((e) => [e.id, e])),
    byKey: new Map(edges.map((e) => [e.key, e])),
    out,
    shortcuts,
    tilesTar: buildTar(routing),
    trafficTar: buildTar(traffic),
  };
}

const access = (e: Edge) => (e.car ? 1 : 0) | (e.foot ? 2 : 0) | (e.bike ? 4 : 0);

function both(way: Way, piece: number, nodes: number[], shape: Spot[]): [Edge, Edge] {
  let lengthM = 0;
  for (let i = 1; i < shape.length; i++) lengthM += metres(shape[i - 1] as Spot, shape[i] as Spot);
  const { roadClass, limit } = way;
  const slow = way.use === "ramp" ? 50 : way.use === "ferry" ? 10 : DEFAULT_SPEED[roadClass];
  const speedKph = typeof limit === "number" ? Math.min(limit, Math.max(slow, limit * 0.9)) : slow;
  const paths = way.use !== "footway";
  const slowTraffic = roadClass !== "motorway" && way.use !== "ramp";
  const make = (forward: boolean): Edge => ({
    id: 0,
    from: (forward ? nodes[0] : nodes.at(-1)) as number,
    to: (forward ? nodes.at(-1) : nodes[0]) as number,
    way,
    forward,
    shape: forward ? shape : [...shape].reverse(),
    lengthM,
    speedKph: Math.round(speedKph),
    car: paths && (forward || !way.oneWay),
    bike: slowTraffic && (forward || !way.oneWay),
    foot: slowTraffic,
    level: LEVEL[roadClass],
    opposite: undefined as unknown as Edge,
    key: `${way.id}/${piece}${forward ? "+" : "-"}`,
  });
  const there = make(true);
  const back = make(false);
  there.opposite = back;
  back.opposite = there;
  return [there, back];
}

/** Stretches of motorway edges between junctions, both directions of each road apart. */
function motorwayChains(edges: Edge[]): Edge[][] {
  const main = (e: Edge) => e.way.roadClass === "motorway" && e.way.use === "road";
  const at = new Map<number, Edge[]>();
  for (const e of edges) at.set(e.from, [...(at.get(e.from) ?? []), e]);
  /** In the middle of a road: nothing but the way on and the way back leaves here. */
  const through = (n: number) => {
    const here = at.get(n) ?? [];
    return here.length === 2 && here.every(main);
  };
  const chains: Edge[][] = [];
  for (const start of edges) {
    if (!main(start) || through(start.from)) continue;
    const chain = [start];
    let last = start;
    while (through(last.to)) {
      const next = (at.get(last.to) as Edge[]).find((e) => e !== last.opposite);
      if (!next || next.car !== start.car || next.speedKph !== start.speedKph) break;
      chain.push(next);
      last = next;
    }
    // (Valhalla also needs the way back to be a chain: it is, the same nodes)
    if (chain.length > 1 && !through(last.to)) chains.push(chain);
  }
  return chains;
}

export function shuffle<T>(items: readonly T[], random: Random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = random.int(0, i);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
