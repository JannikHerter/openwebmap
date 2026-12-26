// both.mjs <name=port>…: the same answers with the two searches at once and one after the other?
// off: second_searches 0, on: 6, new: the default (2), main: the router on main
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
const at = Object.fromEntries(process.argv.slice(2).map((x) => x.split("=")));
const C = JSON.parse(readFileSync(new URL("c.txt", import.meta.url), "utf8").replace("const C = ", "").replace(";", ""));
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const rad = Math.PI / 180;
const km = (a, b) => 12742 * Math.asin(Math.sqrt(Math.sin(((b[0]-a[0])*rad)/2)**2 + Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin(((b[1]-a[1])*rad)/2)**2));
const near = (p) => [+(p[0] + (rnd()-0.5)*0.3).toFixed(5), +(p[1] + (rnd()-0.5)*0.4).toFixed(5)];
const trips = [];
const add = (kind, n, lo, hi, costing, time) => {
  for (let i = 0; i < n; ) {
    const a = near(C[Math.floor(rnd()*C.length)]), b = near(C[Math.floor(rnd()*C.length)]), d = km(a, b);
    if (d < lo || d > hi) continue;
    i++;
    // (a fixed time: the answers must not depend on the minute they are asked in)
    trips.push({ kind, body: { locations: [a, b].map(([lat, lon]) => ({ lat, lon })), costing, alternates: 2,
      costing_options: { [costing]: { use_tolls: 0.5, use_highways: 0.5, use_ferry: 0.5, speed_types: ["freeflow","constrained","predicted","current"] } },
      directions_options: { units: "kilometers" }, ...(time ? { date_time: { type: 1, value: "2026-12-29T10:00" } } : {}) } });
  }
};
add("car 500-1000 km", 240, 505, 995, "auto", true);
add("truck 300-1000 km, no time", 131, 300, 995, "truck", false);
add("car 20-500 km, no time", 60, 20, 495, "auto", false);
// from islands without ferries: no way, so one search stops the other and both are asked again
const islands = [[39.58,2.66,39.47,-0.38], [41.92,8.74,43.3,5.37], [39.22,9.12,41.9,12.5], [57.64,18.3,59.33,18.07], [35.34,25.14,37.98,23.73], [55.1,14.7,55.68,12.57]];
for (let i = 0; i < 30; i++) { const [a, b, c, d] = islands[i % 6], p = [near([a, b]), near([c, d])].map(([lat, lon]) => ({ lat, lon })); trips.push({ kind: "no way", body: { ...trips[371].body, locations: i % 2 ? p : p.reverse(), costing_options: { auto: { exclude_ferries: true } } } }); }
const pid = Object.fromEntries(Object.keys(at).map((n) => [n, execFileSync("docker", ["inspect", "-f", "{{.State.Pid}}", n]).toString().trim()]));
const threads = (n) => readdirSync(`/proc/${pid[n]}/task`).length;
// asks all trips with some at once, watches the threads meanwhile
const all = async (n, clients, list = trips) => {
  const idle = threads(n), answers = [], ms = [], todo = [...list.entries()].reverse(), start = performance.now();
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, threads(n) - idle); }, 2);
  await Promise.all(Array.from({ length: clients }, async () => { for (let x; (x = todo.pop()); ) {
    const s = performance.now(), j = await (await fetch(`http://127.0.0.1:${at[n]}/route`, { method: "POST", body: JSON.stringify(x[1].body) })).json();
    ms[x[0]] = performance.now() - s;
    answers[x[0]] = j.trip ? JSON.stringify([j.trip, ...(j.alternates ?? []).map((a) => a.trip)].map((t) => [t.summary.cost, t.summary.time, t.summary.length, t.legs[0].shape])) : `no: ${j.error}`;
  } }));
  clearInterval(watch);
  return { answers, ms, most, s: (performance.now() - start) / 1000 };
};
const runs = {};
for (const n of Object.keys(at)) await all(n, 4); // (reads the files)
for (const [label, n, clients] of [["main, 1 at once", "main", 1], ["off, 1 at once", "off", 1], ["on, 1 at once", "on", 1], ["new, 1 at once", "new", 1],
  ["main, 6 at once", "main", 6], ["off, 6 at once", "off", 6], ["on, 6 at once", "on", 6], ["new, 6 at once", "new", 6]]) runs[label] = await all(n, clients);
// requests given up half-way, then again: are the places free again?
let gone = 0;
for (let i = 0; i < 150; i++) await Promise.all([0, 1, 2, 3, 4, 5].map((k) => fetch(`http://127.0.0.1:${at.new}/route`, { method: "POST", signal: AbortSignal.timeout(5 + ((i * 37 + k * 53) % 200)), body: JSON.stringify(trips[(i * 6 + k) % 240].body) }).then((r) => r.text()).catch(() => { gone++; })));
const last = "new after requests given up and trips without a way, 6 at once";
for (let i = 0; i < 5; i++) await all("new", 6, trips.slice(431));
runs[last] = await all("new", 6);
const q = (v, p) => [...v].sort((a, b) => a - b)[Math.floor(p * (v.length - 1))].toFixed(0);
const base = runs["off, 1 at once"].answers, way = base.filter((a) => !a.startsWith("no")).length;
console.log(`${trips.length} trips, ${way} with a way, ${base.filter((a) => a.startsWith("[") && JSON.parse(a).length > 1).length} with an alternative\n\n| | second threads at once, at most | other answers than one after the other | ms: median | 95 % | all, s |\n|---|---|---|---|---|---|`);
for (const [label, r] of Object.entries(runs)) console.log(`| ${label} | ${r.most} | ${r.answers.filter((a, i) => a !== base[i]).length} | ${q(r.ms, .5)} | ${q(r.ms, .95)} | ${r.s.toFixed(1)} |`);
for (const [k, from, to] of [["car 500-1000 km", 0, 240], ["truck", 240, 371], ["car below 500 km", 371, 431], ["no way", 431, 461]]) console.log(`\n${k}, median / 95 % ms: ${Object.entries(runs).map(([l, r]) => `${l} ${q(r.ms.slice(from, to), .5)} / ${q(r.ms.slice(from, to), .95)}`).join("; ")}. Other answers than main's: ${runs["new, 1 at once"].answers.slice(from, to).filter((a, i) => a !== runs["main, 1 at once"].answers[from + i]).length}`);
const none = base.slice(431).filter((a) => a.startsWith("no")).length;
console.log(`\n${gone} of 900 requests given up, ${none} of 30 island trips without a way: ${[...new Set(base.slice(431).filter((a) => a.startsWith("no")))].join("; ")}`);
if (!gone || !none || runs[last].most < 2 || runs["off, 6 at once"].most > 0) { console.log("\nA PLACE IS LOST, OR THE CASES DIDN'T HAPPEN"); process.exitCode = 1; }
// main has the same costing here: is every first route that differs cheaper?
for (const [k, from, to] of [["cars 500-1000 km", 0, 240], ["trucks", 240, 371], ["cars below 500 km", 371, 431]]) {
  const cost = (l, i) => (runs[l].answers[i].startsWith("[") ? JSON.parse(runs[l].answers[i])[0][0] : NaN), d = [];
  for (let i = from; i < to; i++) if (runs["new, 1 at once"].answers[i] !== runs["main, 1 at once"].answers[i]) d.push(100 * (cost("new, 1 at once", i) / cost("main, 1 at once", i) - 1));
  console.log(`\n${k}: ${d.length} answers other than main's. First route cheaper: ${d.filter((x) => x < -0.001).length}, dearer: ${d.filter((x) => x > 0.001).length}, from ${Math.min(0, ...d).toFixed(2)} to ${Math.max(0, ...d).toFixed(2)} %`);
}
writeFileSync("runs.json", JSON.stringify(Object.fromEntries(Object.entries(runs).map(([l, r]) => [l, { ms: r.ms, most: r.most, costs: r.answers.map((a) => (a.startsWith("[") ? JSON.parse(a).map((x) => x.slice(0, 3)) : a)) }]))));
if (Object.entries(runs).some(([l, r]) => !l.startsWith("main") && r.answers.some((a, i) => a !== base[i]))) { console.log("\nANSWERS DIFFER"); process.exitCode = 1; }
