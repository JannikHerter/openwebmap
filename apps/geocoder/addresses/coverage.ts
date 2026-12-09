/**
 * How many addresses of the official registers the geocoder finds with the right house number.
 *
 *   node addresses/coverage.ts --engine http://localhost:2322 --per-source 400 \
 *     [--seed 1] [--out report.json] [--samples samples.jsonl] data/addr/jsonl/*.jsonl
 *
 * Samples `--per-source` addresses of each source (reservoir sampling, seeded), and asks:
 * - coverage: is a house with this number within 50 m of the register's point (`/reverse`)?
 *   That is what the index knows, independent of ranking.
 * - search: "street number town" (`/api`, no location bias): is the house in the first or the
 *   first five results (same number; same street name or within 100 m of the register point)?
 * `--samples FILE` reuses (or writes) the sample, so before/after runs ask the same addresses.
 */
import { createReadStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Address } from "./registers.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const engine = arg("--engine") ?? "http://localhost:2322";
const perSource = Number(arg("--per-source") ?? 400);
const seed = Number(arg("--seed") ?? 1);
const out = arg("--out");
const samplesFile = arg("--samples");
const concurrency = Number(arg("--concurrency") ?? 4);
const files = process.argv
  .slice(2)
  .filter((a, i, all) => a.endsWith(".jsonl") && !all[i - 1]?.startsWith("--"));

/** mulberry32: a small seeded PRNG, so a sample can be drawn again. */
function rng(s: number): () => number {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function sample(file: string, k: number, rand: () => number): Promise<Address[]> {
  const res: Address[] = [];
  let i = 0;
  for await (const line of createInterface({ input: createReadStream(file) })) {
    if (!line) continue;
    if (res.length < k) res.push(JSON.parse(line) as Address);
    else {
      const j = Math.floor(rand() * (i + 1));
      if (j < k) res[j] = JSON.parse(line) as Address;
    }
    i++;
  }
  return res;
}

export function fold(s: string): string {
  return s
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/strasse\b/g, "str")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function normHn(s: string): string {
  return s.toLowerCase().replace(/[\s-]+/g, "");
}

function distM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dx = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  const dy = lat2 - lat1;
  return Math.sqrt(dx * dx + dy * dy) * 111_320;
}

interface Feature {
  geometry: { coordinates: [number, number] };
  properties: { housenumber?: string; street?: string; name?: string; type?: string };
}

function isHouse(f: Feature, a: Address, maxDist: number): boolean {
  const p = f.properties;
  if (!p.housenumber || normHn(p.housenumber) !== normHn(a.n)) return false;
  const [lon, lat] = f.geometry.coordinates;
  const d = distM(lon, lat, a.lon, a.lat);
  const names = Object.values(a.s).map(fold);
  const sameStreet = !!p.street && names.includes(fold(p.street));
  return (sameStreet && d < 2000) || d < maxDist;
}

async function get(path: string): Promise<Feature[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(`${engine}${path}`);
      if (!r.ok) throw new Error(`${r.status}`);
      return ((await r.json()) as { features: Feature[] }).features;
    } catch (e) {
      if (attempt >= 2) throw e;
      await new Promise((res) => setTimeout(res, 500));
    }
  }
}

export function queryText(a: Address): string {
  return `${a.s.default} ${a.n} ${a.city.default}`;
}

interface Result {
  src: string;
  q: string;
  covered: boolean;
  r1: boolean;
  r5: boolean;
  top?: string;
}

async function check(a: Address): Promise<Result> {
  const q = queryText(a);
  const rev = await get(`/reverse?lat=${a.lat}&lon=${a.lon}&radius=0.05&limit=20`);
  const fwd = await get(`/api?q=${encodeURIComponent(q)}&limit=5`);
  const first = fwd[0]?.properties;
  return {
    src: a.src,
    q,
    covered: rev.some((f) => isHouse(f, a, 30)),
    r1: !!fwd[0] && isHouse(fwd[0], a, 100),
    r5: fwd.some((f) => isHouse(f, a, 100)),
    top: first
      ? `${first.type}: ${first.street ?? first.name ?? ""} ${first.housenumber ?? ""}`.trim()
      : "",
  };
}

async function main() {
  let all: Address[];
  if (samplesFile && existsSync(samplesFile)) {
    all = readFileSync(samplesFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Address);
  } else {
    all = [];
    for (const f of files) all.push(...(await sample(f, perSource, rng(seed))));
    if (samplesFile)
      writeFileSync(samplesFile, `${all.map((a) => JSON.stringify(a)).join("\n")}\n`);
  }
  const results: Result[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < all.length) {
        const a = all[next++];
        if (a) results.push(await check(a));
      }
    }),
  );
  const bySrc = new Map<string, Result[]>();
  for (const r of results) bySrc.set(r.src, [...(bySrc.get(r.src) ?? []), r]);
  const pct = (n: number, d: number) => `${((100 * n) / d).toFixed(1)}`.padStart(5);
  console.log("source      n   covered  R@1    R@5");
  const rows: Record<string, { n: number; covered: number; r1: number; r5: number }> = {};
  for (const [src, rs] of [...bySrc].sort()) {
    const n = rs.length;
    const c = rs.filter((r) => r.covered).length;
    const r1 = rs.filter((r) => r.r1).length;
    const r5 = rs.filter((r) => r.r5).length;
    rows[src] = { n, covered: c, r1, r5 };
    console.log(
      `${src.padEnd(9)} ${String(n).padStart(4)}   ${pct(c, n)}   ${pct(r1, n)}  ${pct(r5, n)}`,
    );
  }
  if (out) writeFileSync(out, JSON.stringify({ engine, rows, results }, null, 1));
}

await main();
