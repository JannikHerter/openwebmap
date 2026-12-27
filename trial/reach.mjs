// The transit service as it is on main, with Paris: what one travel-time area costs, and what other
// people's plans notice while 0, 1, 4 and 8 people ask for areas without a pause.
import { readFileSync } from "node:fs";
const [base, cgM, cgT] = process.argv.slice(2);
const time = Date.parse("2027-01-05T07:00:00Z"); // a Tuesday, 8:00
const med = (a, p = 0.5) => a.length ? Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]) : NaN;
let ip = 0;
const client = () => { ip++; return { "x-client-ip": `11.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}` }; };
const cpu = (cg) => Number(/usage_usec (\d+)/.exec(readFileSync(`${cg}/cpu.stat`, "utf8"))[1]) / 1e6;
const mib = (cg, f) => Math.round(Number(readFileSync(`${cg}/${f}`, "utf8")) / 1048576);
const anon = (cg) => Math.round(Number(/^anon (\d+)/m.exec(readFileSync(`${cg}/memory.stat`, "utf8"))[1]) / 1048576);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
async function area(lat, lon, contours) {
  const t = performance.now();
  const r = await fetch(`${base}/api/v1/reach?${new URLSearchParams({ lat, lon, time, contours })}`, { headers: client() });
  const body = await r.text();
  return { ms: performance.now() - t, status: r.status, kB: Math.round(body.length / 1024), n: r.ok ? JSON.parse(body).features.length : 0, body };
}
const cities = {
  "Paris Châtelet": [48.8586, 2.3472], "Paris Gare du Nord": [48.8803, 2.3553], "La Défense": [48.8918, 2.238], Versailles: [48.8, 2.129],
  "Berlin Hbf": [52.5251, 13.3694], "Zürich HB": [47.3782, 8.5402],
};
console.log("## One area, nobody else there\n\n| from | up to | seconds (3 places near) | MOTIS CPU s each | service CPU s each | kB | MOTIS heap / service memory MiB |\n|---|---|---|---|---|---|---|");
for (const contours of ["10,20,30", "20,40,60", "30,60,90"]) for (const [name, [lat, lon]] of Object.entries(cities)) {
  const m = cpu(cgM), s = cpu(cgT), all = [];
  for (let i = 0; i < 3; i++) all.push(await area(lat + i * 0.0007, lon, contours));
  const bad = all.find((a) => a.status !== 200 || !a.n);
  console.log(`| ${name} | ${contours.split(",").at(-1)} min | ${all.map((a) => (a.ms / 1000).toFixed(1)).join(" ")} | ${((cpu(cgM) - m) / 3).toFixed(1)} | ${((cpu(cgT) - s) / 3).toFixed(1)} | ${all[0].kB} | ${anon(cgM)} / ${mib(cgT, "memory.current")} |${bad ? ` ${bad.status} ${bad.body.slice(0, 200)}` : ""}`);
}
const B = [[52.4811, 13.4354], [52.5251, 13.3694], [52.5065, 13.3323], [52.5490, 13.4133], [52.4570, 13.3220], [52.5130, 13.4540], [52.5350, 13.1970], [52.4430, 13.5700]];
const Z = [[47.3782, 8.5402], [47.4115, 8.5441], [47.3663, 8.5485], [47.3916, 8.4885], [47.3560, 8.5580], [47.4500, 8.5640]];
const P = [[48.8586, 2.3472], [48.8918, 2.2380], [48.8443, 2.3735], [48.8323, 2.3556], [48.8800, 2.3550], [48.8500, 2.2900]];
const pairs = (l) => l.flatMap((a, i) => [1, 2, 3].map((d) => [a, l[(i + d) % l.length]]));
const kinds = { Berlin: pairs(B), Zürich: pairs(Z), Paris: pairs(P), "Berlin–Zürich": [[B[1], Z[0]], [Z[0], B[1]], [B[4], Z[2]], [Z[3], B[5]]] };
const jobs = Array.from({ length: 24 }, (_, i) => Object.entries(kinds).map(([k, l]) => [k, ...l[i % l.length]])).flat();
async function phase(askers, contours, S = 40) {
  const end = Date.now() + S * 1000, got = [], ms = {}, bad = {};
  const m = cpu(cgM), s = cpu(cgT); let i = 0;
  const asker = async () => { while (Date.now() < end) { got.push(await area(48.8566 + (rnd() - 0.5) * 0.06, 2.3522 + (rnd() - 0.5) * 0.1, contours)); if (got.at(-1).status !== 200) await new Promise((r) => setTimeout(r, 500)); } };
  const planner = async () => {
    while (Date.now() < end) {
      const [k, a, b] = jobs[i++ % jobs.length], t = performance.now();
      const r = await fetch(`${base}/api/v6/plan?${new URLSearchParams({ fromPlace: a.join(), toPlace: b.join(), time: new Date(time + (i % 7) * 600000).toISOString() })}`, { headers: client() });
      const body = await r.text();
      if (r.ok && JSON.parse(body).itineraries.length) (ms[k] ??= []).push(performance.now() - t); else bad[r.status] = (bad[r.status] ?? 0) + 1;
    }
  };
  await Promise.all([...Array.from({ length: askers }, asker), planner(), planner()]);
  const ok = got.filter((g) => g.status === 200), no = {};
  for (const g of got) if (g.status !== 200) no[g.status] = (no[g.status] ?? 0) + 1;
  console.log(`| ${askers} | ${askers ? `${contours.split(",").at(-1)} min` : "-"} | ${Object.keys(kinds).map((k) => `${med(ms[k] ?? [])} / ${med(ms[k] ?? [], 0.9)}`).join(" | ")} | ${Object.values(ms).flat().length}${Object.keys(bad).length ? ` (failed ${JSON.stringify(bad)})` : ""} | ${ok.length}${Object.keys(no).length ? `, refused ${JSON.stringify(no)}` : ""} | ${askers ? `${(med(ok.map((g) => g.ms)) / 1000).toFixed(1)} / ${(Math.max(...ok.map((g) => g.ms)) / 1000).toFixed(1)}` : ""} | ${((cpu(cgM) - m) / S).toFixed(1)} / ${((cpu(cgT) - s) / S).toFixed(1)} |`);
}
console.log(`\n## Two people plan without a pause while others ask for areas in Paris (40 s each)\n\n| asking at once | area | ${Object.keys(kinds).map((k) => `${k} ms, median / 90 %`).join(" | ")} | plans | areas | s per area, median / longest | cores MOTIS / service |\n|---|---|---|---|---|---|---|---|---|---|`);
await phase(0, "", 30); // warm
for (const [n, c] of [[0, ""], [1, "20,40,60"], [4, "20,40,60"], [8, "20,40,60"], [0, ""], [1, "30,60,90"], [4, "30,60,90"], [8, "30,60,90"], [16, "30,60,90"], [0, ""]]) await phase(n, c);
console.log(`\nMemory at most: MOTIS ${mib(cgM, "memory.peak")} MiB with page cache, service ${mib(cgT, "memory.peak")} MiB. MOTIS heap now ${anon(cgM)} MiB. ${readFileSync(`${cgT}/memory.events`, "utf8").match(/oom_kill \d+/)}, MOTIS ${readFileSync(`${cgM}/memory.events`, "utf8").match(/oom_kill \d+/)}`);
