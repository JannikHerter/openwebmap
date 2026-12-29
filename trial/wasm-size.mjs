// What a WASM module is made of: node wasm-size.mjs FILE [LINES]. Needs the names (strip = false).
import { readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";
const b = readFileSync(process.argv[2]);
let p = 8;
const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; };
const sections = [];
let bodies = [], imports = 0; const names = new Map(); const data = [];
while (p < b.length) {
  const id = b[p++], len = u(), at = p;
  let name = String(id);
  if (id === 0) { const n = u(); name = b.toString("utf8", p, p + n); p += n; }
  sections.push([name, len]);
  if (id === 2) { const n = u(); for (let i = 0; i < n; i++) { for (let k = 0; k < 2; k++) { const l = u(); p += l; } if (b[p++] === 0) { imports++; u(); } else throw new Error("import"); } }
  if (id === 10) { const n = u(); for (let i = 0; i < n; i++) { const l = u(); bodies.push([p, l]); p += l; } }
  if (id === 11) data.push([at, len]);
  if (name === "name") { while (p < at + len) { const k = b[p++], l = u(), end = p + l; if (k === 1) { const n = u(); for (let i = 0; i < n; i++) { const f = u(), m = u(); names.set(f, b.toString("utf8", p, p + m)); p += m; } } p = end; } }
  p = at + len;
}
// as it is downloaded: without names and debug sections
{
  const keep = [b.subarray(0, 8)]; let q = 8;
  while (q < b.length) { const from = q, id = b[q]; p = q + 1; const len = u(); q = p + len; if (id !== 0) keep.push(b.subarray(from, q)); }
  const w = Buffer.concat(keep); console.log(`download: ${w.length} B, Brotli ${brotliCompressSync(w).length} B`);
}
console.log(sections.filter((s) => s[1] > 500 && !/^\\.debug|name/.test(s[0])));
for (const [at, len] of data) console.log("data: brotli", brotliCompressSync(b.subarray(at, at + len)).length);
const groups = new Map(), list = bodies.map(([, l], i) => [names.get(i + imports) ?? `f${i}`, l]);
for (const [n, l] of list) {
  const g = /unicode_normalization/.test(n) ? "unicode-normalization" : /serde_json|serde/.test(n) ? "serde" : /miniz/.test(n) ? "miniz" : /10owm_search\d+(pack|search|countries|text|translit|format|api|rerank|unicode|index|model|weights)/.exec(n)?.[1] ?? /owm_search::(\w+)/.exec(n)?.[0] ?? /owm_store/.exec(n)?.[0] ?? /^<?(core|alloc|std|hashbrown|dlmalloc|compiler_builtins)/.exec(n)?.[1] ?? "other";
  groups.set(g, (groups.get(g) ?? 0) + l);
}
console.log([...groups].sort((a, b) => b[1] - a[1]));
for (const [n, l] of list.sort((a, b) => b[1] - a[1]).slice(0, Number(process.argv[3] ?? 30))) console.log(String(l).padStart(7), n.slice(0, 140));
