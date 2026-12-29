// Trial, not for main. What the new graph changes, asked as the apps ask. Servers: 1 = live graph, 2 = new graph
// check.mjs cpu | cpu-report | times | why | eco | islands | report
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const mode = process.argv[2], URLS = ["http://127.0.0.1:8001", "http://127.0.0.1:8002"], THIRD = "http://127.0.0.1:8003";
const { country, cpu, eco } = JSON.parse(readFileSync(new URL("./pairs.json", import.meta.url), "utf8"));
const auto = (more) => ({ auto: { use_tolls: 0.5, use_highways: 0.5, use_ferry: 0.5, speed_types: ["freeflow", "constrained", "predicted"], ...more } });
const OPTIONS = { auto: auto(), truck: { truck: { ...auto().auto, height: 4, weight: 40 } }, bicycle: { bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid" } }, pedestrian: { pedestrian: { use_ferry: 0.5, walkway_factor: 0.75, sidewalk_factor: 0.85, use_tracks: 0.8 } } };
const WHEN = { type: 1, value: "2027-01-13T10:00" };
const body = (costing, [, a, b, , c, d], more = {}) => ({ costing, costing_options: OPTIONS[costing], units: "kilometers", locations: [[a, b], [c, d]].map(([lat, lon]) => ({ lat, lon, search_filter: { exclude_ferry: true } })), ...(costing === "auto" || costing === "truck" ? { date_time: WHEN } : {}), ...more });
const post = async (url, path, b) => { try { return await (await fetch(`${url}/${path}`, { method: "POST", signal: AbortSignal.timeout(400_000), body: JSON.stringify(b) })).json(); } catch (e) { return { error: String(e) }; } };
const pool = async (items, fn, n = 4) => { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; };
const q = (v, p) => { const s = [...v].sort((a, b) => a - b), i = (s.length - 1) * p, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); };
const med = (v) => q(v, 0.5), pct = (r) => `${r >= 1 ? "+" : ""}${((r - 1) * 100).toFixed(1)} %`;
const out = []; const say = (s = "") => { console.log(s); out.push(s); };
const save = () => writeFileSync(`${mode}.md`, `${out.join("\n")}\n`);
const load = (f) => JSON.parse(readFileSync(f, "utf8"));
const crow = ([, a, b, , c, d]) => { const r = Math.PI / 180; return 12742 * Math.asin(Math.sqrt(Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2)); };
const label = (p) => `${p[0]} → ${p[3]}`;
const sum = (j) => j.trip ? { km: j.trip.summary.length, min: j.trip.summary.time / 60, ferry: !!j.trip.summary.has_ferry, shapes: j.trip.legs.map((l) => l.shape), fast: j.trip.legs.flatMap((l) => l.maneuvers ?? []).filter((m) => m.highway).reduce((n, m) => n + m.length, 0) } : { error: `${j.error_code ?? ""} ${j.error}` };

if (mode === "borders") { // where trucks lose ten minutes: each trip on all three servers, and each way they find timed on the new graph
  const U = [...URLS, THIRD], pairs = [...load(new URL("./truckpairs.json", import.meta.url)).map(([n, a, b, c, d]) => ({ n, b: { costing: "truck", units: "kilometers", locations: [{ lat: a, lon: b }, { lat: c, lon: d }] } })), ...cpu.truck[1].map((p) => ({ n: label(p), b: body("truck", p) }))];
  const decode = (s) => { let i = 0, la = 0, lo = 0; const o = []; while (i < s.length) { for (const w of [0, 1]) { let b, sh = 0, r = 0; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); const d = r & 1 ? ~(r >> 1) : r >> 1; if (w) lo += d; else la += d; } o.push({ lat: la / 1e6, lon: lo / 1e6 }); } return o; };
  const ATTR = ["edge.way_id", "edge.names", "edge.length", "edge.end_shape_index", "node.type", "node.elapsed_time", "node.transition_time", "node.admin_index", "admin.country_code", "shape"];
  const trace = async (url, shape, b) => { const pts = decode(shape), stops = []; let secs = 0, missing = 0; for (let i = 0; i < pts.length - 1; i += 700) {
    const part = pts.slice(i, i + 701), x = await post(url, "trace_attributes", { shape: part, costing: "truck", costing_options: b.costing_options, shape_match: "walk_or_snap", units: "kilometers", filters: { attributes: ATTR, action: "include" } });
    if (!x.edges) { missing++; continue; } secs += x.edges.at(-1).end_node?.elapsed_time ?? 0;
    for (const e of x.edges) if ((e.end_node?.type && !["street_intersection", "motor_way_junction"].includes(e.end_node.type)) || (e.end_node?.transition_time ?? 0) > 60) { const at = part[e.end_shape_index]; stops.push([e.end_node.type, Math.round(e.end_node.transition_time ?? 0), e.way_id, e.names?.[0] ?? "", at ? [at.lat, at.lon] : null]); } }
    return { min: secs / 60, missing, stops }; };
  const got = await pool(pairs, async ({ n, b }) => { const r = await Promise.all(U.map((u) => post(u, "route", b))); return { n, b, r: r.map((j) => j.trip ? { km: j.trip.summary.length, min: j.trip.summary.time / 60, cost: j.trip.summary.cost, shape: j.trip.legs[0].shape } : { error: j.error }) }; }, 3);
  const T = got.filter((g) => g.r.every((x) => !x.error)); say(`${T.length} truck trips; new graph with the shared file: time ${pct(med(T.map((g) => g.r[1].min / g.r[0].min)))}, with their own ${pct(med(T.map((g) => g.r[2].min / g.r[0].min)))}; 8 minutes and more longer: ${T.filter((g) => g.r[1].min - g.r[0].min >= 8).length}, with their own ${T.filter((g) => g.r[2].min - g.r[0].min >= 8).length}`);
  const pick = T.filter((g) => Math.abs(g.r[1].min - g.r[0].min) >= 8 || Math.abs(g.r[2].min - g.r[1].min) >= 2);
  const done = await pool(pick, async (g) => ({ n: g.n, r: g.r.map(({ shape, ...x }) => x), old: await trace(URLS[0], g.r[0].shape, g.b), on: await Promise.all(g.r.map((x) => trace(URLS[1], x.shape, g.b))) }), 3);
  writeFileSync("borders.json", JSON.stringify({ all: T.map((g) => [g.n, ...g.r.map(({ shape, ...x }) => x)]), done }));
  for (const g of done.sort((x, y) => y.r[1].min - y.r[0].min - (x.r[1].min - x.r[0].min))) { const f = (t) => `${t.min.toFixed(0)} min${t.missing ? ` (${t.missing} pieces missing)` : ""}, ${t.stops.filter((s) => s[0] !== "toll_booth" && s[0] !== "toll_gantry").map((s) => `${s[0]} ${s[1]} s way ${s[2]} ${s[4]?.map((v) => v.toFixed(4))}`).join("; ") || "no post"}`;
    say(`\n- **${g.n}** ${g.r.map((x) => `${x.km.toFixed(0)} km ${x.min.toFixed(0)} min cost ${x.cost.toFixed(0)}`).join(" → ")}\n  - live way on the live graph: ${f(g.old)}\n  - live way on the new graph: ${f(g.on[0])}\n  - new way: ${f(g.on[1])}\n  - new way with the own file: ${f(g.on[2])}`); }
  save();
}
if (mode === "trucks") { // which roads make some truck trips longer, and by which limit
  const P = {"salzburg": [47.8095, 13.055], "zuerich": [47.3769, 8.5417], "maastricht": [50.8514, 5.6909], "bern": [46.948, 7.4474], "saarbruecken": [49.2402, 6.9969], "graz": [47.0707, 15.4395], "ljubljana": [46.0569, 14.5058], "koeln": [50.9375, 6.9603], "lausanne": [46.5197, 6.6323]};
  const decode = (s) => { let i = 0, la = 0, lo = 0; const o = []; while (i < s.length) { for (const w of [0, 1]) { let b, sh = 0, r = 0; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); const d = r & 1 ? ~(r >> 1) : r >> 1; if (w) lo += d; else la += d; } o.push({ lat: la / 1e6, lon: lo / 1e6 }); } return o; };
  const ATTR = ["edge.way_id", "edge.speed", "edge.speed_limit", "edge.truck_speed", "edge.speed_type", "edge.road_class", "edge.use", "edge.length", "edge.names", "edge.begin_shape_index", "shape"], all = [];
  for (const [a, b] of [["salzburg", "zuerich"], ["maastricht", "bern"], ["saarbruecken", "zuerich"], ["koeln", "lausanne"], ["graz", "ljubljana"]]) {
    const ask = (u) => post(u, "route", { costing: "truck", units: "kilometers", locations: [a, b].map((n) => ({ lat: P[n][0], lon: P[n][1] })) });
    const j = await Promise.all(URLS.map(ask)); say(`\n## ${a} – ${b}: ${j.map((x) => `${x.trip.summary.length.toFixed(1)} km ${(x.trip.summary.time / 60).toFixed(0)} min`).join(" → ")}`);
    for (const side of [0, 1]) {
      const pts = decode(j[side].trip.legs[0].shape), t = [[], []];
      for (const g of [0, 1]) for (let i = 0; i < pts.length - 1; i += 700) { const x = await post(URLS[g], "trace_attributes", { shape: pts.slice(i, i + 701), costing: "truck", shape_match: "walk_or_snap", units: "kilometers", filters: { attributes: ATTR, action: "include" } }); if (x.edges) t[g].push(...x.edges); else say(`piece ${i} missing on ${g}: ${x.error}`); }
      const byWay = (v) => { const m = new Map(); for (const e of v) { const w = m.get(e.way_id) ?? { id: e.way_id, cl: e.road_class, use: e.use, name: e.names?.[0], km: 0, h: 0, lim: new Set(), sp: new Set(), tr: new Set() }; const v1 = Math.min(e.speed, e.truck_speed || 999, 90); w.km += e.length; w.h += e.length / Math.max(v1, 1); w.lim.add(e.speed_limit ?? 0); w.sp.add(e.speed); w.tr.add(e.truck_speed ?? 0); m.set(e.way_id, w); } return m; };
      const [o, n] = t.map(byWay), rows = [];
      for (const [id, w] of n) { const f = o.get(id); if (f && Math.abs(f.km / w.km - 1) < 0.05) rows.push({ trip: `${a}-${b}`, side, id, cl: w.cl, use: w.use, name: w.name, km: w.km, dmin: (w.h - f.h) * 60, lim: [...w.lim].join("/"), limOld: [...f.lim].join("/"), sp: `${[...f.sp].join("/")} → ${[...w.sp].join("/")}`, tr: `${[...f.tr].join("/")} → ${[...w.tr].join("/")}` }); }
      all.push(...rows); const g = {}; for (const r of rows) { const x = (g[`${r.cl} ${r.use}, limit ${r.lim}`] ??= [0, 0]); x[0] += r.km; x[1] += r.dmin; }
      say(`the ${side ? "new" : "live"} way, the same roads on both graphs: ${rows.reduce((q, r) => q + r.dmin, 0).toFixed(1)} min. ${Object.entries(g).sort((x, y) => Math.abs(y[1][1]) - Math.abs(x[1][1])).slice(0, 8).map(([k, v]) => `${k}: ${v[0].toFixed(1)} km ${v[1].toFixed(1)} min`).join("; ")}`);
      for (const r of rows.sort((x, y) => y.dmin - x.dmin).slice(0, 12)) say(`- way ${r.id} ${r.name ?? ""} ${r.cl} ${r.use} ${r.km.toFixed(1)} km +${r.dmin.toFixed(1)} min, limit ${r.limOld} → ${r.lim}, speed ${r.sp}, truck ${r.tr}`);
    }
  }
  writeFileSync("trucks.json", JSON.stringify(all)); save();
}
const cars3 = (k) => k === "truck"; // asked on the third server too
if (mode === "deep") { // deep <cgroup 1> <2> <3>: each route back to back on all servers, after a request that brings it into memory
  const ROUNDS = Number(process.env.ROUNDS ?? 6), S = process.argv.slice(3).map((cg, i) => ({ url: [...URLS, THIRD][i], cg })), t0 = Date.now(), got = [];
  const used = ({ cg }) => { const c = readFileSync(`${cg}/cpu.stat`, "utf8"), m = readFileSync(`${cg}/memory.stat`, "utf8"), g = (t, k) => Number(new RegExp(`^${k} (\\d+)`, "m").exec(t)[1]); return [g(c, "user_usec"), g(c, "system_usec"), g(m, "pgmajfault"), g(m, "pgfault")]; };
  for (const [k, [c, v]] of Object.entries(cpu)) { for (const p of v) {
    const ask = cars3(k) ? [0, 1, 2] : [0, 1], r = S.map(() => []);
    for (let round = 0; round <= ROUNDS; round++) for (const n of round % 2 ? [...ask].reverse() : ask) {
      const a = used(S[n]), t = performance.now(), j = await post(S[n].url, "route", body(c, p, { alternates: 2 })), wall = performance.now() - t;
      await new Promise((f) => setTimeout(f, 8));
      const b = used(S[n]); r[n].push(j.trip ? [...b.map((x, i) => x - a[i]), wall, j.trip.summary.time, j.trip.summary.length, j.trip.summary.cost] : `${j.error_code} ${j.error}`);
    }
    got.push({ k, name: label(p), r });
  } console.log(k, "after", Math.round((Date.now() - t0) / 1000), "s"); writeFileSync("deep.json", JSON.stringify(got)); }
} else if (mode === "count") { // the work of a search, with and without alternatives
  const S = [...URLS, THIRD], got = [], read = (n) => { const b = readFileSync(`g${n + 1}/count`); return Array.from({ length: 9 }, (_, i) => Number(b.readBigUInt64LE(i * 8))); };
  for (const [k, [c, v]] of Object.entries(cpu)) { for (const p of v) {
    const r = S.map(() => ({}));
    for (const n of cars3(k) ? [0, 1, 2] : [0, 1]) for (const alternates of [2, 0]) {
      const a = read(n), j = await post(S[n], "route", body(c, p, { alternates })); await new Promise((f) => setTimeout(f, 8));
      const b = read(n); r[n][alternates] = j.trip ? [...b.map((x, i) => x - a[i]), j.trip.summary.time, j.trip.summary.length, j.trip.summary.cost, j.alternates?.length ?? 0] : `${j.error_code} ${j.error}`;
    }
    got.push({ k, name: label(p), r });
  } console.log(k, JSON.stringify(got.at(-1).r)); writeFileSync("count.json", JSON.stringify(got)); }
} else if (mode === "cpu") {
  const PASSES = Number(process.env.PASSES ?? 5), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const S = process.argv.slice(3).map((cg, i) => ({ url: URLS[i], cg }));
  const used = ({ cg }) => { const c = readFileSync(`${cg}/cpu.stat`, "utf8"), m = readFileSync(`${cg}/memory.stat`, "utf8"), g = (t, k) => Number(new RegExp(`^${k} (\\d+)`, "m").exec(t)[1]); return [g(c, "usage_usec"), g(m, "pgmajfault")]; };
  for (const s of S) { const a = used(s); await sleep(3000); console.log("idle, CPU ms in 3 s", (used(s)[0] - a[0]) / 1000); }
  const list = Object.entries(cpu).flatMap(([k, [c, v]]) => v.map((p) => [k, c, p])), got = list.map(([k, , p]) => ({ k, name: label(p), r: [[], []] })), t0 = Date.now();
  for (let pass = 0; pass < PASSES; pass++) {
    for (const [i, [, c, p]] of list.entries()) for (const n of (i + pass) % 2 ? [1, 0] : [0, 1]) {
      const a = used(S[n]), t = performance.now(), j = await post(URLS[n], "route", body(c, p, { alternates: 2 })), wall = performance.now() - t;
      await sleep(8); // (it frees the search's memory after the answer)
      const b = used(S[n]); got[i].r[n].push(j.trip ? [(b[0] - a[0]) / 1000, b[1] - a[1], wall, j.trip.summary.time, j.trip.summary.length] : `${j.error_code} ${j.error}`);
    }
    console.log("pass", pass, "after", Math.round((Date.now() - t0) / 1000), "s"); writeFileSync("cpu.json", JSON.stringify(got));
  }
} else if (mode === "cpu-report") {
  const all = load("cpu.json"), ok = all.filter((g) => g.r.every((r) => r.every(Array.isArray)));
  say(`## CPU time per route, ${all[0].r[0].length - 1} passes that count, both graphs in turns\n\n| | routes | median live | median new | | 95 % live | 95 % new | | median of the routes' ratios (its 95 % range) | live against itself: median, 95 % |\n|---|---|---|---|---|---|---|---|---|---|`);
  const kinds = [...Object.keys(cpu), "all car routes", "all"];
  for (const k of kinds) {
    const g = ok.filter((x) => k === "all" || (k === "all car routes" ? x.k.startsWith("car") : x.k === k)); if (!g.length) continue;
    const val = (n, pick = () => true) => g.map((x) => med(x.r[n].slice(1).filter((_, i) => pick(i)).map((v) => v[0])));
    const [a, b] = [val(0), val(1)], ratio = a.map((x, i) => b[i] / x), [s1, s2] = [val(0, (i) => i % 2 === 0), val(0, (i) => i % 2 === 1)];
    const boot = Array.from({ length: 1000 }, () => med(ratio.map(() => ratio[Math.floor(Math.random() * ratio.length)])));
    say(`| ${k} | ${g.length} | ${med(a).toFixed(1)} ms | ${med(b).toFixed(1)} ms | ${pct(med(b) / med(a))} | ${q(a, 0.95).toFixed(1)} ms | ${q(b, 0.95).toFixed(1)} ms | ${pct(q(b, 0.95) / q(a, 0.95))} | ${pct(med(ratio))} (${pct(q(boot, 0.025))} to ${pct(q(boot, 0.975))}) | ${pct(med(s1) / med(s2))}, ${pct(q(s1, 0.95) / q(s2, 0.95))} |`);
  }
  const lost = all.filter((g) => Array.isArray(g.r[0][0]) && !Array.isArray(g.r[1][0])), won = all.filter((g) => !Array.isArray(g.r[0][0]) && Array.isArray(g.r[1][0]));
  say(`\nLost: ${lost.length}, new: ${won.length}, none in both: ${all.length - ok.length - lost.length - won.length}`); for (const g of lost) say(`- **lost** ${g.k} ${g.name}: ${g.r[1][0]}`);
  const d = ok.map((g) => [g, med(g.r[0].slice(1).map((v) => v[0])), med(g.r[1].slice(1).map((v) => v[0]))]).sort((x, y) => y[2] - y[1] - (x[2] - x[1]));
  say(`\nMost more CPU: ${d.slice(0, 10).map(([g, a, b]) => `${g.k} ${g.name} ${a.toFixed(0)} → ${b.toFixed(0)} ms`).join("; ")}`);
  say(`\n## How the trips themselves change (median, 10 % and 90 %)\n\n| | time | | km | | another length by 3 % and more |\n|---|---|---|---|---|---|`);
  for (const k of Object.keys(cpu)) { const g = ok.filter((x) => x.k === k), t = g.map((x) => x.r[1][1][3] / x.r[0][1][3]), l = g.map((x) => x.r[1][1][4] / x.r[0][1][4]); say(`| ${k} | ${pct(med(t))} | ${pct(q(t, 0.1))} to ${pct(q(t, 0.9))} | ${pct(med(l))} | ${pct(q(l, 0.1))} to ${pct(q(l, 0.9))} | ${l.filter((v) => Math.abs(v - 1) >= 0.03).length} of ${g.length} |`); }
  for (const k of Object.keys(cpu)) say(`\n${k}, most changed: ${ok.filter((x) => x.k === k).sort((x, y) => Math.abs(Math.log(y.r[1][1][3] / y.r[0][1][3])) - Math.abs(Math.log(x.r[1][1][3] / x.r[0][1][3]))).slice(0, 5).map((x) => `${x.name} ${x.r.map((r) => `${r[1][4].toFixed(1)} km ${(r[1][3] / 60).toFixed(0)} min`).join(" → ")}`).join("; ")}`);
  say(`\nMajor page faults per pass (live / new): ${all[0].r[0].map((_, i) => ok.reduce((n, g) => n + g.r[0][i][1], 0) + "/" + ok.reduce((n, g) => n + g.r[1][i][1], 0)).join(", ")}`); save();
} else if (mode === "times") {
  const list = Object.entries(country).flatMap(([c, v]) => v.map((p) => [c, p]));
  const got = await pool(list, async ([c, p]) => ({ c, p, r: await Promise.all(URLS.map(async (u) => sum(await post(u, "route", body("auto", p))))) }));
  writeFileSync("times.json", JSON.stringify(got));
  say(`## Driving time per country, new against live (without live traffic), ${got.length} random trips\n\n| | trips | median | 10 % | 90 % | shortest | longest | km, median | ferry | lost |\n|---|---|---|---|---|---|---|---|---|---|`);
  const rows = [...Object.keys(country), "all"];
  for (const c of rows) {
    const g = got.filter((x) => c === "all" || x.c === c), ok = g.filter((x) => x.r.every((r) => !r.error)), s = ok.map((x) => [x.r[1].min / x.r[0].min, x]).sort((x, y) => x[0] - y[0]); if (!s.length) { say(`| ${c} | 0 of ${g.length} |`); continue; }
    const t = s.map((x) => x[0]), ex = ([r, x]) => `${pct(r)} ${label(x.p)}, ${x.r[0].min.toFixed(0)} → ${x.r[1].min.toFixed(0)} min`;
    say(`| ${c} | ${ok.length} | **${pct(med(t))}** | ${pct(q(t, 0.1))} | ${pct(q(t, 0.9))} | ${ex(s[0])} | ${ex(s.at(-1))} | ${pct(med(ok.map((x) => x.r[1].km / x.r[0].km)))} | ${ok.filter((x) => x.r[0].ferry).length} → ${ok.filter((x) => x.r[1].ferry).length} | ${g.filter((x) => !x.r[0].error && x.r[1].error).length} |`);
  }
  for (const x of got.filter((x) => !x.r[0].error !== !x.r[1].error)) say(`- ${x.r[1].error ? "**lost**" : "new"} ${x.c} ${label(x.p)}: ${x.r[0].error ?? "route"} / ${x.r[1].error ?? "route"}`); save();
} else if (mode === "why") {
  // each road of the chosen trips on both graphs, and the speed the rule (speed-limits.patch) gives it
  const got = load("times.json").filter((x) => x.r.every((r) => !r.error)), rel = (x) => Math.log(x.r[1].min / x.r[0].min), pick = new Map(), add = (why, v) => { for (const x of v) { const k = x.c + label(x.p); if (!pick.has(k)) pick.set(k, { why: [], x }); pick.get(k).why.push(why); } };
  const real = got.filter((x) => x.r[0].min >= 5);
  add("ratio", [...real].sort((a, b) => Math.abs(rel(b)) - Math.abs(rel(a))).slice(0, 10)); add("longer", [...real].sort((a, b) => rel(b) - rel(a)).slice(0, 10)); add("minutes", [...real].sort((a, b) => Math.abs(b.r[1].min - b.r[0].min) - Math.abs(a.r[1].min - a.r[0].min)).slice(0, 10));
  for (const c of Object.keys(country)) { const v = got.filter((x) => x.c === c).sort((a, b) => rel(a) - rel(b)); add("country", v.length > 1 ? [v[0], v.at(-1)] : v); }
  add("sample", got.filter((_, i) => i % 12 === 0));
  const decode = (s) => { let i = 0, la = 0, lo = 0; const o = []; while (i < s.length) { for (const w of [0, 1]) { let b, sh = 0, r = 0; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); const d = r & 1 ? ~(r >> 1) : r >> 1; if (w) lo += d; else la += d; } o.push({ lat: la / 1e6, lon: lo / 1e6 }); } return o; };
  const ATTR = ["edge.way_id", "edge.speed", "edge.speed_limit", "edge.speed_type", "edge.road_class", "edge.use", "edge.length", "edge.density", "edge.curvature", "edge.roundabout", "edge.surface", "edge.internal_intersection", "edge.names", "edge.traffic_signal", "edge.begin_shape_index", "shape"];
  const trace = async (url, shapes) => {
    const edges = []; let missing = 0;
    for (const s of shapes) { const pts = decode(s); for (let i = 0; i < pts.length - 1; i += 700) {
      const j = await post(url, "trace_attributes", { shape: pts.slice(i, i + 701), costing: "auto", costing_options: OPTIONS.auto, shape_match: "walk_or_snap", units: "kilometers", filters: { attributes: ATTR, action: "include" } });
      if (!j.edges) missing++; else edges.push(...j.edges); } }
    return { edges, missing };
  };
  const byWay = (t) => { const m = new Map(); for (const e of t.edges) { const w = m.get(e.way_id) ?? { ...e, km: 0, h: 0, edges: [] }; w.edges.push(e); w.km += e.length; w.h += e.length / Math.max(e.speed, 1); m.set(e.way_id, w); } return m; };
  const CLASS = ["motorway", "trunk", "primary", "secondary", "tertiary"];
  const rule = (e, avg) => { // speed-limits.patch, WithLimit
    const cl = CLASS.indexOf(e.road_class), ramp = e.use === "ramp"; let L = e.speed_limit === "unlimited" ? 130 : e.speed_limit;
    if (cl < 0 || (!ramp && e.use !== "road") || e.roundabout || !["paved_smooth", "paved"].includes(e.surface)) return avg;
    if (!L) return ramp || e.density > 3 || cl === 0 ? avg : Math.max(avg, Math.floor(90 ** 0.7 * avg ** 0.3 * (1 - 0.04 * (e.curvature ?? 0)) + 0.5));
    if (e.speed_limit === "unlimited" && cl > 1) return avg;
    if (L <= 50 || (ramp && cl === 0 && L > 100)) return avg;
    return Math.min(L, Math.max(avg, Math.floor((ramp ? Math.sqrt(Math.min(L, 100) * avg) : L ** 0.7 * avg ** 0.3) + 0.5)));
  };
  const list = [...pick.values()], all = [];
  const done = await pool(list, async ({ why, x }) => {
    const t = {}; for (const [k, u, s] of [["oldOld", 0, 0], ["oldNew", 1, 0], ["newOld", 0, 1], ["newNew", 1, 1]]) t[k] = await trace(URLS[u], x.r[s].shapes);
    const min = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.edges.reduce((n, e) => n + e.length / Math.max(e.speed, 1), 0) * 60])), km = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.edges.reduce((n, e) => n + e.length, 0)]));
    // the same roads on both graphs: the live route's and the new one's ways
    const ways = []; for (const [o, n] of [["oldOld", "oldNew"], ["newOld", "newNew"]]) { const [a, b] = [byWay(t[o]), byWay(t[n])]; for (const [id, e] of b) { const f = a.get(id); if (!f || f.km < 0.02 || Math.abs(f.km / e.km - 1) > 0.05) continue; const v0 = f.km / f.h, v1 = e.km / e.h; ways.push({ side: n, id, c: x.c, class: e.road_class, use: e.use, limit: e.speed_limit ?? null, limit0: f.speed_limit ?? null, density: e.density, curve: e.curvature ?? 0, surface: e.surface, name: e.names?.[0], km: e.km, v0, v1, want: e.km / e.edges.reduce((n, d) => n + d.length / rule(d, v0), 0), tagged: e.speed_type === "tagged" && !e.speed_limit, straight: Math.max(v0, 90 ** 0.7 * v0 ** 0.3), dmin: (e.km / v1 - e.km / v0) * 60 }); } }
    const groups = {}; for (const w of ways.filter((w) => w.side === "newNew")) { const k = `${w.class}${w.use === "road" ? "" : ` ${w.use}`}, limit ${w.limit ?? `none, density ${w.density > 3 ? "town" : "country"}`}`; const g = (groups[k] ??= { km: 0, h0: 0, h1: 0, off: 0 }); g.km += w.km; g.h0 += w.km / w.v0; g.h1 += w.km / w.v1; if (Math.abs(w.v1 - w.want) > 4) g.off += w.dmin; }
    all.push(...ways); return { why, c: x.c, name: label(x.p), p: x.p, trip: x.r.map((r) => ({ km: r.km, min: r.min, ferry: r.ferry })), min, km, groups, missing: Object.values(t).map((v) => v.missing) };
  }, 4);
  writeFileSync("why.json", JSON.stringify(done)); writeFileSync("ways.json", JSON.stringify(all.filter((w) => Math.abs(w.v1 - w.want) > 4 || w.km > 2)));
  const uniq = [...new Map(all.map((w) => [`${w.id} ${w.v1.toFixed(0)}`, w])).values()], km = (v) => v.reduce((n, w) => n + w.km, 0), offs = uniq.filter((w) => Math.abs(w.v1 - w.want) > 4);
  say(`## Does each road have the speed of the rule?\n\n${uniq.length} roads, ${km(uniq).toFixed(0)} km, of ${done.length} trips. Within 4 km/h of the rule: ${(100 * (1 - km(offs) / km(uniq))).toFixed(1)} % of the km.\n\n| off, by class, limit | km | typical speed live → new, the rule says | countries |\n|---|---|---|---|`);
  const by = {}; for (const w of offs) (by[`${w.class} ${w.use}, limit ${w.limit}`] ??= []).push(w);
  for (const [k, v] of Object.entries(by).sort((a, b) => km(b[1]) - km(a[1])).slice(0, 25)) say(`| ${k} | ${km(v).toFixed(0)} | ${med(v.map((w) => w.v0)).toFixed(0)} → ${med(v.map((w) => w.v1)).toFixed(0)}, ${med(v.map((w) => w.want)).toFixed(0)} | ${Object.entries(v.reduce((m, w) => ({ ...m, [w.c]: (m[w.c] ?? 0) + w.km }), {})).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c, n]) => `${c} ${n.toFixed(0)}`).join(", ")} |`);
  say(`\nLongest of them: ${offs.sort((a, b) => b.km - a.km).slice(0, 25).map((w) => `${w.c} way ${w.id} ${w.name ?? ""} ${w.class} ${w.use} ${w.km.toFixed(1)} km, limit ${w.limit} (live ${w.limit0}), ${w.v0.toFixed(0)} → ${w.v1.toFixed(0)}, rule ${w.want.toFixed(0)}`).join("; ")}`);
  for (const [title, k] of [["The 10 biggest changes of the time, in per cent (trips of 5 minutes and more)", "ratio"], ["The 10 that got longer the most", "longer"], ["The 10 biggest in minutes", "minutes"]]) {
    say(`\n## ${title}\n`);
    for (const d of done.filter((d) => d.why.includes(k)).sort((a, b) => k === "minutes" ? Math.abs(b.trip[1].min - b.trip[0].min) - Math.abs(a.trip[1].min - a.trip[0].min) : Math.abs(Math.log(b.trip[1].min / b.trip[0].min)) - Math.abs(Math.log(a.trip[1].min / a.trip[0].min)))) {
      say(`- **${d.c} ${d.name}** ${d.trip[0].km.toFixed(1)} km ${d.trip[0].min.toFixed(0)} min → ${d.trip[1].km.toFixed(1)} km ${d.trip[1].min.toFixed(0)} min (${pct(d.trip[1].min / d.trip[0].min)})${d.trip.some((t) => t.ferry) ? ` ferry ${d.trip.map((t) => t.ferry).join(" → ")}` : ""}. Roads only: live way ${d.min.oldOld.toFixed(0)} → ${d.min.oldNew.toFixed(0)} min, new way ${d.min.newOld.toFixed(0)} → ${d.min.newNew.toFixed(0)} min. ${d.p.slice(1, 3)} to ${d.p.slice(4, 6)}`);
      for (const [g, v] of Object.entries(d.groups).sort((a, b) => Math.abs(b[1].h1 - b[1].h0) - Math.abs(a[1].h1 - a[1].h0)).slice(0, 4)) say(`  - ${g}: ${v.km.toFixed(1)} km, ${(v.km / v.h0).toFixed(0)} → ${(v.km / v.h1).toFixed(0)} km/h, ${((v.h1 - v.h0) * 60).toFixed(1)} min${Math.abs(v.off) > 0.5 ? `, of it not by the rule ${v.off.toFixed(1)}` : ""}`);
    }
  }
  save();
} else if (mode === "eco") {
  const got = await pool(eco, async (p) => ({ p, r: await Promise.all(URLS.flatMap((u) => [undefined, 100].map(async (top) => sum(await post(u, "route", { ...body("auto", p), costing_options: auto(top && { top_speed: top }) }))))) }));
  writeFileSync("eco.json", JSON.stringify(got)); const ok = got.filter((g) => g.r.every((r) => !r.error)), share = (r) => r.fast / r.km;
  say(`## Eco (top_speed 100), ${ok.length} trips of 100 to 700 km\n\n| | live, normal | live, eco | new, normal | new, eco |\n|---|---|---|---|---|`);
  const row = (n, f, t) => say(`| ${n} | ${[0, 1, 2, 3].map((i) => t(f(i))).join(" | ")} |`);
  row("share of the km on motorways and similar, all trips", (i) => ok.reduce((n, g) => n + g.r[i].fast, 0) / ok.reduce((n, g) => n + g.r[i].km, 0), (v) => `${(100 * v).toFixed(1)} %`); row("km", (i) => ok.reduce((n, g) => n + g.r[i].km, 0), (v) => v.toFixed(0)); row("hours", (i) => ok.reduce((n, g) => n + g.r[i].min, 0) / 60, (v) => v.toFixed(1));
  say("\nEco leaves the motorway most, on the new graph (share normal → eco; live the same way):");
  for (const g of ok.sort((a, b) => share(a.r[3]) - share(a.r[2]) - (share(b.r[3]) - share(b.r[2]))).slice(0, 10)) say(`- ${label(g.p)}: ${[0, 1, 2, 3].map((i) => `${(100 * share(g.r[i])).toFixed(0)} % ${g.r[i].km.toFixed(0)} km ${g.r[i].min.toFixed(0)} min`).join(" / ")}`); save();
} else if (mode === "islands") {
  const R = [["Tenerife", "Santa Cruz", 28.4682, -16.2546, "La Laguna", 28.4853, -16.3167], ["Tenerife", "Santa Cruz", 28.4682, -16.2546, "Adeje", 28.1227, -16.726], ["Gran Canaria", "Las Palmas", 28.1235, -15.4363, "Maspalomas", 27.7606, -15.586], ["El Hierro", "Valverde", 27.8063, -17.9158, "La Restinga", 27.6402, -17.9829], ["Lanzarote", "Arrecife", 28.963, -13.5477, "Playa Blanca", 28.8644, -13.8283], ["Fuerteventura", "Puerto del Rosario", 28.5004, -13.8627, "Morro Jable", 28.0508, -14.3517], ["La Palma", "Santa Cruz de la Palma", 28.6835, -17.7642, "Los Llanos", 28.6585, -17.9182], ["La Gomera", "San Sebastián", 28.0916, -17.1133, "Valle Gran Rey", 28.0966, -17.335], ["Madeira", "Funchal", 32.6489, -16.9084, "Santana", 32.8054, -16.8838], ["Porto Santo", "Vila Baleira", 33.0606, -16.3355, "Norte", 33.0733, -16.35], ["São Miguel", "Ponta Delgada", 37.7394, -25.6687, "Furnas", 37.7728, -25.3047], ["Flores", "Santa Cruz", 39.4539, -31.1287, "Lajes", 39.3797, -31.1764], ["Terceira", "Angra", 38.6549, -27.2176, "Praia da Vitória", 38.7333, -27.0667], ["Pico", "Madalena", 38.5364, -28.5266, "Lajes do Pico", 38.3966, -28.2559], ["Svalbard", "Longyearbyen", 78.2205, 15.65, "airport", 78.2461, 15.495], ["Svalbard", "Longyearbyen", 78.2205, 15.65, "Adventdalen", 78.19, 15.86]];
  const ONLY = [["ferry", "Huelva", 37.2614, -6.9447, "Santa Cruz", 28.4682, -16.2546, 1800], ["mainland", "Madrid", 40.4168, -3.7038, "Sevilla", 37.3891, -5.9845, 600], ["mainland", "Lisboa", 38.7223, -9.1393, "Porto", 41.1579, -8.6291, 400], ["mainland", "Oslo", 59.9139, 10.7522, "Bergen", 60.3913, 5.3221, 700]], NONE = [["no way", "Longyearbyen", 78.2205, 15.65, "Barentsburg", 78.0648, 14.2335], ["no way", "Longyearbyen", 78.2205, 15.65, "Tromsø", 69.6496, 18.956]];
  say("## The islands on the new graph\n\n| | | by | km | minutes | ferry | as the crow flies |\n|---|---|---|---|---|---|---|"); let bad = 0;
  const one = async (r, c, most) => { const p = r.slice(1, 7), s = sum(await post(URLS[1], "route", body(c, p))), d = crow(p), ok = most === 0 ? !!s.error : !s.error && s.km <= most; if (!ok) bad++; say(`| ${r[0]} | ${label(p)} | ${c} | ${s.error ?? s.km.toFixed(1)} | ${s.min?.toFixed(0) ?? ""} | ${s.ferry ? "yes" : ""} | ${d.toFixed(1)}${ok ? "" : " **look**"} |`); };
  for (const r of R) for (const c of ["auto", "bicycle", "pedestrian"]) await one(r, c, crow(r.slice(1, 7)) * 3.2 + 5);
  for (const r of ONLY) await one(r, "auto", r[7]); for (const r of NONE) await one(r, "auto", 0);
  say(`\n${bad} to look at`); save();
}
