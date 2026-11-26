/**
 * Latency / throughput benchmark of what the web app sends to the geocoder
 * (apps/web/src/search/photon.ts: searchPlaces, reverseGeocode, nearbyPlaces).
 *
 *   node apps/geocoder/eval/bench.ts --queries data/geocoder-eval/queries.jsonl \
 *     --engine photon=http://localhost:2322 [--engine new=http://localhost:2400] \
 *     [--clients 1,8,16] [--max-queries 300] [--duration 60] [--timeout 10000] \
 *     [--out data/geocoder-eval/bench.json]
 *
 * Typing is simulated from the set's name and address queries: a debounced round every ~2
 * characters from 3 characters on plus the full string (at most 10 rounds per query). Each round
 * sends what searchPlaces sends in parallel: the biased query (limit 8), from 3 characters the
 * unbiased one (limit 5) and the biased one with lang=default, from 5 characters the airport
 * lookup (osm_tag=aeroway:aerodrome, limit 1). After every 4th typed query a client also sends
 * one reverse geocode and one nearby lookup (the set's reverse / category_near queries).
 * Clients are closed loops (next round when the previous one is answered), each with its own
 * deterministic share of the sessions. Reports p50/p95/p99 per request type and per round, and
 * the throughput.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { mulberry32, parseArgs, percentile, type Query, queryString } from "./common.ts";

type Kind = "biased" | "global" | "native" | "airport" | "reverse" | "nearby";
const KINDS: Kind[] = ["biased", "global", "native", "airport", "reverse", "nearby"];

interface Req {
  kind: Kind;
  path: "/api" | "/reverse";
  params: Record<string, string | string[]>;
}

/** A session: the rounds of typing one query, or a single point lookup. */
type Session = { rounds: Req[][] };

const TYPED = new Set([
  "full_name",
  "popular_far",
  "name_city",
  "address",
  "multilingual",
  "typo",
  "postcode",
]);

/** Same as the app: "Köln Hbf" → "Köln Hauptbahnhof", "Utrecht CS" → "Utrecht Centraal". */
const expandAbbreviations = (query: string) =>
  query
    .replace(/\bHbf\b\.?/gi, "Hauptbahnhof")
    .replace(/\b(Bhf|Bf)\b\.?/gi, "Bahnhof")
    .replace(/\bCS\b/g, "Centraal");

/** The prefix lengths a typist's debounced rounds see: 3, 5, 7, … and the full string. */
export function roundLengths(len: number, maxRounds = 10): number[] {
  const out: number[] = [];
  for (let n = 3; n < len; n += 2) out.push(n);
  out.push(len);
  if (out.length <= maxRounds) return out;
  // evenly spaced, always with the full string
  const picked = Array.from(
    { length: maxRounds },
    (_, i) => out[Math.round((i * (out.length - 1)) / (maxRounds - 1))] as number,
  );
  return [...new Set(picked)];
}

/** The requests searchPlaces sends for one round. */
export function roundRequests(typed: string, bias: Record<string, string>, lang: string): Req[] {
  const query = typed.trim();
  const q = expandAbbreviations(query);
  const base = { q, limit: "8", lang };
  const biased = { ...base, ...bias };
  const reqs: Req[] = [{ kind: "biased", path: "/api", params: biased }];
  if (query.length >= 3) {
    reqs.push({ kind: "global", path: "/api", params: { ...base, limit: "5" } });
    reqs.push({ kind: "native", path: "/api", params: { ...biased, lang: "default" } });
  }
  if (query.length >= 5)
    reqs.push({
      kind: "airport",
      path: "/api",
      params: { ...base, limit: "1", osm_tag: "aeroway:aerodrome" },
    });
  return reqs;
}

function sessions(queries: Query[], maxQueries: number, seed: number): Session[] {
  const rng = mulberry32(seed);
  const shuffle = <T>(xs: T[]) => {
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [xs[i], xs[j]] = [xs[j] as T, xs[i] as T];
    }
    return xs;
  };
  const typed = shuffle(
    queries.filter((q) => TYPED.has(q.category) && typeof q.params.q === "string"),
  );
  const reverse = shuffle(queries.filter((q) => q.category === "reverse"));
  const nearby = shuffle(queries.filter((q) => q.category === "category_near"));
  const out: Session[] = [];
  let ri = 0;
  let ni = 0;
  for (const [i, q] of typed.slice(0, maxQueries).entries()) {
    const text = String(q.params.q);
    const lang = String(q.params.lang ?? "default");
    const bias: Record<string, string> = {};
    for (const k of ["lon", "lat", "zoom", "location_bias_scale"]) {
      const v = q.params[k];
      if (typeof v === "string") bias[k] = v;
    }
    const chars = [...text];
    const rounds = roundLengths(chars.length).map((n) =>
      roundRequests(chars.slice(0, n).join(""), bias, lang),
    );
    out.push({ rounds });
    if (i % 4 === 3) {
      const r = reverse[ri++ % Math.max(1, reverse.length)];
      if (r) out.push({ rounds: [[{ kind: "reverse", path: "/reverse", params: r.params }]] });
      const n = nearby[ni++ % Math.max(1, nearby.length)];
      if (n) out.push({ rounds: [[{ kind: "nearby", path: "/reverse", params: n.params }]] });
    }
  }
  return out;
}

interface Run {
  engine: string;
  clients: number;
  seconds: number;
  requests: number;
  errors: number;
  rounds: number;
  ms: Record<Kind | "round", number[]>;
}

async function timed(
  base: string,
  r: Req,
  timeoutMs: number,
): Promise<{ ms: number; ok: boolean }> {
  const t0 = performance.now();
  try {
    const res = await fetch(`${base}${r.path}?${queryString(r.params)}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.arrayBuffer();
    return { ms: performance.now() - t0, ok: res.ok };
  } catch {
    return { ms: performance.now() - t0, ok: false };
  }
}

async function bench(
  engine: string,
  base: string,
  all: Session[],
  clients: number,
  durationS: number,
  timeoutMs: number,
): Promise<Run> {
  const run: Run = {
    engine,
    clients,
    seconds: 0,
    requests: 0,
    errors: 0,
    rounds: 0,
    ms: { biased: [], global: [], native: [], airport: [], reverse: [], nearby: [], round: [] },
  };
  const deadline = durationS > 0 ? performance.now() + durationS * 1000 : Number.POSITIVE_INFINITY;
  const t0 = performance.now();
  const client = async (c: number) => {
    for (let s = c; s < all.length; s += clients) {
      for (const round of (all[s] as Session).rounds) {
        if (performance.now() > deadline) return;
        const r0 = performance.now();
        const answers = await Promise.all(round.map((r) => timed(base, r, timeoutMs)));
        const isTyping = round[0]?.path === "/api";
        if (isTyping) run.ms.round.push(performance.now() - r0);
        answers.forEach((a, i) => {
          const kind = (round[i] as Req).kind;
          run.requests++;
          if (!a.ok) run.errors++;
          run.ms[kind].push(a.ms);
        });
        if (isTyping) run.rounds++;
      }
    }
  };
  await Promise.all(Array.from({ length: clients }, (_, c) => client(c)));
  run.seconds = (performance.now() - t0) / 1000;
  for (const k of [...KINDS, "round"] as const) run.ms[k].sort((a, b) => a - b);
  return run;
}

function print(run: Run): void {
  console.log(
    `${run.engine}, ${run.clients} client${run.clients > 1 ? "s" : ""}: ${run.requests} requests in ${run.seconds.toFixed(1)} s = ${(run.requests / run.seconds).toFixed(1)} req/s, ${(run.rounds / run.seconds).toFixed(1)} typing rounds/s, ${run.errors} errors`,
  );
  console.log("  type          n      p50      p95      p99      max (ms)");
  for (const k of [...KINDS, "round"] as const) {
    const ms = run.ms[k];
    if (!ms.length) continue;
    console.log(
      `  ${k.padEnd(9)}${String(ms.length).padStart(6)}${[50, 95, 99, 100]
        .map((p) => percentile(ms, p).toFixed(1).padStart(9))
        .join("")}`,
    );
  }
  console.log();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const one = (k: string) => args.get(k)?.[0];
  const file = resolve(one("queries") ?? "data/geocoder-eval/queries.jsonl");
  const queries = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Query);
  const engines = (args.get("engine") ?? ["photon=http://localhost:2322"]).map((s) => {
    const eq = s.indexOf("=");
    return eq > 0 ? { name: s.slice(0, eq), url: s.slice(eq + 1) } : { name: s, url: s };
  });
  const clientsList = (one("clients") ?? "1").split(",").map(Number);
  const all = sessions(queries, Number(one("max-queries") ?? 300), Number(one("seed") ?? 7));
  const durationS = Number(one("duration") ?? 0);
  const timeoutMs = Number(one("timeout") ?? 10_000);
  const nReq = all.reduce((s, x) => s + x.rounds.reduce((t, r) => t + r.length, 0), 0);
  console.log(`${all.length} sessions, ${nReq} requests per pass\n`);
  const runs: Run[] = [];
  for (const e of engines)
    for (const clients of clientsList) {
      const run = await bench(e.name, e.url.replace(/\/$/, ""), all, clients, durationS, timeoutMs);
      print(run);
      runs.push(run);
    }
  const out = one("out");
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    const summary = runs.map((r) => ({
      engine: r.engine,
      clients: r.clients,
      seconds: r.seconds,
      requests: r.requests,
      errors: r.errors,
      req_per_s: r.requests / r.seconds,
      latency: Object.fromEntries(
        Object.entries(r.ms).map(([k, ms]) => [
          k,
          {
            n: ms.length,
            p50: percentile(ms, 50),
            p95: percentile(ms, 95),
            p99: percentile(ms, 99),
          },
        ]),
      ),
    }));
    writeFileSync(resolve(out), `${JSON.stringify(summary, null, 2)}\n`);
  }
}

if (import.meta.main) await main();
