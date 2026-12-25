// Typing on a phone, with the real module and a clock of its own: node sim.mjs MODULE.wasm FILE.pack PAIRS.json [OUT.json]
// The policy is the web app's (engine/host.ts, search.worker.ts, PlaceInput.tsx): four questions a letter, a new letter cancels all
// but the oldest search. Computing is measured and takes SLOW times as long; loading is a model of one HTTP/2 connection.
// Then the same with one cause taken away at a time.
import { createHash } from "node:crypto";
import { fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
const [, , wasmFile, packFile, pairsFile, outFile] = process.argv;
const SLOW = Number(process.env.SLOW ?? 4), KEY = 300, STORE = Number(process.env.STORE ?? 24) << 20, NET = process.env.NET;
const file = openSync(packFile), size = fstatSync(file).size;
const read = (at, n) => { const b = Buffer.alloc(n); readSync(file, b, 0, n, at); return b; };
const root = read(size - 32, 32).readBigUInt64LE(8);
// where the sections begin: after its name a section has version (2 bytes), codec, kind, count, start
const POLICY = process.env.POLICY ?? "", tableAt = Number(read(size - 32, 32).readBigUInt64LE(16)), table = read(tableAt, size - 32 - tableAt);
const starts = ["areas", "tree", "pages", "houses", "slips"].map((name) => {
  let i = table.indexOf(Buffer.from([name.length, ...Buffer.from(name)])); if (i < 0) throw new Error(`no section ${name}`);
  i += 1 + name.length + 4; const varint = () => { let v = 0, m = 1, b; do { b = table[i++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
  varint(); return { name, start: varint() };
}).sort((a, b) => a.start - b.start);
const sectionOf = (at) => starts.findLast((s) => s.start <= at)?.name ?? "?";
const module = await WebAssembly.compile(readFileSync(wasmFile));
const pairs = JSON.parse(readFileSync(pairsFile, "utf8")).filter((_, i) => process.env.ALL || i % 4 === 0 || i % 4 === 3);

function requests(q, p) {
  const biased = { q, limit: "8", lang: p.lang, lon: p.lon.toFixed(5), lat: p.lat.toFixed(5), zoom: String(Math.min(16, p.zoom + 2)), location_bias_scale: "0.3" };
  const url = (o) => `/api?${new URLSearchParams(o)}`, n = [...q].length;
  const out = [url(biased)];
  if (n >= 3) out.push(url({ q, limit: "5", lang: p.lang, lon: p.lon.toFixed(1), lat: p.lat.toFixed(1), zoom: "4" }), url({ ...biased, lang: "default" }));
  if (n >= 5) out.push(url({ q, limit: "1", lang: p.lang, osm_tag: "aeroway:aerodrome" }));
  // DETAILS: an answer without websites and the like, and the whole one when the last letter's list is there
  return process.env.DETAILS ? out.map((u) => u + "&details=0") : out;
}

async function engine() {
  const { exports: m } = await WebAssembly.instantiate(module, {});
  const e = m.owm_engine(STORE), out = m.owm_alloc(8);
  const give = (b, call) => { const at = m.owm_alloc(b.length); new Uint8Array(m.memory.buffer, at, b.length).set(b); try { return call(at, b.length); } finally { m.owm_dealloc(at, b.length); } };
  const text = (s) => new TextEncoder().encode(s);
  const id = m.owm_open(e, BigInt(size), root);
  give(text("search"), (n, nl) => give(new Uint8Array(Uint32Array.of(id).buffer), (p, l) => m.owm_dataset(e, n, nl, p, l)));
  const bytes = () => { const [at, l] = new Uint32Array(m.memory.buffer, out, 2); return Buffer.from(m.memory.buffer, at, l); };
  return {
    start: (url) => give(text("search"), (k, kl) => give(text(url), (r, l) => m.owm_start(e, k, kl, r, l))),
    step: (job) => m.owm_step(e, job),
    wants: () => { m.owm_wants(e, out); const b = bytes(); return Array.from({ length: b.length / 16 }, (_, i) => ({ length: b.readUInt32LE(i * 16 + 4), offset: Number(b.readBigUInt64LE(i * 16 + 8)) })); },
    provide: (at, b) => give(b, (p, l) => m.owm_provide(e, id, BigInt(at), p, l)),
    output: (job) => { m.owm_output(e, job, out); return bytes().subarray(2).toString(); },
    close: (job) => m.owm_close(e, job),
    memory: () => m.memory.buffer.byteLength,
  };
}

// one connection: requests are answered in order, slowly at first (TCP), again after a pause
class Link {
  constructor(net) { this.net = net; this.free = 0; this.window = 14600; }
  load(now, n) {
    const { rtt, rate, start } = this.net;
    let t = Math.max(now + rtt, this.free);
    if (start && now > this.free + 300) this.window = 14600;
    const most = rate === Infinity ? Infinity : (rate * rtt) / 1;
    let left = n + 120;
    while (left > 0) {
      const speed = start && rtt > 0 ? Math.min(rate, this.window / rtt) : rate;
      if (speed === Infinity) break;
      const part = start && this.window < most ? Math.min(left, Math.max(1000, this.window / 8)) : left;
      t += part / speed; left -= part; this.window += part;
    }
    return (this.free = t);
  }
}

// what one person sees of a pair: two searches, with a pause between them
async function run(pair, net, slow) {
  const e = await engine(), link = new Link(net), events = [];
  const at = (t, go) => { events.push({ t, n: events.length ? (at.n = (at.n ?? 0) + 1) : (at.n = (at.n ?? 0) + 1), go }); };
  let now = 0, busy = false; // the worker
  const tasks = [], loading = new Set(), total = { cpu: 0, steps: 0 };
  const work = () => {
    while (!busy && tasks.length) {
      const task = tasks.shift(), from = performance.now(), after = task(), ms = (performance.now() - from) * slow;
      if (after === undefined) continue;
      busy = true;
      at(now + ms, () => { busy = false; after(ms); work(); });
    }
  };
  const task = (t) => { tasks.push(t); work(); };
  const ask = (url, search, done) => {
    let job;
    const step = () => {
      if (search.cancelled) { if (job) e.close(job); return; }
      job ??= e.start(url);
      const state = e.step(job);
      const wants = state === 0 ? e.wants() : [];
      const answer = state === 1 ? e.output(job) : null;
      if (state === 1) e.close(job);
      if (state === 2) throw new Error(`failed: ${url}`);
      return (ms) => {
        total.cpu += ms; total.steps++; search.cpu += ms; search.steps++;
        if (state === 1) return done(answer);
        search.trips[url] = (search.trips[url] ?? 0) + 1;
        let open = 1;
        const one = () => --open || task(step);
        for (const w of wants) {
          const end = w.offset + w.length;
          const running = [...loading].filter((l) => l.offset < end && w.offset < l.end).sort((a, b) => a.offset - b.offset);
          for (const l of running) { open++; l.wait.push(one); }
          let from = w.offset; const parts = [];
          for (const l of running) { if (l.offset > from) parts.push([from, l.offset]); from = Math.max(from, l.end); }
          if (from < end) parts.push([from, end]);
          for (const [a, b] of parts) {
            const l = { offset: a, end: b, wait: [one] };
            open++; loading.add(l); search.bytes += b - a; search.requests++;
            const what = `${search.urls?.indexOf(url) ?? 0} ${sectionOf(a)}`; (search.by ??= {})[what] = (search.by[what] ?? 0) + b - a;
            at(link.load(now, b - a), () => task(() => {
              e.provide(a, read(a, b - a));
              return (ms) => { total.cpu += ms; search.cpu += ms; loading.delete(l); for (const w of l.wait) w(); };
            }));
          }
        }
        one();
      };
    };
    task(step);
  };
  const drain = () => { while (events.length) { let i = 0; for (let j = 1; j < events.length; j++) if (events[j].t < events[i].t || (events[j].t === events[i].t && events[j].n < events[i].n)) i = j; const [ev] = events.splice(i, 1); now = Math.max(now, ev.t); ev.go(); } };
  // the module and the pack's root are there before the first key (prepareSearch)
  await new Promise((r) => { ask("/api?q=", { trips: {}, cpu: 0, steps: 0, bytes: 0, requests: 0 }, () => r()); drain(); });
  const out = [];
  for (const q of pair.q) {
    const letters = [...q], begun = now + 1000, list = [], running = [];
    // FOCUS: what lies around the map is asked for when the search box is tapped (800 ms before the first
    // key, by a letter that says nothing), and with the first letter, whose answer nobody sees
    const early = { trips: {}, cpu: 0, steps: 0, bytes: 0, requests: 0 };
    if (process.env.FOCUS) for (const [t, l] of [[begun - 800, "e"], [begun, letters[0]]]) at(t, () => ask(requests(l, pair)[0], early, () => {}));
    const later = { trips: {}, cpu: 0, steps: 0, bytes: 0, requests: 0 };
    letters.forEach((_, i) => {
      const text = letters.slice(0, i + 1).join("").trim();
      if ([...text].length < 2) return;
      at(begun + i * KEY, () => {
        for (const s of running.splice(1)) s.cancelled = true;
        const s = { text, at: now, shown: null, trips: {}, cpu: 0, steps: 0, bytes: 0, requests: 0, answers: [] };
        list.push(s); running.push(s);
        const urls = requests(text, pair); let left = urls.length, local = false;
        const show = () => { if (!s.cancelled && s.shown === null && local && (!left || now >= s.at + 1200)) {
          s.shown = now; running.splice(running.indexOf(s), 1);
          if (process.env.DETAILS && i === letters.length - 1) ask(requests(text, pair)[0].replace("&details=0", ""), later, () => { later.ms = now - s.shown; });
        } };
        s.urls = urls;
        // POLICY=first: the other questions wait until the one near the map is answered. near: … until there is
        // nothing to load for it, and not at all when another letter was typed
        const go = (k) => ask(urls[k], s, (a) => { left--; if (!k) { local = true; s.near = now; if (POLICY === "first" && !s.cancelled) for (let j = 1; j < urls.length; j++) go(j); } s.answers[k] = a; show(); });
        for (let k = 0; k < (POLICY === "first" ? 1 : urls.length); k++) go(k);
        at(now + 1200, () => { if (!s.cancelled) show(); });
      });
    });
    drain();
    const last = list.at(-1);
    out.push({
      later: later.ms, laterBytes: later.bytes, q, by: list.map((s) => s.by ?? {}), near: list.map((s, i) => Math.min(...list.slice(i).filter((o) => o.near).map((o) => o.near)) - s.at), early: early.bytes, memory: e.memory(), last: last.shown - last.at,
      each: list.map((s, i) => { const done = list.slice(i).filter((o) => o.shown !== null && !(o.cancelled && o.shown === null)).map((o) => o.shown); return Math.min(...done) - s.at; }),
      trips: list.map((s) => Math.max(0, ...Object.values(s.trips))), cpu: list.map((s) => s.cpu), steps: list.map((s) => s.steps), bytes: list.map((s) => s.bytes), requests: list.map((s) => s.requests),
      cancelled: list.filter((s) => s.shown === null).length, answers: createHash("sha1").update(JSON.stringify(last.answers.map((a) => JSON.parse(a).features?.map((f) => ({ ...f, properties: { ...f.properties, extra: 0 } }))))).digest("hex"),
    });
  }
  return out;
}

const Mbit = (n) => (n * 1e6) / 8 / 1000; // bytes a ms
const nets = { fast: { rtt: 60, rate: Mbit(20), start: true }, slow: { rtt: 150, rate: Mbit(1.6), start: true } };
const cases = (net) => ({
  "as it is": [net, SLOW], "no CPU": [net, 0], "no round trips": [{ ...net, rtt: 0 }, SLOW], "no limit of bytes": [{ ...net, rate: Infinity, start: false }, SLOW],
  "only round trips": [{ ...net, rate: Infinity, start: false }, 0], "only bytes": [{ ...net, rtt: 0, start: false }, 0], "only CPU": [{ rtt: 0, rate: Infinity, start: false }, SLOW],
});
const p = (l, q) => { const s = l.filter((v) => v !== undefined).sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]) : "-"; };
const all = {};
// (the first runs only warm the machine up)
for (const pair of pairs.slice(0, 6)) await run(pair, nets.fast, SLOW);
for (const [name, net] of Object.entries(nets).filter(([n]) => !NET || n === NET)) {
  console.log(`\n### ${name}: ${net.rtt} ms there and back, ${(net.rate * 8) / 1000} Mbit/s, CPU ${SLOW}x slower\n\n| | 1st search: last letter | each letter | 2nd search: last letter | each letter |\n|---|---|---|---|---|`);
  for (const [what, [n, slow]] of Object.entries(cases(net)).filter(([w]) => !process.env.CASES || process.env.CASES.split(",").includes(w))) {
    const runs = []; for (const pair of pairs) runs.push(await run(pair, n, slow));
    all[`${name}/${what}`] = runs;
    const c = [0, 1].map((k) => { const r = runs.map((x) => x[k]), each = r.flatMap((x) => x.each); return `${p(r.map((x) => x.last), 0.5)} / ${p(r.map((x) => x.last), 0.95)} | ${p(each, 0.5)} / ${p(each, 0.95)}`; });
    console.log(`| ${what} | ${c.join(" | ")} |`);
    const near = [0, 1].map((k) => { const r = runs.map((x) => x[k].near), each = r.flat(); return `${p(r.map((x) => x.at(-1)), 0.5)} / ${p(r.map((x) => x.at(-1)), 0.95)} | ${p(each, 0.5)} / ${p(each, 0.95)}`; });
    console.log(`| ${what}: the answer near the map | ${near.join(" | ")} |`);
  }
}
console.log("\n### Per letter (of the case: only round trips)\n\n| | trips | kB | requests | steps |\n|---|---|---|---|---|");
for (const k of [0, 1]) {
  const r = all[`${NET ?? "fast"}/only round trips`].map((x) => x[k]);
  const row = (name, f) => console.log(`| search ${k + 1}, ${name} | ${["trips", "bytes", "requests", "steps"].map((w) => { const l = r.flatMap((x) => f(x[w])), d = w === "bytes" ? 1000 : 1; return `${p(l.map((v) => v / d), 0.5)} / ${p(l.map((v) => v / d), 0.95)}`; }).join(" | ")} |`);
  row("letter 2", (l) => l.slice(0, 1)); row("letter 3", (l) => l.slice(1, 2)); row("letter 4 and 5", (l) => l.slice(2, 4)); row("later letters", (l) => l.slice(4)); row("the whole search", (l) => [l.reduce((a, b) => a + b, 0)]);
}
for (const k of [0, 1]) { const cpu = all[`${NET ?? "slow"}/as it is`].map((x) => x[k].cpu.reduce((a, b) => a + b, 0) / x[k].cpu.length); console.log(`CPU a letter, search ${k + 1}, ${SLOW}x: ${p(cpu, 0.5)} / ${p(cpu, 0.95)} ms`); }
if (process.env.DETAILS) for (const k of [0, 1]) { const l = all[`${NET ?? "slow"}/as it is`].map((x) => x[k]); console.log(`details after the last letter, search ${k + 1}: ${p(l.map((x) => x.later), 0.5)} / ${p(l.map((x) => x.later), 0.95)} ms, ${p(l.map((x) => x.laterBytes / 1000), 0.5)} / ${p(l.map((x) => x.laterBytes / 1000), 0.95)} kB`); }
const what = {}; const r = all[`${NET ?? "fast"}/only round trips`];
for (const x of r) for (const k of [0, 1]) x[k].by.forEach((by, i) => { for (const [w, b] of Object.entries(by)) { const [q, section] = w.split(" "), row = (what[`${["near", "far", "local names", "airports"][q]}, ${section}`] ??= [0, 0, 0, 0]); row[k * 2 + (i ? 1 : 0)] += b / 1000 / r.length; } });
console.log("\n### What is loaded, kB in the mean\n\n| | 1st search: letter 2 | later letters | 2nd search: letter 2 | later letters |\n|---|---|---|---|---|");
for (const [w, row] of Object.entries(what).sort((a, b) => b[1].reduce((x, y) => x + y) - a[1].reduce((x, y) => x + y))) console.log(`| ${w} | ${row.map((v) => v.toFixed(0)).join(" | ")} |`);
for (const k of [0, 1]) { const l = all[`${NET ?? "slow"}/as it is`].map((x) => x[k].memory / 1e6); console.log(`memory of the module after search ${k + 1}: ${p(l, 0.5)} / ${p(l, 1)} MB (middle / most)`); }
if (outFile) writeFileSync(outFile, JSON.stringify({ pairs, all }));
