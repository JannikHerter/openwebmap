// Valhalla benchmark: the request mix of the web app, the traffic and the transit service
// against one Valhalla, with throughput, latency per request kind and the process's memory
// (docs/hosting.md#valhalla-memory).
//
//   node scripts/bench/valhalla.ts requests --url http://localhost:8002 --out data/bench/valhalla-requests.jsonl
//       builds the request set (seeded): car routes with live speeds and alternates, their
//       follow-ups (reroute with an excluded spot, trace_attributes, trace_route lanes, the
//       traffic service's map matching, height), bike and walking routes with elevation,
//       isochrones, the transit service's trees, matrices and walks. Keeps only requests
//       Valhalla answers with 200. With --traffic-cache data/traffic/match-cache.sqlite (a
//       copy: the service writes the original) the traffic service's matches are the real
//       feeds' stretches.
//       --countries all (or e.g. --countries at,ch,li) samples around the coverage probes
//       with equal weight. Includes a checked car route in every selected country. Without
//       the flag, reproduce the original four-country sample.
//   node scripts/bench/valhalla.ts capitals --url http://localhost:8002 --countries all --costing auto
//       one request in each direction per pair, including failures, on a private graph.
//       Writes JSON lines to stdout or --out. Run again with --costing truck or motorcycle.
//       A large road / direct ratio invites a check for a missing country along the way.
//   node scripts/bench/valhalla.ts run --url http://localhost:8012 --requests <file> \
//       [--clients 1,4,8] [--seconds 120] [--warmup] [--container <name>] [--label <text>] [--out <file.jsonl>]
//       closed loop: each client sends the next request when the last one answered. One line
//       of JSON per client count (throughput, p50/p95/p99 overall and per kind, memory after).
//   node scripts/bench/valhalla.ts soak --url … --requests <file> --hours 6 --container <name> --out <file.jsonl>
//       hours of load in 10-minute cycles (2 min with 8 clients, 3 min with 2, 5 min idle),
//       memory and the last minute's latencies once a minute: long enough for khugepaged.
//   node scripts/bench/valhalla.ts memory --container <name>   (or --pid <n>)
//   node scripts/bench/valhalla.ts report --dir <valhalla-compare.sh out-dir>   (Markdown tables)
//
// scripts/bench/valhalla-variant.sh starts a second Valhalla for a variant (allocator settings).
// Run a comparison on a quiet machine: on a busy one the latencies measure the other jobs.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { type Memory, readMemory } from "./valhalla-memory.ts";
import {
  type BenchRequest,
  balance,
  bikeRoute,
  buildFollowUps,
  carRoute,
  carTrip,
  decodePolyline,
  distanceM,
  isochrone,
  type Kind,
  type LngLat,
  MIX,
  percentile,
  rng,
  trafficMatch,
  transitMatrix,
  transitTree,
  transitWalk,
  walkRoute,
} from "./valhalla-requests.ts";

const { positionals, values: opts } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string", default: "http://localhost:8002" },
    requests: { type: "string", default: "data/bench/valhalla-requests.jsonl" },
    out: { type: "string" },
    seed: { type: "string", default: "1" },
    total: { type: "string", default: "600" },
    countries: { type: "string" },
    costing: { type: "string", default: "auto" },
    clients: { type: "string", default: "1,4,8" },
    seconds: { type: "string", default: "120" },
    hours: { type: "string", default: "6" },
    warmup: { type: "boolean", default: false },
    container: { type: "string" },
    pid: { type: "string" },
    label: { type: "string", default: "" },
    "traffic-cache": { type: "string" },
    dir: { type: "string" },
  },
});

const url = opts.url.replace(/\/$/, "");
const target = opts.pid ? `pid:${opts.pid}` : opts.container;

interface Result {
  kind: Kind;
  ms: number;
  status: number;
}

async function send(req: BenchRequest): Promise<Result> {
  const t0 = performance.now();
  let status = 0;
  try {
    const res = await fetch(`${url}/${req.action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req.body),
    });
    status = res.status;
    await res.arrayBuffer();
  } catch {
    status = 0;
  }
  return { kind: req.kind, ms: performance.now() - t0, status };
}

async function sendJson(req: BenchRequest): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${url}/${req.action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req.body),
  });
  return { status: res.status, json: await res.json().catch(() => undefined) };
}

function memory(): Memory | undefined {
  if (!target) return undefined;
  try {
    return readMemory(target);
  } catch (e) {
    console.error(`memory: ${(e as Error).message.split("\n")[0]}`);
    return undefined;
  }
}

/** Runs `clients` closed-loop clients over `reqs` until `stop()`; returns every answer. */
async function load(
  reqs: BenchRequest[],
  clients: number,
  stop: () => boolean,
  once = false,
  sink?: (r: Result) => void,
) {
  const results: Result[] = [];
  let next = 0;
  const worker = async (c: number) => {
    // each client walks the list from its own offset, so the clients don't send the same
    // request at the same moment
    let i = Math.floor((c * reqs.length) / clients);
    while (!stop()) {
      if (once) {
        if (next >= reqs.length) return;
        i = next++;
      }
      const req = reqs[i % reqs.length];
      i++;
      if (!req) continue;
      const r = await send(req);
      if (sink) sink(r);
      else results.push(r);
    }
  };
  await Promise.all(Array.from({ length: clients }, (_, c) => worker(c)));
  return results;
}

function summary(results: Result[], seconds: number) {
  const ok = results.filter((r) => r.status === 200);
  const stats = (rs: Result[]) => ({
    n: rs.length,
    p50: Math.round(
      percentile(
        rs.map((r) => r.ms),
        50,
      ),
    ),
    p95: Math.round(
      percentile(
        rs.map((r) => r.ms),
        95,
      ),
    ),
    p99: Math.round(
      percentile(
        rs.map((r) => r.ms),
        99,
      ),
    ),
  });
  const kinds: Record<string, ReturnType<typeof stats>> = {};
  for (const kind of [...new Set(ok.map((r) => r.kind))].sort()) {
    kinds[kind] = stats(ok.filter((r) => r.kind === kind));
  }
  return {
    requests: results.length,
    errors: results.length - ok.length,
    perSecond: Math.round((ok.length / seconds) * 10) / 10,
    ...stats(ok),
    kinds,
  };
}

function write(line: Record<string, unknown>) {
  if (!opts.out) return;
  mkdirSync(dirname(opts.out), { recursive: true });
  appendFileSync(opts.out, `${JSON.stringify(line)}\n`);
}

function readRequests(): BenchRequest[] {
  return readFileSync(opts.requests, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as BenchRequest);
}

/**
 * Matched shapes from the traffic service's cache (data/traffic/match-cache.sqlite, built
 * from the public feeds): the 5 longest, then a seeded sample.
 */
function trafficShapes(path: string, n: number, rand: () => number): LngLat[][] {
  const db = new DatabaseSync(path, { readOnly: true });
  const rows = db.prepare("SELECT result FROM matches WHERE result IS NOT NULL").all() as Array<{
    result: string;
  }>;
  db.close();
  const shapes = rows
    .map((r) => (JSON.parse(r.result) as { shape?: LngLat[]; lengthM?: number } | null) ?? {})
    .filter((m): m is { shape: LngLat[]; lengthM: number } => (m.shape?.length ?? 0) >= 2)
    .map((m) => ({ shape: m.shape, lengthM: m.lengthM ?? 0 }));
  const longest = [...shapes].sort((a, b) => b.lengthM - a.lengthM).slice(0, 5);
  const sample = Array.from({ length: Math.max(0, n - 5) }, () => {
    return shapes[Math.floor(rand() * shapes.length)];
  });
  return [...longest, ...sample].flatMap((m) => (m ? [m.shape] : []));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function regionTrips(countries: string): Array<{ name: string; at: LngLat; end: LngLat }> {
  return JSON.parse(
    execFileSync(
      "python3",
      ["-I", resolve(import.meta.dirname, "../data/check-coverage.py"), "--trips", countries],
      { encoding: "utf8" },
    ),
  );
}

async function capitals() {
  const { costing } = opts;
  if (!["auto", "truck", "motorcycle"].includes(costing))
    throw new Error("--costing must be auto, truck or motorcycle");
  const trips = regionTrips(opts.countries ?? "all");
  if (trips.length < 2) throw new Error("Select at least two countries");
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, "", { flag: "wx" });
  }
  let failed = 0;
  let long = 0;
  for (const from of trips) {
    for (const to of trips) {
      if (from === to) continue;
      const { locations, directions_options } = carRoute([from.at, to.at]).body;
      const directKm = distanceM(from.at, to.at) / 1000;
      const pair = { from: from.name, to: to.name, costing, directKm };
      const body = {
        locations,
        directions_options,
        costing,
        elevation_interval: 100,
        ...(costing === "auto" && {
          date_time: { type: 1, value: "2026-12-09T08:30" },
          costing_options: {
            auto: { speed_types: ["freeflow", "constrained", "predicted", "current"] },
          },
        }),
      };
      const { status, json } = await sendJson({ action: "route", kind: "car", body });
      const result = json as
        | {
            error_code?: number;
            trip?: {
              status: number;
              summary: { length: number; time: number };
              legs: Array<{ shape: string; elevation: number[] }>;
            };
          }
        | undefined;
      const trip = result?.trip;
      const leg = trip?.legs?.[0];
      const shape = decodePolyline(leg?.shape ?? "");
      const start = shape[0];
      const end = shape.at(-1);
      const roadKm = trip?.summary?.length;
      const ratio = roadKm && directKm > 0 ? roadKm / directKm : undefined;
      const ok = Boolean(
        status === 200 &&
          trip?.status === 0 &&
          roadKm &&
          roadKm > 0 &&
          start &&
          end &&
          distanceM(start, from.at) <= 600 &&
          distanceM(end, to.at) <= 600 &&
          leg?.elevation?.length &&
          leg.elevation.every((h) => Number.isFinite(h) && h >= -500 && h <= 9000),
      );
      if (!ok) failed++;
      if (ok && ratio && ratio >= 2) long++;
      const line = JSON.stringify({
        ...pair,
        status,
        ok,
        error: result?.error_code,
        roadKm,
        ratio,
        seconds: trip?.summary?.time,
      });
      if (opts.out) appendFileSync(opts.out, `${line}\n`);
      else console.log(line);
    }
  }
  console.error(
    `${trips.length * (trips.length - 1)} trips, ${failed} failed, ${long} at least twice the direct distance`,
  );
  if (failed) process.exitCode = 1;
}

async function buildRequests() {
  const rand = rng(Number(opts.seed));
  const total = Number(opts.total);
  const probes: BenchRequest[] = [];
  let cities: Array<{ name: string; at: LngLat; weight: number }> | undefined;
  if (opts.countries !== undefined) {
    const trips = regionTrips(opts.countries);
    if (!Number.isSafeInteger(total) || Math.round(total * MIX.car) < trips.length)
      throw new Error("Increase --total to include a car trip in each selected country");
    cities = trips.map(({ name, at }) => ({ name, at, weight: 1 }));
    // The usual random sample drops failed requests. Never silently omit
    // an entire country because the graph is missing or out of date.
    for (const { name, at, end } of trips) {
      const req = carRoute([at, end]);
      const { status, json } = await sendJson(req);
      // Valhalla can still return 200 by snapping to distant streets.
      const shape = decodePolyline(
        (json as { trip?: { legs?: Array<{ shape: string }> } })?.trip?.legs?.[0]?.shape ?? "",
      );
      const first = shape[0];
      const last = shape.at(-1);
      if (
        status !== 200 ||
        !first ||
        !last ||
        distanceM(at, first) > 600 ||
        distanceM(end, last) > 600
      )
        throw new Error(`No route through ${name} (HTTP ${status})`);
      probes.push(req);
    }
    console.log("Verified routes through", cities.map((c) => c.name).join(", "));
  }
  const pool: BenchRequest[] = [];
  const count = (k: Kind) => pool.filter((r) => r.kind === k).length;
  // car trips until there are enough of every follow-up kind
  let tries = 0;
  while (
    (count("car") < total * 0.3 ||
      (!opts["traffic-cache"] && count("traffic-match") < total * 0.25)) &&
    tries < total * 3
  ) {
    tries++;
    const trip = carTrip(rand, cities);
    const req = carRoute(trip);
    const { status, json } = await sendJson(req);
    const legs = (json as { trip?: { legs?: Array<{ shape: string }> } } | undefined)?.trip?.legs;
    if (status !== 200 || !legs) continue;
    pool.push(req);
    const shape: LngLat[] = legs.flatMap((l) => decodePolyline(l.shape));
    pool.push(...buildFollowUps(trip, shape, rand));
    if (tries % 25 === 0) process.stderr.write(`  ${tries} car trips, ${pool.length} requests\n`);
  }
  for (let i = 0; i < total * 0.3; i++) {
    pool.push(
      bikeRoute(rand, cities),
      walkRoute(rand, cities),
      isochrone(rand, cities),
      transitTree(rand, false, cities),
    );
    pool.push(
      transitTree(rand, true, cities),
      transitMatrix(rand, cities),
      transitWalk(rand, cities),
    );
  }
  if (opts["traffic-cache"]) {
    // the real feeds' stretches instead of pieces of car routes: the longest few (a restart
    // matches them all) and a seeded sample of the rest
    const fromRoutes = pool.filter((r) => r.kind !== "traffic-match");
    pool.length = 0;
    pool.push(
      ...trafficShapes(opts["traffic-cache"], Math.round(total * 0.25), rand).map(trafficMatch),
    );
    pool.push(...fromRoutes);
  }
  // keep only what Valhalla answers (a random point in a lake, a walk over 4 km on a ferry)
  // balance takes the first requests of each kind, then shuffles them.
  const kept: BenchRequest[] = [...probes];
  for (const req of pool) {
    if (req.kind === "car") kept.push(req);
    else if ((await send(req)).status === 200) kept.push(req);
  }
  const set = balance(kept, total, rand);
  mkdirSync(dirname(opts.out ?? opts.requests), { recursive: true });
  writeFileSync(opts.out ?? opts.requests, `${set.map((r) => JSON.stringify(r)).join("\n")}\n`);
  const byKind = Object.fromEntries(
    [...new Set(set.map((r) => r.kind))].map((k) => [k, set.filter((r) => r.kind === k).length]),
  );
  console.log(`${set.length} requests → ${opts.out ?? opts.requests}`, byKind);
}

async function run() {
  const reqs = readRequests();
  const status = await fetch(`${url}/status`).then((r) => r.json());
  console.log(`${reqs.length} requests, Valhalla ${(status as { version?: string }).version}`);
  if (opts.warmup) {
    const t0 = performance.now();
    await load(reqs, 4, () => false, true);
    console.log(`warmup: one pass in ${Math.round((performance.now() - t0) / 1000)} s`);
  }
  const seconds = Number(opts.seconds);
  for (const clients of opts.clients.split(",").map(Number)) {
    const end = Date.now() + seconds * 1000;
    const results = await load(reqs, clients, () => Date.now() >= end);
    const s = summary(results, seconds);
    const mem = memory();
    console.log(
      `${opts.label} ${clients} clients: ${s.perSecond}/s, p50 ${s.p50} ms, p95 ${s.p95} ms, p99 ${s.p99} ms, ${s.errors} errors` +
        (mem
          ? ` | anon ${mem.anonMB} MB (THP ${mem.anonHugeMB}), ${mem.heaps} heaps ${mem.heapsAnonMB} MB`
          : ""),
    );
    write({ at: new Date().toISOString(), label: opts.label, clients, seconds, ...s, memory: mem });
  }
}

async function soak() {
  const reqs = readRequests();
  const until = Date.now() + Number(opts.hours) * 3600_000;
  const t0 = Date.now();
  // 10-minute cycle: a busy spell, a quiet one, idle (when glibc trims and khugepaged collapses)
  const phases: Array<[number, number]> = [
    [8, 120],
    [2, 180],
    [0, 300],
  ];
  let window: Result[] = [];
  const sampler = setInterval(() => {
    const mem = memory();
    const s = summary(window, 60);
    window = [];
    const line = {
      at: new Date().toISOString(),
      label: opts.label,
      minutes: Math.round((Date.now() - t0) / 60_000),
      perSecond: s.perSecond,
      p50: s.p50,
      p95: s.p95,
      errors: s.errors,
      memory: mem,
    };
    write(line);
    console.log(
      `${line.minutes} min: ${s.perSecond}/s p50 ${s.p50} p95 ${s.p95}` +
        (mem ? ` | anon ${mem.anonMB} MB (THP ${mem.anonHugeMB}), ${mem.heaps} heaps` : ""),
    );
  }, 60_000);
  while (Date.now() < until) {
    for (const [clients, secs] of phases) {
      const end = Math.min(until, Date.now() + secs * 1000);
      if (clients === 0) await sleep(Math.max(0, end - Date.now()));
      else
        await load(
          reqs,
          clients,
          () => Date.now() >= end,
          false,
          (r) => window.push(r),
        );
      if (Date.now() >= until) break;
    }
  }
  clearInterval(sampler);
}

/** Markdown tables of a valhalla-compare.sh result directory (`report --dir <out-dir>`). */
function report(dir: string) {
  const lines = (file: string) =>
    readFileSync(`${dir}/${file}`, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const range = (xs: number[]) => {
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    return lo === hi ? `${lo}` : `${lo}–${hi}`;
  };
  const runs = lines("throughput.jsonl");
  const variants = [...new Set(runs.map((r) => String(r.label).replace(/ round \d+$/, "")))];
  const clients = [...new Set(runs.map((r) => Number(r.clients)))].sort((a, b) => a - b);
  console.log(
    `| Variant | ${clients.map((c) => `${c} client${c > 1 ? "s" : ""}: req/s, p50 / p95 ms`).join(" | ")} |`,
  );
  console.log(`|---|${clients.map(() => "---").join("|")}|`);
  for (const v of variants) {
    const cells = clients.map((c) => {
      const rs = runs.filter((r) => String(r.label).startsWith(`${v} round`) && r.clients === c);
      const n = (k: string) => rs.map((r) => Number(r[k]));
      return `${range(n("perSecond"))}, ${range(n("p50"))} / ${range(n("p95"))}`;
    });
    console.log(`| ${v} | ${cells.join(" | ")} |`);
  }
  const soaks = readdirSync(dir).filter((f) => /^soak-.+\.jsonl$/.test(f));
  if (!soaks.length) return;
  console.log(
    "\n| Variant | anonymous MB after 30 min / 1 h / end | max | of it huge pages at the end | heaps at the end |",
  );
  console.log("|---|---|---|---|---|");
  for (const f of soaks) {
    const ss = lines(f) as Array<{ minutes: number; memory?: Memory }>;
    const at = (min: number) => ss.find((s) => s.minutes >= min)?.memory?.anonMB ?? "–";
    const end = ss[ss.length - 1]?.memory;
    const max = Math.max(...ss.map((s) => s.memory?.anonMB ?? 0));
    const v = f.slice(5, -6);
    console.log(
      `| ${v} | ${at(30)} / ${at(60)} / ${end?.anonMB ?? "–"} | ${max} | ${end?.anonHugeMB ?? "–"} | ${end?.heaps ?? "–"} |`,
    );
  }
}

const cmd = positionals[0];
if (cmd === "requests") await buildRequests();
else if (cmd === "capitals") await capitals();
else if (cmd === "run") await run();
else if (cmd === "soak") await soak();
else if (cmd === "memory") console.log(memory());
else if (cmd === "report") report(opts.dir ?? ".");
else {
  console.error(
    "usage: valhalla.ts requests|capitals|run|soak|memory|report [options] (see the header)",
  );
  process.exit(64);
}
