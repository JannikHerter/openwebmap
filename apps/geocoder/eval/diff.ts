/**
 * Compares two geocoders answer by answer: sends every query of the sets to both and reports
 * the responses that differ byte for byte. For changes that must not change any answer (an
 * index format, a speed-up): build both indexes from the same dumps, serve them side by side.
 *
 *   node apps/geocoder/eval/diff.ts --queries a.jsonl --queries b.jsonl \
 *     --a http://localhost:2391 --b http://localhost:2392 [--prefixes] [--concurrency 4] \
 *     [--max-queries N] [--show 5]
 *
 * --prefixes also sends what typing sends: the search string cut after 3, 5, 7 … characters.
 * Each request goes to A and right after to B (in alternating order), so that the latencies are
 * comparable on a busy machine; they are printed per engine. Exit status 1 if any answer differs.
 */
import { readFileSync } from "node:fs";
import { parseArgs, percentile, type Query, queryString } from "./common.ts";

const args = parseArgs(process.argv.slice(2));
const one = (k: string) => args.get(k)?.[0];
const a = one("a");
const b = one("b");
const files = args.get("queries") ?? [];
if (!a || !b || !files.length) {
  console.error("usage: diff.ts --queries FILE [--queries FILE …] --a URL --b URL [--prefixes]");
  process.exit(2);
}
const concurrency = Number(one("concurrency") ?? 4);
const maxQueries = Number(one("max-queries") ?? Number.POSITIVE_INFINITY);
const show = Number(one("show") ?? 5);

const queries: Query[] = files
  .flatMap((f) => readFileSync(f, "utf8").split("\n"))
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Query)
  .slice(0, maxQueries);

const requests: { id: string; url: string }[] = [];
for (const q of queries) {
  requests.push({ id: q.id, url: `${q.path}?${queryString(q.params)}` });
  const text = q.params.q;
  if (args.has("prefixes") && q.path === "/api" && typeof text === "string") {
    for (let n = 3; n < text.length; n += 2) {
      const params = { ...q.params, q: text.slice(0, n) };
      requests.push({ id: `${q.id}@${n}`, url: `${q.path}?${queryString(params)}` });
    }
  }
}

async function get(base: string, url: string): Promise<{ body: string; ms: number }> {
  const t = performance.now();
  const res = await fetch(base + url);
  const body = `${res.status} ${await res.text()}`;
  return { body, ms: performance.now() - t };
}

const ms: { a: number[]; b: number[] } = { a: [], b: [] };
const diffs: { id: string; url: string; a: string; b: string }[] = [];
let next = 0;
const worker = async () => {
  while (next < requests.length) {
    const i = next++;
    const r = requests[i];
    if (!r) break;
    // alternate which engine goes first, so that neither always gets the warmer cache
    const first = i % 2 ? b : a;
    const second = i % 2 ? a : b;
    const x = await get(first, r.url);
    const y = await get(second, r.url);
    const [ra, rb] = i % 2 ? [y, x] : [x, y];
    ms.a.push(ra.ms);
    ms.b.push(rb.ms);
    if (ra.body !== rb.body) diffs.push({ id: r.id, url: r.url, a: ra.body, b: rb.body });
  }
};
await Promise.all(Array.from({ length: concurrency }, worker));

const stats = (v: number[]) => {
  const s = [...v].sort((x, y) => x - y);
  return `p50 ${percentile(s, 50).toFixed(1)} ms, p95 ${percentile(s, 95).toFixed(1)} ms, p99 ${percentile(s, 99).toFixed(1)} ms`;
};
console.log(
  `${requests.length} requests (${queries.length} queries), ${diffs.length} answers differ`,
);
console.log(`A ${a}: ${stats(ms.a)}`);
console.log(`B ${b}: ${stats(ms.b)}`);
for (const d of diffs.slice(0, show)) {
  console.log(`\n${d.id} ${d.url}\n  A: ${d.a.slice(0, 600)}\n  B: ${d.b.slice(0, 600)}`);
}
process.exit(diffs.length ? 1 : 0);
