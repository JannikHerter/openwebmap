import type { Random } from "../sim/random.ts";
import type { Country, Town } from "./country.ts";
import type { Edge, Graph } from "./roads.ts";

/**
 * What happens on a day, as plain data: everything that makes one day differ from another is an
 * item in this list. A failing day is shrunk by taking items away (shrink.ts), and a day can be
 * written down by hand, for a test.
 */
export interface Plan {
  seed: number;
  /** UTC. */
  start: number;
  hours: number;
  items: Item[];
}

export type Item = Closure | Jam | Trouble | Trip | Planned | Watch;

export type Window = [from: number, to: number];

/** A closed road (or something that only looks like one) and how its publisher tells of it. */
export interface Closure {
  kind: "closure";
  id: string;
  /** Edges by their lasting names, in driving order. */
  edges: string[];
  /** Where on the first and the last edge it begins and ends (0–1). */
  cut: [number, number];
  publisher: "autobahn" | "ndw";
  /** `closed`: nobody gets through. The others look alike in the feed and close nothing. */
  means: "closed" | "lanes" | "advisory" | "suspended";
  /** When it is in force. The last one's end is `Infinity` (null in JSON) if nobody knows it. */
  windows: Array<[from: number, to: number | null]>;
  /** How the feed writes the times: the whole, night by night, as a rule, not at all. */
  form: "span" | "nights" | "rule" | "none";
  /** The feed has it from … until … (lifted early, or left in long after its end). */
  shown: [from: number, to: number];
  /** Only the two ends of the line. */
  coarse: boolean;
  /** For a two-way road: drawn against the first edge's direction. */
  against: boolean;
  /** The same thing in a second record with another id. */
  twin: boolean;
}

export interface Jam {
  kind: "jam";
  id: string;
  edges: string[];
  /** Builds up in 10 minutes from `from`, is gone 10 minutes after `to`. */
  from: number;
  to: number;
  speedKph: number;
}

export type Host = "autobahn" | "ndw" | "router" | "gateway";
/**
 * `down` 503, `refused` nobody listens, `silent` no answer ever, `html` a page with 200,
 * `cut` the body breaks off, `empty` a valid list without items, `frozen` the answers of when it
 * began, `flaky` every third request fails, `partly` some addresses fail all the while, `slow`
 * 8 seconds each.
 */
export type Ill =
  | "down"
  | "refused"
  | "silent"
  | "html"
  | "cut"
  | "empty"
  | "frozen"
  | "flaky"
  | "partly"
  | "slow";

export type Trouble =
  | { kind: "ill"; host: Host; how: Ill; from: number; to: number }
  /** The traffic service dies (`kill`) or is stopped in order, and comes back after a while. */
  | { kind: "restart"; at: number; how: "kill" | "stop"; downS: number }
  /** A new routing graph takes the old one's place; the router restarts on it. */
  | { kind: "swap"; at: number; routerDownS: number; restartTraffic: boolean };

/** Somebody looks up a route with the web app and drives it. */
export interface Trip {
  kind: "trip";
  id: string;
  at: number;
  /** Nodes of the road network. */
  from: number;
  to: number;
  mobile: boolean;
  troubles: Array<{
    /** Seconds after the start of the drive. */
    afterS: number;
    forS: number;
    what: "offline" | "hidden" | "tunnel";
  }>;
}

/** Somebody looks up a drive for later, from their sofa. */
export interface Planned {
  kind: "planned";
  id: string;
  at: number;
  departs: number;
  from: number;
  to: number;
}

/** Somebody leaves the map of the country open. */
export interface Watch {
  kind: "watch";
  id: string;
  at: number;
  forS: number;
  troubles: Trip["troubles"];
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Milliseconds Central European time is ahead of UTC (EU rule: last Sundays of March, October). */
export function cetOffset(utc: number): number {
  const year = new Date(utc).getUTCFullYear();
  const lastSunday = (month: number) => {
    const end = new Date(Date.UTC(year, month + 1, 0, 1));
    return end.getTime() - end.getUTCDay() * DAY;
  };
  return (utc >= lastSunday(2) && utc < lastSunday(9) ? 2 : 1) * HOUR;
}
/** The UTC time of a wall clock's; the first one if the clock shows it twice. */
export function fromLocal(wall: number): number {
  const summer = wall - 2 * HOUR;
  return cetOffset(summer) === 2 * HOUR ? summer : wall - HOUR;
}
/** The wall clock at a time, written as if it were UTC. */
export const toLocal = (utc: number) => utc + cetOffset(utc);
/** Out of the hour that the clocks show twice: a feed that writes "02:40" can't say which. */
const clear = (utc: number) =>
  [utc - HOUR, utc + HOUR].some((other) => toLocal(other) === toLocal(utc)) ? utc + 2 * HOUR : utc;

const STARTS: Array<[weight: number, iso: string, why: string]> = [
  [5, "2026-11-10T05:00:00Z", "an ordinary Tuesday"],
  [1, "2027-03-27T17:00:00Z", "the night the clocks go forward"],
  [1, "2027-10-30T16:00:00Z", "the night the clocks go back"],
  [1, "2026-12-31T12:00:00Z", "New Year's Eve"],
  [1, "2027-02-28T15:00:00Z", "the end of February"],
];

/** Draws a day. */
export function makePlan(seed: number, random: Random, country: Country, graph: Graph): Plan {
  const calendar = random.fork("calendar");
  let ticket = calendar.next() * STARTS.reduce((sum, [w]) => sum + w, 0);
  const picked = STARTS.find(([w]) => {
    ticket -= w;
    return ticket < 0;
  }) as (typeof STARTS)[number];
  const start = Date.parse(picked[1]);
  const hours = 24;
  const items: Item[] = [];

  const closures = random.fork("closures");
  const roads = stretches(graph);
  for (let i = 0, n = closures.int(4, 9); i < n; i++)
    items.push(closure(`c${i}`, closures.fork(i), roads, start));

  const jams = random.fork("jams");
  for (let i = 0, n = jams.int(2, 6); i < n; i++) {
    const r = jams.fork(i);
    const from = start + r.between(0.5, hours - 2) * HOUR;
    const road = r.pick(r.chance(0.7) ? roads.motorway : roads.nl);
    items.push({
      kind: "jam",
      id: `j${i}`,
      edges: piece(road, r, 800, 4000).map((e) => e.key),
      from,
      to: from + r.between(0.5, 3) * HOUR,
      speedKph: Math.round(r.between(4, 35)),
    });
  }

  const trips = random.fork("trips");
  const drives: Trip[] = [];
  for (let i = 0, n = trips.int(2, 5); i < n; i++) {
    const at = start + trips.between(0.4, hours - 2) * HOUR;
    const drive = trip(`t${i}`, trips.fork(i), country, at);
    drives.push(drive);
    // a road on the way that is closed while they drive
    const r = trips.fork(`on the way ${i}`);
    const way = r.chance(0.5) && onTheWay(drive, r, graph);
    if (way) items.push(closure(`d${i}`, r, roads, start, way));
  }
  items.push(...drives);

  // when it hurts: something begins or ends, somebody is on the road
  const moments = items
    .flatMap((i): number[] =>
      i.kind === "closure"
        ? i.windows.flatMap(([a, b]) => (b === null ? [a] : [a, b]))
        : "at" in i
          ? [i.at + 8 * MIN]
          : [],
    )
    .filter((t) => t > start + 0.3 * HOUR && t < start + (hours - 1.5) * HOUR);
  const trouble = random.fork("trouble");
  for (let i = 0, n = trouble.int(1, 6); i < n; i++) {
    const r = trouble.fork(i);
    const at =
      moments.length && r.chance(0.6)
        ? r.pick(moments) + r.between(-10, 12) * MIN
        : start + r.between(0.3, hours - 1.5) * HOUR;
    const what = r.next();
    if (what < 0.3)
      items.push({
        kind: "restart",
        at,
        how: r.chance(0.6) ? "kill" : "stop",
        downS: Math.round(r.latency(12, 1)),
      });
    else if (what < 0.5)
      items.push({
        kind: "swap",
        at,
        routerDownS: Math.round(r.between(5, 150)),
        restartTraffic: r.chance(0.5),
      });
    else {
      const host = r.pick(["autobahn", "autobahn", "ndw", "ndw", "router", "gateway"] as const);
      const how = r.pick(
        host === "router" || host === "gateway"
          ? (["down", "refused", "silent", "slow", "flaky"] as const)
          : ([
              "down",
              "refused",
              "silent",
              "html",
              "cut",
              "empty",
              "frozen",
              "flaky",
              "partly",
              "partly",
              "slow",
            ] as const),
      );
      const long = host === "autobahn" || host === "ndw" ? 90 : 15;
      items.push({ kind: "ill", host, how, from: at, to: at + r.between(1, long) * MIN });
    }
  }

  const others = random.fork("others");
  for (let i = 0, n = others.int(1, 3); i < n; i++) {
    const r = others.fork(i);
    const at = start + r.between(0.4, hours - 2) * HOUR;
    const { from, to } = trip("", r, country, at);
    const departs = minute(at + r.between(0.5, 30) * HOUR);
    items.push({ kind: "planned", id: `p${i}`, at, departs, from, to });
  }
  if (others.chance(0.6)) {
    const at = start + others.between(0.4, hours - 3) * HOUR;
    const forS = Math.round(others.between(0.5, 2.5) * 3600);
    const troubles: Trip["troubles"] = [];
    while (others.chance(0.5))
      troubles.push({
        afterS: Math.round(others.between(60, forS)),
        forS: Math.round(others.latency(900, 1)),
        what: others.pick(["offline", "hidden"] as const),
      });
    items.push({ kind: "watch", id: "w0", at, forS, troubles });
  }

  return { seed, start, hours, items };
}

interface Stretches {
  /** Each a run of edges one after the other in driving order. */
  motorway: Edge[][];
  nl: Edge[][];
  de: Edge[][];
}

/** Roads a publisher tells of: runs of edges of one kind in driving order. */
export function stretches(graph: Graph): Stretches {
  const run = (pick: (e: Edge) => boolean): Edge[][] => {
    const inside = new Set(graph.edges.filter(pick));
    const next = (e: Edge) =>
      (graph.out.get(e.to) ?? []).filter((n) => inside.has(n) && n !== e.opposite);
    const runs: Edge[][] = [];
    const starts = [...inside].filter(
      (e) => ![...inside].some((p) => p.to === e.from && p !== e.opposite),
    );
    for (const start of starts.sort((a, b) => (a.key < b.key ? -1 : 1))) {
      const line = [start];
      for (let n = next(start)[0]; n && !line.includes(n); n = next(n)[0]) line.push(n);
      runs.push(line);
    }
    return runs;
  };
  const main = (e: Edge) => e.car && e.way.use === "road" && e.lengthM > 60;
  const old = (e: Edge) =>
    main(e) && (e.way.roadClass === "primary" || e.way.roadClass === "secondary");
  return {
    motorway: run((e) => main(e) && e.way.roadClass === "motorway"),
    nl: run((e) => old(e) && e.way.country === "NL"),
    de: run((e) => old(e) && e.way.country === "DE"),
  };
}

/** Some edges in a row, about this long. */
function piece(line: Edge[], random: Random, min: number, max: number): Edge[] {
  const wanted = random.between(min, max);
  const from = random.int(0, line.length - 1);
  const out: Edge[] = [];
  let length = 0;
  for (let i = from; i < line.length && length < wanted; i++) {
    const edge = line[i] as Edge;
    if (out.length && edge.way.country !== (out[0] as Edge).way.country) break;
    out.push(edge);
    length += edge.lengthM;
  }
  return out;
}

/** A piece of the way of a drive, not at its start, and when it is closed. */
function onTheWay(
  drive: Trip,
  r: Random,
  graph: Graph,
): { edges: Edge[]; from: number } | undefined {
  const time = new Map([[drive.from, 0]]);
  const by = new Map<number, Edge>();
  const open = new Set([drive.from]);
  while (open.size) {
    const node = [...open].reduce((a, b) => ((time.get(b) ?? 0) < (time.get(a) ?? 0) ? b : a));
    open.delete(node);
    for (const edge of graph.out.get(node) ?? []) {
      if (!edge.car || edge.way.private) continue;
      const at = (time.get(node) as number) + edge.lengthM / edge.speedKph;
      if (at >= (time.get(edge.to) ?? Number.POSITIVE_INFINITY)) continue;
      time.set(edge.to, at);
      by.set(edge.to, edge);
      open.add(edge.to);
    }
  }
  const way: Edge[] = [];
  for (let edge = by.get(drive.to); edge; edge = by.get(edge.from)) way.unshift(edge);
  const told = way.slice(Math.floor(way.length * 0.35)).filter(
    // somebody publishes closures of it
    ({ way: { roadClass, use, country } }) =>
      use === "road" &&
      (roadClass === "motorway" ||
        (country === "NL" && (roadClass === "primary" || roadClass === "secondary"))),
  );
  if (!told.length) return undefined;
  const edges = piece(told, r, 100, 1500);
  const joined = edges.findIndex((e, i) => i > 0 && e.from !== edges[i - 1]?.to);
  return {
    edges: joined > 0 ? edges.slice(0, joined) : edges,
    from: minute(drive.at + r.between(-6, 8) * MIN),
  };
}

function closure(
  id: string,
  r: Random,
  roads: Stretches,
  start: number,
  sudden?: { edges: Edge[]; from: number },
): Closure {
  const line = r.pick(r.chance(0.6) ? roads.motorway : roads.nl);
  const edges = sudden?.edges ?? piece(line, r, 300, 3500);
  const first = edges[0] as Edge;
  const publisher = first.way.country === "DE" ? "autobahn" : "ndw";
  const form = sudden
    ? "none"
    : r.pick(
        publisher === "autobahn"
          ? (["span", "span", "nights", "rule", "none"] as const)
          : (["span", "span", "nights", "none"] as const),
      );
  const means =
    sudden || publisher === "autobahn" || r.chance(0.7)
      ? "closed"
      : r.pick(["lanes", "advisory", "suspended"] as const);
  const windows: Closure["windows"] = [];
  if (form === "span" || form === "none") {
    // to the minute, as the feeds write them
    const from = sudden?.from ?? clear(minute(start + r.between(-12, 20) * HOUR));
    const to = clear(minute(from + r.latency(4 * HOUR, 0.9)));
    windows.push([from, form === "none" && publisher === "ndw" ? null : to]);
  } else {
    const [open, shut] = r.pick([
      [20, 5],
      [22, 6],
      [21, 3],
      [0, 5],
      [9, 15],
    ] as const);
    const firstDay = Math.floor(toLocal(start) / DAY) - r.int(0, 2);
    for (let d = firstDay; d < firstDay + 5; d++) {
      const from = fromLocal(d * DAY + open * HOUR);
      windows.push([from, fromLocal((shut <= open ? d + 1 : d) * DAY + shut * HOUR)]);
    }
  }
  const [firstFrom] = windows[0] as [number, number | null];
  const lastTo = (windows.at(-1) as [number, number | null])[1];
  const known = form === "none" ? firstFrom : firstFrom - r.latency(2 * DAY, 1);
  const lifted =
    (lastTo ?? firstFrom + r.latency(5 * HOUR, 0.8)) + r.pick([0, 0, 6 * HOUR, -30 * MIN]);
  return {
    kind: "closure",
    id,
    edges: edges.map((e) => e.key),
    cut: [r.between(0.15, 0.4), r.between(0.6, 0.85)],
    publisher,
    means,
    windows,
    form,
    shown: [known, form === "none" ? (lastTo ?? lifted) : Math.max(lifted, known + HOUR)],
    coarse: edges.length < 3 && r.chance(0.2),
    against: publisher === "ndw" && !first.way.oneWay && r.chance(0.4),
    twin: r.chance(0.15),
  };
}

const minute = (t: number) => Math.round(t / MIN) * MIN;

function trip(id: string, r: Random, country: Country, at: number): Trip {
  const [a, b] = (() => {
    const from = r.pick(country.towns);
    const to = r.pick(country.towns.filter((t) => t !== from));
    return [from, to] as [Town, Town];
  })();
  const troubles: Trip["troubles"] = [];
  while (r.chance(0.35))
    troubles.push({
      afterS: Math.round(r.between(30, 1200)),
      forS: Math.round(r.latency(90, 1)),
      what: r.pick(["offline", "hidden", "tunnel"] as const),
    });
  return {
    kind: "trip",
    id,
    at,
    from: r.pick(a.doors),
    to: r.pick(b.doors),
    mobile: r.chance(0.8),
    troubles,
  };
}
