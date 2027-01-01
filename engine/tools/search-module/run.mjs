// Asks a pack through the WASM module, and compares each answer with a server's (`search-pack serve`):
//   node run.mjs MODULE.wasm FILE.pack QUERIES.jsonl [http://127.0.0.1:2333]
// The queries are the evaluation's (apps/geocoder/eval). Prints what differs and the CPU time.
import { fstatSync, openSync, readFileSync, readSync } from "node:fs";

const [wasm, packFile, queries, server] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(readFileSync(wasm), {});
const m = instance.exports;
const file = openSync(packFile);
const size = fstatSync(file).size;
const read = (offset, len) => {
  const b = Buffer.alloc(len);
  readSync(file, b, 0, len, offset);
  return b;
};
const give = (bytes) => {
  // (asking for room may replace the buffer)
  const at = m.input(bytes.length);
  new Uint8Array(m.memory.buffer, at, bytes.length).set(bytes);
};

function answer(url) {
  let ms = 0;
  let trips = 0;
  give(Buffer.from(url));
  m.ask();
  for (;;) {
    const from = performance.now();
    const state = m.step();
    ms += performance.now() - from;
    if (state === 1) break;
    if (state === 2) throw new Error(`failed: ${url}`);
    trips++;
    const ranges = Array.from({ length: m.wants() }, (_, i) => [m.want_offset(i), m.want_len(i)]);
    if (!ranges.length) throw new Error(`waits for nothing: ${url}`);
    for (const [offset, len] of ranges) {
      const bytes = read(Number(offset), len);
      const start = performance.now();
      give(bytes);
      m.provide(offset);
      ms += performance.now() - start;
    }
  }
  return { ms, trips, body: Buffer.from(m.memory.buffer, m.output(), m.output_len()).toString() };
}

// (the pack's last bytes say where its root is, `Trailer` in owm-store)
m.open_pack(BigInt(size), rootOf(size));
const all = readFileSync(queries, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const times = [];
let different = 0;
let filled = 0;
for (const q of all) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q.params)) for (const one of [v].flat()) p.append(k, one);
  const url = `${q.path ?? (q.params.q === undefined ? "/reverse" : "/api")}?${p}`;
  const a = answer(url);
  times.push(a.ms);
  if (process.env.MEMORY)
    console.log((m.memory.buffer.byteLength / 1e6).toFixed(1), a.ms.toFixed(1), url.slice(0, 90));
  if (JSON.parse(a.body).features?.length) filled++;
  if (server) {
    const b = await (await fetch(server + url)).text();
    if (a.body !== b && ++different <= 5)
      console.log(`differs: ${url}\n  ${a.body.slice(0, 300)}\n  ${b.slice(0, 300)}`);
  }
}
times.sort((a, b) => a - b);
const at = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(1);
console.log(
  `${all.length} queries, ${filled} with results, ${server ? `${different} answered differently, ` : ""}ms p50 ${at(0.5)} p95 ${at(0.95)} max ${at(1)}, memory ${(m.memory.buffer.byteLength / 1e6).toFixed(1)} MB`,
);

<<<<<<< HEAD
=======
if (different) process.exitCode = 1;

>>>>>>> t3/search-small-tables
function rootOf(size) {
  return read(size - 32, 32).readBigUInt64LE(8);
}
