/**
 * Runs a query set (from gen.ts) against one or more geocoders speaking the Photon HTTP API and
 * prints recall@1 / recall@5 per category (and variant) for each engine side by side. Hit rules:
 * rules.ts.
 *
 *   node apps/geocoder/eval/run.ts --queries data/geocoder-eval/queries.jsonl \
 *     --engine photon=http://localhost:2322 --engine new=http://localhost:2400 \
 *     [--concurrency 4] [--timeout 10000] [--out data/geocoder-eval/report.json] \
 *     [--category address,postcode] [--max-queries 500] [--by-country [--by-variant]] \
 *     [--show-misses <category|all>] [--max-misses 25]
 *
 *   node apps/geocoder/eval/run.ts --report data/geocoder-eval/report.json --show-misses typo
 *     re-prints the tables (and misses) of an earlier run without sending requests.
 *
 * Engines run one after another (concurrency per engine), so their latencies are comparable.
 * The JSON report has every query with each engine's score, latency and top results.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type Category,
  COUNTRIES,
  distanceM,
  type PhotonFeature,
  parseArgs,
  percentile,
  type Query,
  queryString,
} from "./common.ts";
import { type Score, score } from "./rules.ts";

interface Compact {
  osm?: string;
  tag?: string;
  type?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  postcode?: string;
  city?: string;
  lon: number;
  lat: number;
  /** Metres from the expected place (search) or the query point (reverse). */
  d: number;
}

interface EngineResult extends Score {
  ms: number;
  error?: string;
  top: Compact[];
}

interface QueryResult {
  id: string;
  category: Category;
  country: string;
  variant?: string;
  q?: string;
  /** What a right answer is (for reading misses). */
  expected?: string;
  engines: Record<string, EngineResult>;
}

interface Report {
  created: string;
  queries: string;
  engines: Record<string, string>;
  results: QueryResult[];
}

const VARIANT_ROWS = new Set<Category>([
  "address",
  "postcode",
  "multilingual",
  "popular_far",
  "common_near",
  "landmark",
  "abbreviation",
  "missing_number",
  "district_house",
]);

/** Where the expected answer is, for the distances in the report. */
function anchorOf(q: Query): [number, number] {
  const e = q.expect;
  if (e.kind === "item") return [e.place.lon, e.place.lat];
  if (e.kind === "postcode") return [e.lon, e.lat];
  return [Number(q.params.lon), Number(q.params.lat)];
}

function compact(f: PhotonFeature, anchor: [number, number]): Compact {
  const p = f.properties ?? {};
  const [lon, lat] = f.geometry?.coordinates ?? [Number.NaN, Number.NaN];
  const c: Compact = { lon, lat, d: Math.round(distanceM(lon, lat, anchor[0], anchor[1])) };
  if (p.osm_type && p.osm_id !== undefined) c.osm = `${p.osm_type}${p.osm_id}`;
  if (p.osm_key) c.tag = `${p.osm_key}=${p.osm_value ?? ""}`;
  if (p.type) c.type = p.type;
  if (p.name) c.name = p.name;
  if (p.street) c.street = p.street;
  if (p.housenumber) c.housenumber = p.housenumber;
  if (p.postcode) c.postcode = p.postcode;
  if (p.city) c.city = p.city;
  return c;
}

async function runOne(base: string, q: Query, timeoutMs: number): Promise<EngineResult> {
  const url = `${base.replace(/\/$/, "")}${q.path}?${queryString(q.params)}`;
  const t0 = performance.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    const ms = performance.now() - t0;
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    const data = JSON.parse(text) as { features?: PhotonFeature[] };
    const features = data.features ?? [];
    const anchor = anchorOf(q);
    return { ...score(q, features), ms, top: features.slice(0, 10).map((f) => compact(f, anchor)) };
  } catch (err) {
    return {
      at1: 0,
      at5: 0,
      rank: -1,
      empty: true,
      ms: performance.now() - t0,
      error: (err as Error).message,
      top: [],
    };
  }
}

async function runEngine(
  name: string,
  base: string,
  queries: Query[],
  concurrency: number,
  timeoutMs: number,
  results: QueryResult[],
): Promise<void> {
  let next = 0;
  let done = 0;
  const t0 = performance.now();
  const worker = async () => {
    for (;;) {
      const i = next++;
      const q = queries[i];
      if (!q) return;
      const r = await runOne(base, q, timeoutMs);
      (results[i] as QueryResult).engines[name] = r;
      done++;
      if (done % 250 === 0 || done === queries.length)
        process.stderr.write(
          `\r${name}: ${done}/${queries.length} (${((performance.now() - t0) / 1000).toFixed(0)} s)`,
        );
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  process.stderr.write("\n");
}

const pct = (x: number) => (Number.isNaN(x) ? "    -" : `${(x * 100).toFixed(1)}`.padStart(5));

interface Agg {
  n: number;
  at1: number;
  at5: number;
  errors: number;
  empty: number;
  ms: number[];
}

function aggregate(rows: QueryResult[], engine: string): Agg {
  const a: Agg = { n: 0, at1: 0, at5: 0, errors: 0, empty: 0, ms: [] };
  for (const r of rows) {
    const e = r.engines[engine];
    if (!e) continue;
    a.n++;
    a.at1 += e.at1;
    a.at5 += e.at5;
    if (e.error) a.errors++;
    else if (e.empty) a.empty++;
    a.ms.push(e.ms);
  }
  a.ms.sort((x, y) => x - y);
  return a;
}

function printTable(report: Report, groupBy: (r: QueryResult) => string[], title: string): void {
  const engines = Object.keys(report.engines);
  const groups = new Map<string, QueryResult[]>();
  for (const r of report.results)
    for (const key of groupBy(r)) {
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
  const head = [
    title.padEnd(34),
    "    n",
    ...engines.map((e) => ` | ${e.slice(0, 22).padEnd(22)}`),
  ].join("");
  const sub = ["".padEnd(34), "     ", ...engines.map(() => " |   R@1   R@5 err empty  p50")].join(
    "",
  );
  console.log(head);
  console.log(sub);
  for (const [key, rows] of groups) {
    const cells = engines.map((e) => {
      const a = aggregate(rows, e);
      if (!a.n) return " |     -     -   -     -    -";
      return ` | ${pct(a.at1 / a.n)} ${pct(a.at5 / a.n)} ${String(a.errors).padStart(3)} ${String(a.empty).padStart(5)} ${percentile(a.ms, 50).toFixed(0).padStart(4)}`;
    });
    console.log([key.padEnd(34), String(rows.length).padStart(5), ...cells].join(""));
  }
  console.log();
}

function latencyTable(report: Report): void {
  const engines = Object.keys(report.engines);
  console.log("latency (ms)            p50     p95     p99     max");
  for (const e of engines) {
    for (const path of ["/api", "/reverse"]) {
      const ms = report.results
        .filter(
          (r) =>
            (path === "/reverse") === (r.category === "reverse" || r.category === "category_near"),
        )
        .map((r) => r.engines[e]?.ms)
        .filter((x): x is number => x !== undefined)
        .sort((a, b) => a - b);
      if (!ms.length) continue;
      console.log(
        `${`${e} ${path}`.padEnd(20)}${[50, 95, 99, 100].map((p) => percentile(ms, p).toFixed(1).padStart(8)).join("")}`,
      );
    }
  }
  console.log();
}

function showMisses(report: Report, category: string, max: number): void {
  const engines = Object.keys(report.engines);
  const misses = report.results.filter(
    (r) =>
      (category === "all" || r.category === category) &&
      engines.some((e) => (r.engines[e]?.at1 ?? 0) < 1),
  );
  console.log(`misses in ${category}: ${misses.length} (showing ${Math.min(max, misses.length)})`);
  const fmt = (c: Compact) =>
    [
      c.osm ?? "-",
      c.tag,
      c.name ? JSON.stringify(c.name) : undefined,
      c.street || c.housenumber ? `${c.street ?? ""} ${c.housenumber ?? ""}`.trim() : undefined,
      c.postcode,
      c.city,
      `${c.d} m`,
    ]
      .filter(Boolean)
      .join(" ");
  for (const r of misses.slice(0, max)) {
    console.log(
      `\n${r.id} [${r.country}${r.variant ? ` ${r.variant}` : ""}] q=${JSON.stringify(r.q ?? "")}`,
    );
    console.log(`  expected: ${r.expected ?? "?"}`);
    for (const e of engines) {
      const x = r.engines[e];
      if (!x) continue;
      console.log(
        `  ${e}: @1=${x.at1.toFixed(2)} @5=${x.at5.toFixed(2)} rank=${x.rank}${x.error ? ` error=${x.error}` : ""}`,
      );
      for (const c of x.top.slice(0, 5)) console.log(`    ${fmt(c)}`);
    }
  }
  console.log();
}

function expectedSummary(q: Query): string {
  const e = q.expect;
  if (e.kind === "item") {
    const p = e.place;
    return `${p.osm_type ?? ""}${p.osm_id ?? ""} ${p.osm_key}=${p.osm_value} ${JSON.stringify(p.name ?? `${p.street ?? ""} ${p.housenumber ?? ""}`)}`;
  }
  if (e.kind === "postcode") return `postcode ${e.postcode}`;
  if (e.kind === "nearest_named")
    return `${JSON.stringify(e.name)}, nearest ${e.nearest
      .slice(0, 3)
      .map((n) => `${n.osm_type ?? ""}${n.osm_id ?? ""} ${n.dist} m`)
      .join(", ")}`;
  if (e.kind === "nearby")
    return `${e.count} within radius; nearest ${e.nearest
      .slice(0, 3)
      .map(
        (n) => `${n.osm_type ?? ""}${n.osm_id ?? ""} ${JSON.stringify(n.name ?? "")} ${n.dist} m`,
      )
      .join(", ")}`;
  const n = e.nearest;
  return n
    ? `${n.osm_type ?? ""}${n.osm_id ?? ""} ${n.osm_key}=${n.osm_value} ${JSON.stringify(n.name ?? `${n.street ?? ""} ${n.housenumber ?? ""}`)} ${n.dist} m (2nd ${e.second_dist ?? "-"} m)`
    : "empty";
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const one = (k: string) => args.get(k)?.[0];
  let report: Report;
  const reportFile = one("report");
  const byCountry = args.has("by-country");
  const maxMisses = Number(one("max-misses") ?? 25);
  if (reportFile) {
    report = JSON.parse(readFileSync(reportFile, "utf8")) as Report;
  } else {
    const file = resolve(one("queries") ?? "data/geocoder-eval/queries.jsonl");
    let queries = readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Query);
    const cats = one("category")?.split(",");
    if (cats) queries = queries.filter((q) => cats.includes(q.category));
    const max = one("max-queries");
    if (max) {
      // an even spread over the set (it is ordered by category)
      const n = Number(max);
      const step = queries.length / n;
      queries = Array.from(
        { length: Math.min(n, queries.length) },
        (_, i) => queries[Math.floor(i * step)] as Query,
      );
    }
    const engines = (args.get("engine") ?? ["photon=http://localhost:2322"]).map((s) => {
      const eq = s.indexOf("=");
      return eq > 0 ? { name: s.slice(0, eq), url: s.slice(eq + 1) } : { name: s, url: s };
    });
    const concurrency = Number(one("concurrency") ?? 4);
    const timeoutMs = Number(one("timeout") ?? 10_000);
    const results: QueryResult[] = queries.map((q) => {
      const r: QueryResult = { id: q.id, category: q.category, country: q.country, engines: {} };
      if (q.variant) r.variant = q.variant;
      if (typeof q.params.q === "string") r.q = q.params.q;
      r.expected = expectedSummary(q);
      return r;
    });
    const t0 = performance.now();
    for (const e of engines)
      await runEngine(e.name, e.url, queries, concurrency, timeoutMs, results);
    const seconds = (performance.now() - t0) / 1000;
    report = {
      created: new Date().toISOString(),
      queries: file,
      engines: Object.fromEntries(engines.map((e) => [e.name, e.url])),
      results,
    };
    const out = resolve(one("out") ?? "data/geocoder-eval/report.json");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(report));
    console.log(
      `${queries.length} queries × ${engines.length} engines in ${seconds.toFixed(0)} s → ${out}\n`,
    );
  }

  printTable(
    report,
    (r) => [
      r.category,
      ...(VARIANT_ROWS.has(r.category) && r.variant ? [`  ${r.category}/${r.variant}`] : []),
    ],
    "category",
  );
  printTable(report, () => ["all"], "overall");
  if (byCountry) {
    const order = [...new Set([...COUNTRIES, ...report.results.map((r) => r.country)])];
    printTable(
      {
        ...report,
        results: [...report.results].sort(
          (a, b) => order.indexOf(a.country) - order.indexOf(b.country),
        ),
      },
      (r) => [
        r.country,
        `  ${r.country}/${r.category}`,
        ...(args.has("by-variant") ? [`    ${r.country}/${r.category}/${r.variant}`] : []),
      ],
      "country",
    );
  }
  latencyTable(report);
  for (const cat of args.get("show-misses") ?? []) showMisses(report, cat, maxMisses);
}

await main();
