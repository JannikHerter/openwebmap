// Europe's pack read by ranges from where GitHub keeps a run's artifacts (stored, not compressed), in pieces kept on this disk.
// Needs `gh` signed in. Nothing here is printed or passed on: the links are secret for the minutes that they live.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const REPO = "repos/JannikHerter/openwebmap", RUN = "53145004554", PART = 4500 * 2 ** 20, PIECE = 1 << 16;
export const SIZE = 14390271851;
const dir = process.env.PIECES ?? new URL("../../.phone-pieces/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const gh = (...a) => execFileSync("gh", a, { encoding: "utf8" }).trim();
let ids, token; const links = [], going = new Map();
const link = (i) => {
  if (links[i]?.until > Date.now()) return links[i].url;
  token ??= gh("auth", "token");
  ids ??= Object.fromEntries(JSON.parse(gh("api", `${REPO}/actions/runs/${RUN}/artifacts`)).artifacts.map((a) => [a.name, a.id]));
  const url = fetch(`https://api.github.com/${REPO}/actions/artifacts/${ids[`europe-${i}`]}/zip`, { redirect: "manual", headers: { authorization: `Bearer ${token}` } })
    .then((r) => r.headers.get("location") ?? Promise.reject(new Error(`no link: HTTP ${r.status}`)));
  links[i] = { url, until: Date.now() + 5 * 60_000 };
  return url;
};
let free = 16; const queue = [];
const slot = async (go) => { if (!free) await new Promise((r) => queue.push(r)); else free--; try { return await go(); } finally { if (queue.length) queue.shift()(); else free++; } };
const range = async (part, at, n) => {
  for (let i = 0; ; i++) try {
    // (36: the header of the zip's only file, "part.0")
    const r = await fetch(await link(part), { headers: { range: `bytes=${36 + at}-${36 + at + n - 1}` }, signal: AbortSignal.timeout(20_000) });
    if (r.status !== 206) { await r.body?.cancel(); throw new Error(`HTTP ${r.status}`); }
    const b = Buffer.from(await r.arrayBuffer()); if (b.length !== n) throw new Error(`${b.length} of ${n} bytes`);
    return b;
  } catch (error) { if (i === 4) throw error; links[part] = undefined; await new Promise((r) => setTimeout(r, 500 * 2 ** i)); }
};
export const stats = { fetched: 0 };
const piece = (k) => {
  if (!going.has(k)) going.set(k, (async () => {
    const file = `${dir}/${k}`; if (existsSync(file)) return readFileSync(file);
    return slot(async () => {
      const from = k * PIECE, end = Math.min(SIZE, from + PIECE), parts = [];
      for (let a = from; a < end; ) { const i = Math.floor(a / PART), n = Math.min(end, (i + 1) * PART) - a; parts.push(await range(i, a - i * PART, n)); a += n; }
      const b = Buffer.concat(parts); stats.fetched += b.length; writeFileSync(`${file}.new`, b); renameSync(`${file}.new`, file); return b;
    });
  })().finally(() => setTimeout(() => going.delete(k), 2000)));
  return going.get(k);
};
export async function read(at, n) {
  const first = Math.floor(at / PIECE), last = Math.floor((at + n - 1) / PIECE);
  const all = Buffer.concat(await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => piece(first + i))));
  return new Uint8Array(all.subarray(at - first * PIECE, at - first * PIECE + n)); // (a copy)
}
