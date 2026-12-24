import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { packSpeeds, sortSpeeds } from "../../../../apps/traffic/src/edge-speeds.ts";
import { LiveTrafficWriter } from "../../../../apps/traffic/src/live-traffic.ts";
import { Files } from "../sim/files.ts";
import { Kernel } from "../sim/kernel.ts";
import { makeCountry } from "../world/country.ts";
import {
  buildGraph,
  type Edge,
  type Graph,
  lonLat,
  metres,
  type Spot,
  spotOf,
} from "../world/roads.ts";
import { closeRouters, placeOn, Router } from "../world/router.ts";
import { buildReal } from "./build.ts";
import { aboutLine, type Live, type Question, questions, routeBody } from "./questions.ts";
import { type Answer, Real } from "./real.ts";

/**
 * Asks the real Valhalla and the bottle's stand-in (world/router.ts) the same questions about
 * the same countries and tells where they differ:
 *   BOTTLE_VALHALLA=<folder> node src/fidelity/compare.ts <folder for the graphs> [seeds, e.g. 1-8] [kinds]
 * (`kinds`: a regular expression, to ask only some of the questions.)
 * Prints a table and writes every pair of answers that differ to <folder>/differences.json.
 */
const [folder, seeds = "1-5", kindsAsked = ""] = process.argv.slice(2) as [
  string,
  string?,
  string?,
];
const asked = new RegExp(kindsAsked);
const TAR = "/bottle/valhalla/traffic.tar";

/** One side: its roads by `Edge.key`, a way to ask it and to change its speeds. */
interface Side {
  ask(path: string, body: object): Promise<Answer>;
  keyOf(id: number): string | undefined;
  live(speeds: Live): void;
}

interface Pair {
  seed: number;
  question: Question;
  real: Answer;
  ours: Answer;
  differs: string[];
  /** What was measured: ratios of time and length … */
  numbers: Record<string, number>;
}

function writer(tar: string, tiles: string, ids: Map<string, number>) {
  const traffic = new LiveTrafficWriter(tar, tiles);
  traffic.init();
  if (traffic.status.error) throw new Error(traffic.status.error);
  let last = "{}";
  return (speeds: Live) => {
    const now = JSON.stringify(speeds);
    if (now === last) return;
    last = now;
    traffic.apply(
      sortSpeeds(
        packSpeeds(
          new Map(
            Object.entries(speeds).map(([key, speedKph]) => [
              ids.get(key) as number,
              { speedKph, closed: speedKph === 0, origin: "compare" },
            ]),
          ),
        ),
      ),
    );
  };
}

/** Finds the graph's edges in the real one: by `/locate` in the middle of each. */
async function idsIn(real: Real, graph: Graph): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  for (const costing of ["auto", "pedestrian"])
    for (const edge of graph.edges) {
      if (ids.has(edge.key) || !(costing === "auto" ? edge.car : edge.foot)) continue;
      const [lon, lat] = lonLat(placeOn(edge.shape, 0.5));
      const { body } = await real.ask("/locate", {
        locations: [{ lon, lat, radius: 3 }],
        costing,
        verbose: true,
      });
      const found = (body[0]?.edges ?? []).find(
        // biome-ignore lint/suspicious/noExplicitAny: Valhalla's answer
        (e: any) => e.edge_info.way_id === edge.way.id && e.edge.forward === edge.forward,
      );
      if (found) ids.set(edge.key, found.edge_id.value);
      else console.log(`not in the real graph: ${edge.key} for ${costing}`);
    }
  return ids;
}

interface Piece {
  key: string;
  lengthM: number;
}
/** Pieces of edges one after the other; those of less than 15 m at the ends say nothing. */
const roadsOf = (pieces: Piece[]) =>
  pieces
    .filter((p, i) => p.key !== pieces[i - 1]?.key)
    .map((p) => p.key)
    .join(" ");
/** The share of two lines that is the same road, of the longer one. */
function sharedShare(a: Piece[], b: Piece[]): number {
  const sum = (all: Piece[]) => all.reduce((s, p) => s + p.lengthM, 0);
  const of = (all: Piece[]) => {
    const by = new Map<string, number>();
    for (const { key, lengthM } of all) by.set(key, (by.get(key) ?? 0) + lengthM);
    return by;
  };
  const [x, y] = [of(a), of(b)];
  let same = 0;
  for (const [key, m] of x) same += Math.min(m, y.get(key) ?? 0);
  return same / Math.max(sum(a), sum(b), 1);
}

/** Fields our code reads, by what was asked: with their types. */
function fields(value: unknown, path = "", out = new Map<string, string>()): Map<string, string> {
  if (Array.isArray(value)) for (const v of value) fields(v, `${path}[]`, out);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) fields(v, path ? `${path}.${k}` : k, out);
  if (path) {
    const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    const known = out.get(path);
    if (!known) out.set(path, type);
    else if (!known.split("|").includes(type)) out.set(path, `${known}|${type}`);
  }
  return out;
}

const seen = { real: new Map<string, Map<string, string>>(), ours: new Map() as never };
const pairs: Pair[] = [];
const [from, to = from] = seeds.split("-").map(Number) as [number, number?];
for (let seed = from; seed <= (to as number); seed++) {
  const dir = join(folder, `seed-${seed}`);
  const kernel = new Kernel({ seed, start: Date.now() });
  const country = makeCountry(kernel.random.fork("country"));
  const graph = buildGraph(
    country.roads,
    kernel.random.fork("graph"),
    Math.floor(Date.now() / 1000),
  );
  const took = buildReal(country.roads, dir);
  const real = await Real.start(dir);
  const realIds = await idsIn(real, graph);
  const realKeys = new Map([...realIds].map(([key, id]) => [id, key]));

  mkdirSync(join(dir, "ours"), { recursive: true });
  const files = new Files(kernel, join(dir, "ours"));
  files.replace("/bottle/valhalla/valhalla_tiles.tar", graph.tilesTar);
  files.replace(TAR, graph.trafficTar);
  const router = new Router(graph, files, TAR, Date.now);
  const sides: Record<"real" | "ours", Side> = {
    real: {
      ask: (path, body) => real.ask(path, body),
      keyOf: (id) => realKeys.get(id),
      live: writer(join(dir, "traffic.tar"), join(dir, "valhalla_tiles.tar"), realIds),
    },
    ours: {
      ask: async (path, body) => {
        const { status, body: bytes } = router.handle({
          method: "POST",
          url: `http://valhalla:8002${path}`,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify(body)),
          from: "compare",
        });
        return { status, body: JSON.parse(new TextDecoder().decode(bytes)) };
      },
      keyOf: (id) => graph.byId.get(id)?.key,
      live: writer(
        files.at(TAR),
        files.at("/bottle/valhalla/valhalla_tiles.tar"),
        new Map(graph.edges.map((e) => [e.key, e.id])),
      ),
    },
  };

  /** The edges under a route's line, by one judge for both: the real one's exact match. */
  const under = async (shape: string, costing: string) => {
    const { body } = await real.ask("/trace_attributes", {
      encoded_polyline: shape,
      shape_match: "walk_or_snap",
      costing,
      filters: { attributes: ["edge.id", "edge.length"], action: "include" },
    });
    return pieces(body.edges ?? [], (id) => realKeys.get(id));
  };
  /** Some streets are in the country twice (a town's gate and its first street): one name. */
  const twins = new Map<string, string>();
  const byEnds = new Map<string, string>();
  for (const e of graph.edges) {
    const ends = `${e.from}>${e.to}`;
    twins.set(e.key, byEnds.get(ends) ?? e.key);
    if (!byEnds.has(ends)) byEnds.set(ends, e.key);
  }
  const pieces = (
    edges: Array<{ id: number; length: number }>,
    keyOf: (id: number) => string | undefined,
  ): Piece[] =>
    edges.map((e) => {
      const key = keyOf(e.id) ?? "?";
      return { key: twins.get(key) ?? key, lengthM: e.length * 1000 };
    });

  const compare = async (question: Question) => {
    const { path, body, live, kind } = question;
    const both = {} as Record<"real" | "ours", Answer>;
    for (const name of ["real", "ours"] as const) {
      sides[name].live(live);
      both[name] = await sides[name].ask(path, body);
      const group = `${path}${body.format ? " osrm" : ""}${both[name].status === 200 ? "" : " refused"}`;
      const map = seen[name] as Map<string, Map<string, string>>;
      map.set(group, fields(both[name].body, "", map.get(group)));
    }
    const { real: a, ours: b } = both;
    const differs: string[] = [];
    const numbers: Pair["numbers"] = {};
    const near = (name: string, x: number, y: number, share: number, by: number) => {
      if (x) numbers[name] = y / x;
      if (!(Math.abs(x - y) <= Math.max(Math.abs(x) * share, by))) differs.push(name);
    };
    const code = (x: Answer) => (x.status === 200 ? "200" : (x.body.code ?? x.body.error_code));
    if (String(code(a)) !== String(code(b))) differs.push(`answer ${code(a)}/${code(b)}`);
    else if (a.status === 200)
      await (path === "/locate" ? places : path === "/route" ? route : line)();

    async function route() {
      const [x, y] = [a.body.trip, b.body.trip];
      numbers.time = y.summary.time / x.summary.time;
      const ways: Piece[][] = [];
      for (const trip of [x, y])
        ways.push(
          (
            await Promise.all(trip.legs.map((l: { shape: string }) => under(l.shape, body.costing)))
          ).flat(),
        );
      const [w, v] = ways as [Piece[], Piece[]];
      Object.assign(question, { ways: ways.map(roadsOf) });
      const share = sharedShare(w, v);
      numbers.share = share;
      const apart = (1 - share) * Math.max(x.summary.length, y.summary.length) * 1000;
      if (apart > 60) {
        // what the real one thinks of each way (a start far from its road costs extra: not here)
        const price = async (trip: typeof x) => {
          let cost = 0;
          for (const leg of trip.legs) {
            const { body: priced } = await real.ask("/trace_route", {
              encoded_polyline: leg.shape,
              shape_match: "walk_or_snap",
              costing: body.costing,
              costing_options: body.costing_options,
              ...(body.date_time && { date_time: body.date_time }),
              directions_type: "none",
            });
            cost += priced.trip?.summary.cost ?? Number.NaN;
          }
          return cost;
        };
        const [own, cost] = [await price(x), await price(y)];
        numbers.cost = cost / own;
        const starts = (r: Answer) =>
          r.body.trip.legs.flatMap((l: { shape: string }) => {
            const p = decodePolyline(l.shape, 6);
            return [p[0], p.at(-1)] as Position[];
          });
        const [p, q] = [starts(a), starts(b)];
        const moved = Math.max(
          ...p.map((s: Position, i: number) => metres(spotOf(s), spotOf(q[i]))),
        );
        if (moved > 100) differs.push("starts or ends elsewhere");
        else
          differs.push(
            cost / own < 1.1
              ? "another way, as good (cost < 1.1)"
              : cost
                ? "a worse way"
                : "another way, not priced",
          );
      } else {
        // the same way: length and time have to agree
        near("length", x.summary.length, y.summary.length, 0.01, 0.06);
        near("time", x.summary.time, y.summary.time, 0.1, 20);
      }
      for (const k of ["has_highway", "has_ferry", "has_toll"])
        if (x.summary[k] !== y.summary[k]) differs.push(k);
      const count = (r: Answer) => r.body.alternates?.length ?? 0;
      if (count(a) !== count(b)) differs.push(`alternates ${count(a)}/${count(b)}`);
    }
    async function line() {
      if (path === "/trace_route") {
        if (body.format === "osrm") {
          if (!!a.body.matchings?.length !== !!b.body.matchings?.length) differs.push("matchings");
          return;
        }
        near("time", a.body.trip.summary.time, b.body.trip?.summary.time, 0.1, 20);
        near("length", a.body.trip.summary.length, b.body.trip?.summary.length, 0.01, 0.03);
        return;
      }
      type E = Record<string, number | string>;
      const [x, y] = [a.body.edges as E[], b.body.edges as E[]];
      if (x[0]?.id !== undefined) {
        const of = (edges: E[], side: Side) => pieces(edges as never, (id) => side.keyOf(id));
        const [w, v] = [of(x, sides.real), of(y, sides.ours)];
        const show = (all: Piece[]) =>
          all.map((p) => `${p.key} ${p.lengthM.toFixed(0)}`).join(", ");
        Object.assign(question, { ways: [show(w), show(v)] });
        if (roadsOf(w) !== roadsOf(v)) {
          const only = (p: Piece[], q: Piece[]) => p.filter((e) => !q.some((f) => f.key === e.key));
          const most = Math.max(0, ...[...only(w, v), ...only(v, w)].map((p) => p.lengthM));
          differs.push(most <= 15 ? "edges touched for < 15 m" : "other edges");
          return;
        }
      }
      if (x.length !== y.length) {
        differs.push(`number of edges`);
        return;
      }
      const sum = (edges: E[]) => edges.reduce((s, e) => s + ((e.length as number) ?? 0), 0);
      near("length", sum(x), sum(y), 0.02, 0.01);
      x.forEach((e, i) => {
        const f = y[i] as E;
        for (const k of Object.keys(e)) {
          if (!body.filters.attributes.includes(`edge.${k}`)) continue;
          if (k === "id" || k === "way_id" || k === "length" || k === "sign" || /index/.test(k))
            continue;
          if (k === "speeds_non_faded") {
            const [now, then] = [e[k], f[k]] as unknown as Array<Record<string, number>>;
            near("no_flow", now?.no_flow ?? 0, then?.no_flow ?? 0, 0.15, 3);
            if ((now?.current_flow ?? "none") !== (then?.current_flow ?? "none"))
              differs.push(`current_flow ${now?.current_flow}/${then?.current_flow}`);
          } else if (k === "speed") near("speed", e.speed as number, f.speed as number, 0.1, 3);
          else if (/percent/.test(k)) {
            if (Math.abs((e[k] as number) - ((f[k] as number) ?? 9)) > 0.05) differs.push(k);
          } else if (JSON.stringify(e[k]) !== JSON.stringify(f[k]))
            differs.push(`${k} ${JSON.stringify(e[k])}/${JSON.stringify(f[k])}`);
        }
        for (const k of Object.keys(f)) {
          // (left out by the real one at an edge's very start or end)
          if (/percent/.test(k) && Math.abs((f[k] as number) - (k[0] === "s" ? 0 : 1)) < 0.05)
            continue;
          if (!(k in e)) differs.push(`${k} only ours`);
        }
      });
    }
    async function places() {
      // biome-ignore lint/suspicious/noExplicitAny: Valhalla's answers
      const list = (r: Answer) => (r.body[0].edges ?? []) as any[];
      const [x, y] = [list(a), list(b)];
      // biome-ignore lint/suspicious/noExplicitAny: Valhalla's answers
      const named = (edges: any[], side: Side) =>
        new Map(edges.map((e) => [side.keyOf(e.edge_id.value) ?? "?", e]));
      const [m, n] = [named(x, sides.real), named(y, sides.ours)];
      Object.assign(question, { ways: [[...m.keys()].join(" "), [...n.keys()].join(" ")] });
      const radius = body.locations[0].radius;
      const extra = [...m].filter(([k]) => !n.has(k));
      if (extra.length)
        differs.push(
          extra.every(([, e]) => e.distance > radius)
            ? "real: also roads beyond the radius"
            : "edges only real",
        );
      if ([...n].some(([k]) => !m.has(k))) differs.push("edges only ours");
      for (const [key, e] of m) {
        const f = n.get(key);
        if (!f) continue;
        if (Math.abs(e.distance - f.distance) > 1) differs.push("distance");
        if (Math.abs(e.percent_along - f.percent_along) > 0.02) differs.push("percent_along");
        if (Math.abs(((e.heading - f.heading + 540) % 360) - 180) > 10) differs.push("heading");
        for (const [name, get] of Object.entries({
          forward: (v) => v.edge.forward,
          bridge: (v) => v.edge.bridge,
          class: (v) => v.edge.classification.classification,
          use: (v) => v.edge.classification.use,
          names: (v) => v.edge_info.names,
          shape: (v) => v.edge_info.shape,
          limit: (v) => v.edge_info.speed_limit,
          // biome-ignore lint/suspicious/noExplicitAny: Valhalla's answers
        } as Record<string, (v: any) => unknown>))
          if (JSON.stringify(get(e)) !== JSON.stringify(get(f)))
            differs.push(
              `${name} ${JSON.stringify(get(e))}/${JSON.stringify(get(f))}`.slice(0, 80),
            );
        near("speed", e.edge.speeds.default, f.edge.speeds.default, 0.1, 3);
      }
    }
    pairs.push({ seed, question, real: a, ours: b, differs: [...new Set(differs)], numbers });
    return { kind, a, b };
  };

  const freeEdges = async (spots: Spot[]): Promise<Edge[]> => {
    sides.real.live({});
    const { body } = await real.ask("/route", routeBody(spots, "auto"));
    const keys = await under(body.trip.legs[0].shape, "auto");
    return keys.flatMap(({ key }) => (graph.byKey.has(key) ? [graph.byKey.get(key) as Edge] : []));
  };
  // the questions need the real one's routes, to close roads on them
  const drives = new Map<string, Edge[]>();
  for (;;) {
    let missing: Spot[] | undefined;
    const all = (() => {
      try {
        return questions(country, graph, kernel.random.fork("questions"), (spots) => {
          const known = drives.get(JSON.stringify(spots));
          if (!known) {
            missing = spots;
            throw new Error("first its route");
          }
          return known;
        });
      } catch (error) {
        if (!missing) throw error;
        return undefined;
      }
    })();
    if (missing) drives.set(JSON.stringify(missing), await freeEdges(missing));
    if (!all) continue;
    for (const question of all) {
      if (!asked.test(question.kind)) continue;
      const { a } = await compare(question);
      // and what the web app asks about the real one's route next
      if (
        a.status !== 200 ||
        !/^(car: (between|across)|slow everywhere|closed, ignore)/.test(question.kind)
      )
        continue;
      const label = Object.keys(question.live).length ? ", with closed or slow roads" : "";
      const shape: Position[] = decodePolyline(a.body.trip.legs[0].shape, 6);
      for (const more of aboutLine(shape, question.live, label)) await compare(more);
    }
    break;
  }
  real.stop();
  closeRouters();
  console.log(
    `seed ${seed}: ${pairs.filter((p) => p.seed === seed).length} questions, build ${JSON.stringify(took)} ms`,
  );
}

// --- the table ---------------------------------------------------------------------------------

const kinds = new Map<string, Pair[]>();
for (const pair of pairs)
  kinds.set(pair.question.kind, [...(kinds.get(pair.question.kind) ?? []), pair]);
const median = (all: number[]) => all.sort((a, b) => a - b)[all.length >> 1];
console.log(
  "\n| question | n | equal | time ours/real (min, median, max) | differences |\n|---|---|---|---|---|",
);
for (const [kind, all] of kinds) {
  const causes = new Map<string, number>();
  for (const { differs } of all) for (const d of differs) causes.set(d, (causes.get(d) ?? 0) + 1);
  const times = all.flatMap((p) => (p.numbers.time ? [p.numbers.time] : []));
  const range = times.length
    ? [Math.min(...times), median(times) as number, Math.max(...times)]
        .map((n) => n.toFixed(2))
        .join(", ")
    : "";
  const list = [...causes]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([d, n]) => `${d} ×${n}`);
  console.log(
    `| ${kind} | ${all.length} | ${all.filter((p) => !p.differs.length).length} | ${range} | ${list.join(", ")} |`,
  );
}
console.log("\nFields and types that differ:");
for (const [group, real] of seen.real) {
  const ours = (seen.ours as Map<string, Map<string, string>>).get(group) ?? new Map();
  const missing = [...real].filter(([k]) => !ours.has(k)).map(([k]) => k);
  const extra = [...ours].filter(([k]) => !real.has(k)).map(([k]) => k);
  const types = [...real].filter(([k, t]) => ours.has(k) && ours.get(k) !== t);
  console.log(`${group}\n  only real: ${missing.join(", ")}\n  only ours: ${extra.join(", ")}`);
  console.log(`  other type: ${types.map(([k, t]) => `${k} ${t}/${ours.get(k)}`).join(", ")}`);
}
writeFileSync(
  join(folder, `differences-${seeds}.json`),
  JSON.stringify(pairs.filter((p) => p.differs.length)),
);
const cpu = pairs.map((p) => p.real.cpuMs ?? 0);
console.log(
  `\nreal: ${(cpu.reduce((a, b) => a + b, 0) / cpu.length).toFixed(2)} ms CPU a question`,
);
