// Typing on a phone: the real module, its computing measured on the device that runs this, loading by a model (or a clock of its own).
// The policy is the web app's (engine/host.ts, search.worker.ts, PlaceInput.tsx): four questions a letter, a new letter cancels all but the
// oldest search. Runs unchanged in a browser's worker (worker.mjs) and in Node (node.mjs). After trial/sim.mjs.
const KEY = 300, STORE = 24 << 20;
const Mbit = (n) => (n * 1e6) / 8 / 1000; // bytes a ms
export const NETS = { fast: { rtt: 60, rate: Mbit(20) }, slow: { rtt: 150, rate: Mbit(1.6) } };
const utf8 = new TextEncoder(), text = new TextDecoder();
export const hash = (s) => { let h = 0x811c9dc5; for (const b of utf8.encode(s)) h = Math.imul(h ^ b, 0x01000193) >>> 0; return h; };

function requests(q, p) {
  const biased = { q, limit: "8", lang: p.lang, lon: p.lon.toFixed(5), lat: p.lat.toFixed(5), zoom: String(Math.min(16, p.zoom + 2)), location_bias_scale: "0.3" };
  const url = (o) => `/api?${new URLSearchParams(o)}&details=0`, n = [...q].length, out = [url(biased)];
  if (n >= 3) out.push(url({ q, limit: "5", lang: p.lang, lon: p.lon.toFixed(1), lat: p.lat.toFixed(1), zoom: "4" }), url({ ...biased, lang: "default" }));
  if (n >= 5) out.push(url({ q, limit: "1", lang: p.lang, osm_tag: "aeroway:aerodrome" }));
  return out;
}

export async function engine(env) {
  const { exports: m } = await WebAssembly.instantiate(env.module, {});
  const e = m.owm_engine(STORE), out = m.owm_alloc(8);
  const give = (b, call) => { const at = m.owm_alloc(b.length); new Uint8Array(m.memory.buffer, at, b.length).set(b); try { return call(at, b.length); } finally { m.owm_dealloc(at, b.length); } };
  const id = m.owm_open(e, BigInt(env.size), env.root), job = utf8.encode("search");
  give(job, (n, nl) => give(new Uint8Array(Uint32Array.of(id).buffer), (p, l) => m.owm_dataset(e, n, nl, p, l)));
  const bytes = () => { const [at, l] = new Uint32Array(m.memory.buffer, out, 2); return new Uint8Array(m.memory.buffer, at, l).slice(); };
  return {
    memory: () => m.memory.buffer.byteLength,
    start: (url) => give(job, (k, kl) => give(utf8.encode(url), (r, l) => m.owm_start(e, k, kl, r, l))),
    step: (j) => m.owm_step(e, j),
    wants: () => { m.owm_wants(e, out); const b = bytes(), v = new DataView(b.buffer); return Array.from({ length: b.length / 16 }, (_, i) => ({ length: v.getUint32(i * 16 + 4, true), offset: Number(v.getBigUint64(i * 16 + 8, true)) })); },
    provide: (at, b) => give(b, (p, l) => m.owm_provide(e, id, BigInt(at), p, l)),
    output: (j) => { m.owm_output(e, j, out); return text.decode(bytes().subarray(2)); },
    close: (j) => m.owm_close(e, j),
  };
}

/** One question by itself, everything it wants loaded at once: what the device computes for it. */
export async function answer(env, e, url) {
  const r = { cpu: 0, longest: 0, trips: 0, bytes: 0, requests: 0 };
  const timed = (go) => { const from = performance.now(), v = go(), ms = performance.now() - from; r.cpu += ms; r.longest = Math.max(r.longest, ms); return v; };
  const job = timed(() => e.start(url));
  for (;;) {
    const state = timed(() => e.step(job));
    if (state === 2) throw new Error(`failed: ${url}`);
    if (state === 1) { const body = timed(() => e.output(job)); e.close(job); return { ...r, hash: hash(body), found: JSON.parse(body).features?.length ?? 0 }; }
    const wants = timed(() => e.wants()); r.trips++;
    const parts = await Promise.all(wants.map((w) => env.read(w.offset, w.length)));
    wants.forEach((w, i) => { r.bytes += w.length; r.requests++; timed(() => e.provide(w.offset, parts[i])); });
  }
}

// one connection: requests are answered in order, slowly at first (TCP), again after a pause
class Link {
  constructor(net) { this.net = net; this.free = 0; this.window = 14600; }
  load(now, n) {
    const { rtt, rate } = this.net; let t = Math.max(now + rtt, this.free);
    if (now > this.free + 300) this.window = 14600;
    for (let left = n + 120; left > 0; ) {
      const part = this.window < rate * rtt ? Math.min(left, Math.max(1000, this.window / 8)) : left;
      t += part / Math.min(rate, this.window / rtt); left -= part; this.window += part;
    }
    return (this.free = t);
  }
}

/** Two searches after each other. `slow`: count the computing this often. `real`: at the speed of a person, so the processor rests between the letters. */
export async function type(env, pair, net, { slow = 1, real = false } = {}) {
  const e = await engine(env), link = new Link(net), events = [], tasks = [], loading = new Set();
  let now = 0, count = 0, busy = false;
  const at = (t, go) => events.push({ t, n: count++, go });
  const work = () => {
    while (!busy && tasks.length) {
      const task = tasks.shift(), from = performance.now(), after = task(), ms = (performance.now() - from) * slow;
      if (!after) continue;
      busy = true; at(now + ms, () => { busy = false; after(ms); work(); });
    }
  };
  const task = (t) => { tasks.push(t); work(); };
  const ask = (url, s, done) => {
    let job;
    const step = () => {
      if (s.cancelled) { if (job !== undefined) e.close(job); return; }
      job ??= e.start(url);
      const state = e.step(job), wants = state === 0 ? e.wants() : [], body = state === 1 ? e.output(job) : null;
      if (state === 1) e.close(job);
      if (state === 2) throw new Error(`failed: ${url}`);
      return (ms) => {
        s.cpu += ms; s.longest = Math.max(s.longest, ms);
        if (state === 1) return done(body);
        s.trips[url] = (s.trips[url] ?? 0) + 1;
        let open = 1; const one = () => --open || task(step);
        for (const w of wants) {
          const end = w.offset + w.length, running = [...loading].filter((l) => l.offset < end && w.offset < l.end).sort((a, b) => a.offset - b.offset), parts = [];
          let from = w.offset;
          for (const l of running) { open++; l.wait.push(one); if (l.offset > from) parts.push([from, l.offset]); from = Math.max(from, l.end); }
          if (from < end) parts.push([from, end]);
          for (const [a, b] of parts) {
            const l = { offset: a, end: b, wait: [one] };
            open++; loading.add(l); s.bytes += b - a; s.requests++;
            at(link.load(now, b - a), async () => {
              const got = await env.read(a, b - a);
              task(() => { e.provide(a, got); return (ms) => { s.cpu += ms; loading.delete(l); for (const go of l.wait) go(); }; });
            });
          }
        }
        one();
      };
    };
    task(step);
  };
  const drain = async () => {
    const base = performance.now() - now;
    while (events.length) {
      let i = 0; for (let j = 1; j < events.length; j++) if (events[j].t < events[i].t || (events[j].t === events[i].t && events[j].n < events[i].n)) i = j;
      const [ev] = events.splice(i, 1);
      if (real) while (performance.now() < base + ev.t) await new Promise((r) => setTimeout(r, base + ev.t - performance.now()));
      now = Math.max(now, ev.t); await ev.go();
    }
  };
  const search = (o) => ({ shown: null, trips: {}, cpu: 0, longest: 0, bytes: 0, requests: 0, answers: [], ...o });
  // the module and the pack's root are there before the first key (prepareSearch)
  ask("/api?q=", search(), () => {}); await drain();
  const out = [];
  for (const q of pair.q) {
    const letters = [...q], begun = now + 1000, list = [], running = [];
    letters.forEach((_, i) => {
      const typed = letters.slice(0, i + 1).join("").trim();
      if ([...typed].length < 2) return;
      at(begun + i * KEY, () => {
        for (const s of running.splice(1)) s.cancelled = true;
        const s = search({ at: now }), urls = requests(typed, pair); let left = urls.length, local = false;
        list.push(s); running.push(s);
        const show = () => { if (!s.cancelled && s.shown === null && local && (!left || now >= s.at + 1200)) { s.shown = now; running.splice(running.indexOf(s), 1); } };
        urls.forEach((url, k) => ask(url, s, (a) => { left--; if (!k) { local = true; s.near = now; } s.answers[k] = a; show(); }));
        at(s.at + 1200, show);
      });
    });
    await drain();
    const last = list.at(-1), first = (key, i) => Math.min(...list.slice(i).filter((o) => o[key]).map((o) => o[key])) - list[i].at;
    out.push({
      q, last: last.shown - last.at, near: last.near - last.at, each: list.map((_, i) => first("shown", i)), eachNear: list.map((_, i) => first("near", i)),
      cpu: list.map((s) => s.cpu), longest: list.map((s) => s.longest), bytes: list.map((s) => s.bytes), requests: list.map((s) => s.requests),
      trips: list.map((s) => Math.max(0, ...Object.values(s.trips))), memory: e.memory(), hash: hash(last.answers.join("\n")),
    });
  }
  return out;
}

/** Everything, in the order in which it is worth having. `say` gets every finished part. */
export async function measure(env, { pairs, pasted }, say, { slow = 1, parts = "start,server,pasted,fast,slow,real" } = {}) {
  const want = (p) => parts.split(",").includes(p), blocks = new Map(), plain = env.read;
  // (kept for the pair: the second and third time nothing is really loaded)
  const kept = { ...env, read: (a, n) => { const k = `${a}+${n}`; if (!blocks.has(k)) blocks.set(k, plain(a, n)); return blocks.get(k); } };
  if (want("start")) {
    const list = [];
    for (let i = 0; i < 8; i++) {
      const t0 = performance.now(), module = await WebAssembly.compile(env.code), t1 = performance.now(), e = await engine({ ...env, module }), t2 = performance.now();
      const root = await answer(kept, e, "/api?q=&limit=1");
      list.push({ compile: t1 - t0, instantiate: t2 - t1, root: root.cpu, memory: e.memory() });
    }
    say("start", list);
  }
  if (want("server") && env.server) { // today's server over the device's own network: until its answer begins (no-cors: nothing of it can be read)
    const list = [];
    for (const p of pairs.slice(0, 20)) for (const q of p.q) {
      const url = env.server + requests(q, p)[0].replace("&details=0", ""), from = performance.now();
      try { await fetch(url, { mode: "no-cors", credentials: "omit", cache: "no-store" }); list.push(performance.now() - from); } catch (error) { say("progress", `server: ${error}`); }
      await new Promise((r) => setTimeout(r, 500));
    }
    say("server", list);
  }
  if (want("pasted")) {
    const list = [];
    for (const [i, p] of pasted.entries()) {
      blocks.clear();
      const e = await engine(kept), url = `/api?${new URLSearchParams({ ...p, limit: 8 })}&details=0`;
      await answer(kept, e, "/api?q=&limit=1");
      list.push({ q: p.q, cold: await answer(kept, e, url), again: await answer(kept, e, url), memory: e.memory() });
      if (i % 10 === 9) say("progress", `pasted ${i + 1} of ${pasted.length}`);
    }
    say("pasted", list);
  }
  const typed = { fast: [], slow: [], real: [] };
  for (const [i, pair] of pairs.entries()) {
    blocks.clear();
    if (want("fast")) typed.fast.push(await type(kept, pair, NETS.fast, { slow }));
    if (want("slow")) typed.slow.push(await type(kept, pair, NETS.slow, { slow }));
    if (want("real") && i % 5 === 1) typed.real.push(await type(kept, pair, NETS.fast, { slow, real: true }));
    say("progress", `typed ${i + 1} of ${pairs.length}`);
  }
  for (const [k, v] of Object.entries(typed)) if (v.length) say(k, v);
  if (want("fast")) { // the first pairs once more: did the device get hot and slower?
    const v = []; for (const pair of pairs.slice(0, 6)) { blocks.clear(); v.push(await type(kept, pair, NETS.fast, { slow })); }
    say("again", v);
  }
}
