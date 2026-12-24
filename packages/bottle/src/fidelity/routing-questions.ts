import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import type { Answer, RoutingQuestion, WrittenChange } from "../routing/format.ts";
import { routingQuestions } from "../routing/questions.ts";
import { type Direction, mapOf } from "../routing/truth.ts";
import { Random } from "../sim/random.ts";
import { buildGraph, type Edge, lonLat, metres, type Spot, spotOf } from "../world/roads.ts";
import { placeOn } from "../world/router.ts";
import { buildReal } from "./build.ts";
import { idsIn, writer } from "./live.ts";
import type { Live } from "./questions.ts";
import { Real } from "./real.ts";

/**
 * Asks the real Valhalla the routing questions of a seed:
 *   BOTTLE_VALHALLA=<folder> node src/fidelity/routing-questions.ts <seed> <folder of the questions> <work folder>
 * Adds its graph (valhalla_tiles.tar) and its answers (valhalla.jsonl) to the questions' folder.
 * It knows closures and jams as in production: whole edges, and only what is in force at the start.
 */
const [seed, folder, work] = process.argv.slice(2) as [string, string, string];
const { roads, questions } = routingQuestions(Number(seed));
const file = readFileSync(join(folder, "questions.jsonl"), "utf8");
if (file !== questions.map((q) => `${JSON.stringify(q)}\n`).join(""))
  throw new Error(`${folder} has other questions: run src/routing-questions.ts first`);

const dir = join(work, `routing-${seed}`);
mkdirSync(dir, { recursive: true });
buildReal(roads, dir);
copyFileSync(join(dir, "valhalla_tiles.tar"), join(folder, "valhalla_tiles.tar"));
// "no ferries" and "no tolls" are orders here, not wishes
const config = JSON.parse(readFileSync(join(dir, "valhalla.json"), "utf8"));
config.service_limits.allow_hard_exclusions = true;
writeFileSync(join(dir, "valhalla.json"), JSON.stringify(config, null, 1));

const graph = buildGraph(roads, new Random(seed), 0);
const mapped = mapOf(roads, graph.edges);
const real = await Real.start(dir);
const ids = await idsIn(real, { edges: graph.edges.filter((e) => e.car) });
const byId = new Map([...ids].map(([key, id]) => [id, graph.byKey.get(key) as Edge]));
const live = writer(join(dir, "traffic.tar"), join(dir, "valhalla_tiles.tar"), ids);

/** The speeds of the edges a change touches while the car leaves. */
function speedsAt({ question: { changes, leaves } }: RoutingQuestion): Live {
  const speeds: Live = {};
  for (const c of changes) {
    if (c.since > leaves || c.until <= leaves) continue;
    for (const [edge, share] of mapped.shares)
      if (isOn(c, { edge, share })) speeds[edge.key] = c.kph;
  }
  return speeds;
}

interface Used {
  edge: Edge;
  /** From where to where on its way. */
  share: [number, number];
}
const directionOf = (edge: Edge): Direction => (edge.forward ? "forward" : "backward");
const isOn = (c: WrittenChange, { edge, share: [a, b] }: Used) =>
  c.way === edge.way.id &&
  c.direction === directionOf(edge) &&
  c.from < Math.max(a, b) - 1e-3 &&
  c.to > Math.min(a, b) + 1e-3;

/** The rules of the country and of the question that a way breaks, at the truth's speeds. */
function broken(q: RoutingQuestion, used: Used[]): string[] {
  const found: string[] = [];
  // way by way: its last edge
  const lasts = used.map((u) => u.edge).filter((e, i, all) => e.way !== all[i + 1]?.way);
  const ways = lasts.map((e) => e.way);
  for (const { id, rule, from, via, to } of roads.restrictions ?? []) {
    const run = [from, ...("ways" in via ? via.ways : [])];
    lasts.forEach((first, i) => {
      const next = ways[i + run.length];
      if (!next || !run.every((way, k) => ways[i + k]?.id === way)) return;
      if ("node" in via && first.to !== via.node) return;
      if ((next.id === to) === rule.startsWith("no"))
        found.push(`${rule} ${id} over ${"node" in via ? "a node" : "ways"}`);
    });
  }
  const zones = ways.map((w) => !!w.private || !!w.destination);
  const [first, last] = [zones.indexOf(false), zones.lastIndexOf(false)];
  if (first >= 0 && zones.slice(first, last).includes(true)) found.push("through traffic");
  if (used.some((u, i) => used[i + 1]?.edge === u.edge.opposite)) found.push("turns round");
  for (const { use, toll } of ways)
    if (q.question.exclude.includes(toll ? "toll" : (use as "ferry"))) found.push("excluded");
  let at = Date.parse(q.question.leaves);
  for (const u of used) {
    const closed = q.question.changes.filter((c) => c.kph === 0 && isOn(c, u));
    if (closed.some((c) => Date.parse(c.since) <= at && at < Date.parse(c.until)))
      found.push("closed");
    at += secondsOver(u) * 1000;
  }
  return [...new Set(found)];
}
const secondsOver = ({ edge, share: [a, b] }: Used) => {
  const [begins, ends] = mapped.shares.get(edge) as [number, number];
  const metres = (edge.lengthM * (b - a)) / (ends - begins);
  return (metres * 3.6) / (mapped.kph.get(edge.way) as number);
};

/** As near to "the fastest" as it gets. */
const costing = (exclude: string[]) => ({
  costing: "auto",
  costing_options: {
    auto: {
      ...{ use_tolls: 1, use_highways: 1, use_ferry: 1, ferry_cost: 0, maneuver_penalty: 0 },
      speed_types: ["freeflow", "constrained", "predicted", "current"],
      exclude_tolls: exclude.includes("toll"),
      exclude_ferries: exclude.includes("ferry"),
    },
  },
  date_time: { type: 0 },
  directions_type: "none",
});

/** What the true way costs by Valhalla's reckoning, with closures and jams as it knows them. */
async function costOf(q: RoutingQuestion, { ways }: Exclude<Answer, "no route">) {
  const line = ways.flatMap(({ way: id, direction, from, to }) => {
    const { shape } = lineOf.get(id) as { shape: Spot[] };
    const at = [from, ...insides(shape).filter((x) => x > from && x < to), to];
    const spots = at.map((x) => placeOn(shape, x));
    return direction === "forward" ? spots : spots.reverse();
  });
  live(speedsAt(q));
  const { body } = await real.ask("/trace_route", {
    encoded_polyline: encodePolyline(line.map(lonLat), 6),
    shape_match: "walk_or_snap",
    ...costing(q.question.exclude),
  });
  return body?.trip ? Math.round(body.trip.summary.cost) : undefined;
}
/** A whole way as one line, by its id. */
const lineOf = new Map(
  roads.ways.map((way) => [way.id, { shape: way.nodes.map((n) => roads.nodes[n] as Spot) }]),
);
/** Where a line's inner points lie, as shares of its length. */
function insides(shape: Spot[]): number[] {
  let far = 0;
  const all = shape.map((p, i) => {
    far += i ? metres(shape[i - 1] as Spot, p) : 0;
    return far;
  });
  return all.slice(1, -1).map((x) => x / far);
}

/** Why Valhalla's way is another one. */
function whyNot(q: RoutingQuestion, got: Got, truthsCost?: number): string {
  const { value } = q.truth;
  if (value === "no route") return "no route: its own begins or ends elsewhere";
  const { breaks = [], cost = 0 } = got;
  if (got.status !== 200) return `it finds no route: ${got.error}`;
  if (breaks.includes("closed")) return "a closure that begins later: it knows only today's state";
  if (breaks.includes("turns round")) return "it turns round in a dead end, also a private one";
  if (breaks.includes("through traffic")) return "through traffic costs it time, isn't forbidden";
  if (breaks.length) return `it breaks ${breaks}`;
  const speeds = speedsAt(q);
  const closed = value.ways.some((w) =>
    [...mapped.shares].some(
      ([edge, share]) =>
        speeds[edge.key] === 0 && isOn({ ...w, kph: 0, since: "", until: "" }, { edge, share }),
    ),
  );
  if (closed) return "closed for it: whole edges, and until the end";
  if (q.question.changes.some((c) => c.kph))
    return "a jam counts less for it the later the car gets there";
  if (truthsCost && truthsCost >= cost) return "turns cost it time, not the truth";
  return "by its own costs the true way is better, but it didn't find it";
}

async function ask(q: RoutingQuestion) {
  const { from, to, exclude } = q.question;
  live(speedsAt(q));
  const { status, body } = await real.ask("/route", {
    locations: [from, to].map(({ lon, lat }) => ({ lon, lat, type: "break" })),
    ...costing(exclude),
  });
  if (status !== 200) return { status, error: body?.message as string };
  const { shape } = body.trip.legs[0];
  const line = decodePolyline(shape, 6).map(spotOf);
  const off = [line[0], line.at(-1)].map((spot, i) => {
    const { lon, lat } = [from, to][i] as typeof from;
    return Math.round(metres(spot as never, spotOf([lon, lat])));
  });
  live({}); // (it can't follow a line that begins on a closed road)
  const { body: traced } = await real.ask("/trace_attributes", {
    encoded_polyline: shape,
    shape_match: "walk_or_snap",
    costing: "auto",
    filters: { attributes: ["edge.id", "edge.length"], action: "include" },
  });
  const used = (traced.edges as Array<{ id: number }>).map(({ id }): Used => {
    const edge = byId.get(id) as Edge;
    return { edge, share: [...(mapped.shares.get(edge) as [number, number])] };
  });
  const [first, last] = [used[0] as Used, used.at(-1) as Used];
  if (first.edge.way.id === from.way) first.share[0] = from.share;
  if (last.edge.way.id === to.way) last.share[1] = to.share;
  const seconds = used.reduce((sum, u) => sum + secondsOver(u), 0);
  return {
    status,
    valhallaS: Math.round(body.trip.summary.time),
    cost: Math.round(body.trip.summary.cost),
    /** What its way takes at the truth's speeds, without jams. */
    atTruthsSpeedsS: Math.round(seconds * 10) / 10,
    /** Metres from the question's ends to its own. */
    off,
    breaks: broken(q, used),
    used,
  };
}

const named = (ways: Array<{ way: number; direction: Direction }>) =>
  ways
    .map((w) => `${w.way}${w.direction === "forward" ? "+" : "-"}`)
    .filter((w, i, all) => w !== all[i - 1])
    .join(" ");

type Got = Omit<Awaited<ReturnType<typeof ask>>, "used">;

const lines: string[] = [];
const reasons = new Map<string, number>();
const table = new Map<string, { same: number; other: number }>();
for (const q of questions) {
  const { used, ...got } = await ask(q);
  const { value } = q.truth;
  const truth = value === "no route" ? value : named(value.ways);
  const valhalla = used
    ? named(used.map(({ edge }) => ({ way: edge.way.id, direction: directionOf(edge) })))
    : "no route";
  const same = truth === valhalla;
  const truthS = value === "no route" ? undefined : value.seconds;
  const jam = q.question.changes.some((c) => c.kph);
  // it would prove the truth wrong
  if (
    !same &&
    used &&
    truthS &&
    !jam &&
    !got.breaks?.length &&
    (got.atTruthsSpeedsS ?? 0) < truthS - 1
  )
    throw new Error(`${q.id}: ${valhalla} is faster`);
  const truthsCost = same || value === "no route" ? undefined : await costOf(q, value);
  const why = same ? undefined : whyNot(q, got, truthsCost);
  const row = table.get(q.kind) ?? { same: 0, other: 0 };
  row[same ? "same" : "other"]++;
  table.set(q.kind, row);
  // (without the restrictions' ids)
  const reason = why?.replace(/ \d+/g, "");
  if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const line = { id: q.id, same, why, truthS, ...got, truthsCost, truth, valhalla };
  lines.push(`${JSON.stringify(line)}\n`);
}
real.stop();
writeFileSync(join(folder, "valhalla.jsonl"), lines.join(""));
for (const [kind, { same, other }] of table) console.log(`${same}/${same + other} ${kind}`);
for (const [reason, n] of reasons) console.log(`${n} × ${reason}`);
