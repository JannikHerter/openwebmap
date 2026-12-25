// The serving load test: routes, transit plans, departures, searches, map tiles and the traffic
// service's road matching at the same time against the whole stack, with the latencies, errors and
// each container's memory, disk reads and OOM kills (docs/development.md#serving-load-test).
// run.sh starts the stack and calls this.
//
//   node scripts/bench/stack/load.ts build --countries "de nl"|all --time <ISO> --out set.json
//       [--tile-file data/tiles/basemap.pmtiles] [--seed 1] [--trips 400]
//       the requests, drawn from a seed. Needs the running stack: lanes and matching follow the
//       shape of a real route, and the searches type what a reverse lookup finds
//   node scripts/bench/stack/load.ts pass --set set.json --label "cold" --out results.jsonl
//       the first requests of every stream once, one at a time per stream, all streams at once
//   node scripts/bench/stack/load.ts rate --set … --label … --out … --factor 10 --seconds 120
//       arrivals at a multiple of production's busiest minute (requests.ts PER_MINUTE), whether
//       or not the earlier ones are answered. Goes on in the set where the last run stopped
//   node scripts/bench/stack/load.ts report --out results.jsonl [--before results.jsonl]
//       Markdown; with --before what the same requests took in another run
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type BenchRequest,
  buildFollowUps,
  carRoute,
  carTrip,
  decodePolyline,
  type LngLat,
  offset,
  pickCity,
  rng,
  stretch,
  trafficMatch,
} from "../valhalla-requests.ts";
import { watch } from "./cgroups.ts";
import { citiesOf } from "./places.ts";
import { compare, type PhaseResult, report, type Summary, summarize } from "./report.ts";
import {
  type Arrival,
  board,
  type Call,
  longCarTrip,
  otherRoutes,
  PER_MINUTE,
  plan,
  reverse,
  routeCall,
  type Stream,
  schedule,
  tile,
  typedText,
  typing,
} from "./requests.ts";

const { positionals, values: opts } = parseArgs({
  allowPositionals: true,
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8080" },
    valhalla: { type: "string", default: "http://127.0.0.1:8002" },
    countries: { type: "string", default: "all" },
    time: { type: "string" },
    out: { type: "string" },
    set: { type: "string" },
    label: { type: "string", default: "" },
    seed: { type: "string", default: "1" },
    trips: { type: "string", default: "400" },
    factor: { type: "string", default: "1" },
    /** (trial) connection searches and departure boards: so many times the usual ones */
    plans: { type: "string", default: "1" },
    /** (trial) next to it so many requests of --set-always without a pause, one after another each */
    always: { type: "string", default: "0" },
    "set-always": { type: "string" },
    /** (trial) every single answer, one line of JSON each */
    raw: { type: "string" },
    seconds: { type: "string", default: "120" },
    "tile-file": { type: "string" },
    before: { type: "string" },
    /** streams whose service isn't there, "plan board" */
    without: { type: "string", default: "" },
  },
});

type RequestSet = Record<Stream, Arrival[]>;

/** The web app gives a long search 45 s (docs/hosting.md#router-queue). */
const TIMEOUT_MS = 45_000;
/** How many of each stream a pass sends: enough for a p95, few enough for some minutes. */
const PASS: Record<Stream, number> = {
  route: 300,
  match: 100,
  plan: 60,
  board: 40,
  search: 200,
  tile: 200,
};
/**
 * More unanswered arrivals of one stream than this: its next ones count as failed instead of
 * piling up. Per stream, so that one overloaded service doesn't fail the others' requests.
 */
const MAX_WAITING = 300;

async function send(call: Call): Promise<{ error?: string; answer?: string; json?: unknown }> {
  try {
    const res = await fetch((call.direct ? opts.valhalla : opts.gateway) + call.path, {
      method: call.body ? "POST" : "GET",
      headers: { ...(call.body ? { "content-type": "application/json" } : {}), ...call.headers },
      ...(call.body ? { body: JSON.stringify(call.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 206) {
      await res.arrayBuffer();
      return {};
    }
    const text = await res.text();
    if (!res.ok) return { error: `HTTP ${res.status}`, answer: text.slice(0, 500) };
    return { json: JSON.parse(text) };
  } catch (e) {
    return { error: (e as Error).name === "TimeoutError" ? "timeout" : "no answer" };
  }
}

/** Runs `job` for every item, `n` at a time, and keeps their order. */
async function parallel<T, R>(items: T[], n: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await job(items[i] as T);
      }
    }),
  );
  return out;
}

function shuffled<T>(items: T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Of 100 requests of the stream "route": per action as in production's log of 2026-12-23 (1,608
 * routes, 446 lanes, as many speed limits, 22 isochrones, 22 matrices), the routes among each
 * other as in valhalla-requests.ts' MIX, plus one across several countries.
 */
const ROUTE_SHARE: Record<string, number> = {
  car: 25,
  again: 13,
  long: 1,
  bike: 13,
  walk: 11,
  lanes: 17,
  "speed limits": 17,
  isochrone: 1,
  matrix: 1,
};

async function build() {
  if (!opts.time || !opts.out) throw new Error("--time and --out needed");
  const cities = citiesOf(opts.countries);
  const seed = Number(opts.seed);
  const nTrips = Number(opts.trips);
  const indices = Array.from({ length: nTrips }, (_, i) => i);
  // every trip has a generator of its own: one that finds no route doesn't move the others
  const pools: Record<string, Arrival[]> = {};
  const match: Arrival[] = [];
  const add = (name: string, a: Arrival) => {
    pools[name] = [...(pools[name] ?? []), a];
  };
  let noRoute = 0;
  const trips = await parallel(indices, 6, async (i) => {
    const rand = rng(seed * 1_000_003 + i);
    const long = i % 25 === 24 ? longCarTrip(rand, cities) : undefined;
    const trip = long ?? carTrip(rand, cities);
    const req = carRoute(trip);
    const { json } = await send(routeCall(req, trip).calls[0] as Call);
    const legs = (json as { trip?: { legs?: Array<{ shape: string }> } })?.trip?.legs;
    if (!legs) return { trip, long };
    const shape: LngLat[] = legs.flatMap((l) => decodePolyline(l.shape));
    const follow = buildFollowUps(trip, shape, rand);
    // more road stretches than the other requests: 10× sends 5,300 in two minutes, and repeated
    // ones would come from the page cache
    if (follow.length) for (let n = 1; n < 15; n++) follow.push(trafficMatch(stretch(shape, rand)));
    return { trip, long, req, follow };
  });
  for (const t of trips) {
    if (!t.req) {
      noRoute++;
      continue;
    }
    add(t.long ? "long" : "car", routeCall(t.req, t.trip));
    const one = (kind: BenchRequest["kind"]) => t.follow.filter((f) => f.kind === kind);
    if (!t.long) for (const f of one("car-exclude")) add("again", routeCall(f, t.trip));
    for (const f of one("trace-attributes").slice(0, 3)) add("speed limits", routeCall(f));
    for (const f of one("trace-lanes").slice(0, 3)) add("lanes", routeCall(f));
    for (const f of one("traffic-match")) match.push(routeCall(f));
  }
  const rand = rng(seed);
  const others = indices.flatMap(() => otherRoutes(rand, cities));
  // (a point in a lake or on an island without a path: not a failure of the server's)
  const answered = await parallel(others, 6, async (a) => !(await send(a.calls[0] as Call)).error);
  others.forEach((a, i) => {
    if (answered[i]) add(a.kind, a);
  });
  const total = Math.min(
    ...Object.entries(ROUTE_SHARE).map(([k, share]) =>
      k === "long" ? Number.POSITIVE_INFINITY : ((pools[k]?.length ?? 0) / share) * 100,
    ),
  );
  const route = Object.entries(ROUTE_SHARE).flatMap(([k, share]) =>
    (pools[k] ?? []).slice(0, Math.round((total * share) / 100)),
  );

  const spots = indices.map(() =>
    offset(pickCity(rand, undefined, cities)?.at ?? [0, 0], 0, 5_000, rand),
  );
  const typed = await parallel(opts.without.includes("search") ? [] : spots, 6, async (at) => {
    const { json } = await send(reverse(at).calls[0] as Call);
    const p = (json as { features?: Array<{ properties: object }> })?.features?.[0]?.properties;
    const text = p && typedText(p);
    return text ? typing(text, at) : [];
  });
  const tileBytes = opts["tile-file"] ? statSync(opts["tile-file"]).size : 0;
  const set: RequestSet = {
    route: shuffled(route, rand),
    match: shuffled(match, rand),
    plan: indices.map(() => plan(rand, cities, opts.time as string)),
    board: indices.map(() => board(rand, cities, opts.time as string)),
    search: typed.flatMap((rounds, i) =>
      i % 4 ? rounds : [...rounds, reverse(spots[i] as LngLat)],
    ),
    tile: tileBytes ? Array.from({ length: 4000 }, () => tile(rand, tileBytes)) : [],
  };
  for (const s of opts.without.split(" ").filter(Boolean)) set[s as Stream] = [];
  writeFileSync(opts.out, JSON.stringify(set));
  const sizes = Object.entries(set).map(([k, v]) => `${k} ${v.length}`);
  console.log(
    `${opts.countries}: ${sizes.join(", ")}; ${noRoute} of ${nTrips} car trips without a route`,
  );
  const empty = (["route", "match", "plan", "search"] as const).filter(
    (s) => !set[s].length && !opts.without.includes(s),
  );
  if (empty.length) throw new Error(`no requests for: ${empty.join(", ")}`);
}

/** Where the next rate phase goes on in each stream, kept next to the set. */
function readPosition(file: string): Record<Stream, number> {
  try {
    return JSON.parse(readFileSync(`${file}.position`, "utf8"));
  } catch {
    return { ...PASS };
  }
}

async function phase(mode: "pass" | "rate") {
  if (!opts.set || !opts.out) throw new Error("--set and --out needed");
  const set = JSON.parse(readFileSync(opts.set, "utf8")) as RequestSet;
  // (a set of an earlier run may ask services that aren't there now)
  const streams = (Object.keys(set) as Stream[]).filter(
    (s) => set[s].length && !opts.without.split(" ").includes(s),
  );
  const answers: PhaseResult["answers"] = [];
  const errors: Record<string, number> = {};
  let empty = 0;
  const waiting: Partial<Record<Stream, number>> = {};
  // `since`: when it should have started, so that waiting behind a busy test counts as latency
  const raw: string[] = [];
  const run = async (a: Arrival, since: number, name?: string) => {
    waiting[a.stream] = (waiting[a.stream] ?? 0) + 1;
    const results = await Promise.all(a.calls.map(send));
    waiting[a.stream] = (waiting[a.stream] ?? 1) - 1;
    const error = results.find((r) => r.error)?.error;
    // (trial) which request it was: the services' logs don't say
    results.forEach((r, i) => {
      if (!r.error) return;
      const failed = { at: new Date().toISOString(), phase: opts.label, error: r.error };
      const line = JSON.stringify({ ...failed, answer: r.answer, call: a.calls[i] });
      appendFileSync(`${opts.out}.failed`, `${line}\n`);
    });
    if (error) errors[`${a.kind}: ${error}`] = (errors[`${a.kind}: ${error}`] ?? 0) + 1;
    const found = results[0]?.json as { itineraries?: unknown[] } | undefined;
    if (a.stream === "plan" && found && !found.itineraries?.length) empty++;
    const kind = name ?? a.kind;
    const ms = performance.now() - since;
    answers.push({ kind, ms, ok: !error });
    if (opts.raw) {
      const at = Math.round(since - start);
      const line = { phase: opts.label, kind, name: a.name, at, ms: Number(ms.toFixed(2)) };
      raw.push(JSON.stringify(error ? { ...line, error } : line));
    }
  };
  const cpu = process.cpuUsage();
  const stop = watch();
  const start = performance.now();
  const startedAt = new Date().toISOString();
  if (mode === "pass") {
    await Promise.all(
      streams.map(async (s) => {
        for (const a of set[s].slice(0, PASS[s])) await run(a, performance.now());
      }),
    );
  } else {
    const position = readPosition(opts.set);
    const plan = schedule(
      rng(Number(opts.seed)),
      Object.fromEntries(
        streams.map((s) => [
          s,
          PER_MINUTE[s] * (s === "plan" || s === "board" ? Number(opts.plans) : 1),
        ]),
      ),
      Number(opts.factor),
      Number(opts.seconds),
    );
    const running: Array<Promise<void>> = [];
    const always: Arrival[] = opts["set-always"]
      ? JSON.parse(readFileSync(opts["set-always"], "utf8"))
      : [];
    const end = start + Number(opts.seconds) * 1000;
    for (let w = 0; w < Number(opts.always); w++) {
      const worker = async () => {
        // (each has a share of the list to itself)
        for (let i = w; performance.now() < end; i += Number(opts.always))
          await run(always[i % always.length] as Arrival, performance.now(), "always running");
      };
      running.push(worker());
    }
    for (const { at, stream } of plan) {
      const wait = start + at - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const list = set[stream];
      const a = list[position[stream]++ % list.length] as Arrival;
      if ((waiting[stream] ?? 0) >= MAX_WAITING) {
        errors[`${a.kind}: not sent`] = (errors[`${a.kind}: not sent`] ?? 0) + 1;
        answers.push({ kind: a.kind, ms: TIMEOUT_MS, ok: false });
      } else running.push(run(a, start + at));
    }
    await Promise.all(running);
    writeFileSync(`${opts.set}.position`, JSON.stringify(position));
  }
  const seconds = (performance.now() - start) / 1000;
  if (opts.raw) appendFileSync(opts.raw, `${raw.join("\n")}\n`);
  const usage = stop();
  const used = process.cpuUsage(cpu);
  const result = summarize({
    label: opts.label,
    startedAt,
    seconds,
    answers,
    errors,
    emptyPlans: empty,
    usage,
    generatorCpuS: (used.user + used.system) / 1e6,
  });
  appendFileSync(opts.out, `${JSON.stringify(result)}\n`);
  console.log(report([result]));
}

const readPhases = (file: string): Summary[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const command = positionals[0];
if (command === "build") await build();
else if (command === "pass" || command === "rate") await phase(command);
else if (command === "report") {
  const phases = readPhases(opts.out ?? "");
  if (opts.before) console.log(`${compare(readPhases(opts.before), phases)}\n`);
  console.log(report(phases));
} else throw new Error("build, pass, rate or report");
