// ask.ts OUT QUESTIONS TURNS NAME=PORT=CGROUP…: the same questions to several MOTIS servers in turns, as the transit service
// asks them: a first search with the walks between stops, then withoutPointlessWalks (its own code) with searches without them.
// The first turn only warms up. Per question: the least CPU of the counted turns, the median time.
import { readFileSync, writeFileSync } from "node:fs";
import type { MotisItinerary } from "../apps/transit/src/motis.ts";
import { withoutPointlessWalks } from "../apps/transit/src/transfers.ts";

const [out, file, turns, ...rest] = process.argv.slice(2) as [string, string, string, ...string[]];
const servers = rest.map((s) => {
  const [name, port, cgroup] = s.split("=") as [string, string, string];
  return { name, api: `http://127.0.0.1:${port}/api`, cgroup };
});
const cpuMs = (cgroup: string) =>
  Number(/usage_usec (\d+)/.exec(readFileSync(`${cgroup}/cpu.stat`, "utf8"))?.[1]) / 1000;
type P = [number, number];
const dist = (a: P, b: P) =>
  Math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * Math.cos((a[0] * Math.PI) / 180));
async function offsets(api: string, p: P, r: number) {
  const dy = r / 111195;
  const dx = dy / Math.cos((p[0] * Math.PI) / 180);
  const res = await fetch(`${api}/v6/map/stops?min=${p[0] - dy},${p[1] - dx}&max=${p[0] + dy},${p[1] + dx}&grouped=false`);
  const stops = (res.ok ? await res.json() : []) as Array<{ lat: number; lon: number; stopId: string }>;
  return stops
    .map((s) => ({ d: dist(p, [s.lat, s.lon]), id: s.stopId }))
    .filter((s) => s.d <= r)
    .sort((a, b) => a.d - b.d)
    .map((s) => ({ stopId: s.id, duration: Math.trunc((s.d * 1.3) / 1.2 / 60 + 1) * 60, mode: "WALK" }));
}
interface Q { key: string; a: P; b: P; t: number; arr: boolean }
const n: Record<string, number> = {};
const questions: Q[] = readFileSync(file, "utf8").trim().split("\n").map((l) => {
  const [k, a, b, c, d, t, arr] = l.split(/\s+/) as [string, string, string, string, string, string, string];
  n[k] = (n[k] ?? 0) + 1;
  let time = Number(t);
  if (process.env.TODAY) {
    const now = Math.floor(Date.now() / 1000) + 600;
    time = now + ((((time - now) % 86400) + 86400) % 86400);
  }
  return { key: `${k}-${n[k]}`, a: [Number(a), Number(b)], b: [Number(c), Number(d)], t: time, arr: arr === "1" };
});
const get = async (url: string, body: unknown) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(900_000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()) as { itineraries: MotisItinerary[] };
};
const asked = new Map<string, { base: URLSearchParams; body: unknown }>();
for (const s of servers)
  for (const q of questions) {
    const walk = q.key.startsWith("walk") ? 2700 : 900;
    const base = new URLSearchParams({
      fromPlace: q.a.join(","), toPlace: q.b.join(","), arriveBy: String(q.arr), language: "en", numItineraries: "5",
      searchWindow: "3600", detailedTransfers: "false", joinInterlinedLegs: "false", directModes: "",
      time: new Date(q.t * 1000).toISOString(), maxPreTransitTime: String(walk), maxPostTransitTime: String(walk),
    });
    asked.set(`${s.name} ${q.key}`, { base, body: { fromOffsets: await offsets(s.api, q.a, walk), toOffsets: await offsets(s.api, q.b, walk) } });
  }
async function plan(s: (typeof servers)[number], q: Q) {
  const { base, body } = asked.get(`${s.name} ${q.key}`) as { base: URLSearchParams; body: unknown };
  const search = (walks: boolean) => (p: URLSearchParams) => {
    const u = new URLSearchParams(p);
    u.set("useRoutedTransfers", String(walks));
    return get(`${s.api}/v6/plan?${u}`, body);
  };
  let more = 0;
  const first = await search(true)(base);
  const trips = await withoutPointlessWalks(first.itineraries, base, new Date(q.t * 1000), (p) => {
    more++;
    return search(false)(p);
  });
  return { trips, more };
}
interface R { cpu: number[]; time: number[]; more: number; trips?: unknown; error?: string }
const results: Record<string, Record<string, R>> = {};
// (the first search of a profile and direction computes something once)
for (const arr of [false, true])
  for (const s of servers) {
    const q = questions.find((x) => x.arr === arr);
    if (!q) continue;
    const t = performance.now();
    await plan(s, q).catch((e) => console.log(`${s.name}: ${e}`));
    console.log(`first: ${s.name} ${arr ? "arrive" : "depart"} ${((performance.now() - t) / 1000).toFixed(1)} s`);
  }
for (let turn = 0; turn < Number(turns); turn++) {
  for (const q of questions)
    for (let i = 0; i < servers.length; i++) {
      const s = servers[(i + turn) % servers.length] as (typeof servers)[number];
      const r = ((results[s.name] ??= {})[q.key] ??= { cpu: [], time: [], more: 0 });
      const c = cpuMs(s.cgroup);
      const t = performance.now();
      try {
        const { trips, more } = await plan(s, q);
        r.more = more;
        r.trips = trips.map((it) => ({
          start: Date.parse(it.startTime) / 60000, end: Date.parse(it.endTime) / 60000, transfers: it.transfers,
          walk: Math.round(it.legs.reduce((sum, l) => sum + (l.mode === "WALK" ? l.duration / 60 : 0), 0)),
          rides: it.legs.filter((l) => l.tripId).map((l) => l.tripId),
        }));
      } catch (e) {
        r.error = String(e);
      }
      if (turn) {
        r.cpu.push(cpuMs(s.cgroup) - c);
        r.time.push(performance.now() - t);
      }
    }
  console.log(`turn ${turn}`);
}
writeFileSync(`${out}/results.json`, JSON.stringify(results));
const sorted = (x: number[]) => [...x].sort((a, b) => a - b);
const at = (x: number[], p: number) => sorted(x)[Math.min(x.length - 1, Math.floor(p * x.length))] ?? 0;
const groups: Record<string, string[]> = { all: questions.map((q) => q.key) };
for (const q of questions) (groups[q.key.split("-")[0] as string] ??= []).push(q.key);
const firstName = servers[0]?.name as string;
const f = (x: number, w = 7) => x.toFixed(1).padStart(w);
for (const [g, keys] of Object.entries(groups))
  for (const s of servers) {
    const rs = keys.map((k) => results[s.name]?.[k] as R);
    const cpu = rs.map((r) => Math.min(...r.cpu));
    const time = rs.map((r) => at(r.time, 0.5));
    const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
    const ref = sum(keys.map((k) => Math.min(...(results[firstName]?.[k] as R).cpu)));
    console.log(
      `${g.padEnd(8)} ${String(keys.length).padStart(4)} ${s.name.padEnd(10)} CPU ${(sum(cpu) / ref).toFixed(3)} x, p50 ${f(at(cpu, 0.5))} p95 ${f(at(cpu, 0.95))} max ${f(at(cpu, 1))} ms | time p50 ${f(at(time, 0.5))} p95 ${f(at(time, 0.95))} max ${f(at(time, 1))} ms | asked again ${rs.filter((r) => r.more).length}, errors ${rs.filter((r) => r.error).length}, no trip ${rs.filter((r) => !r.error && !(r.trips as unknown[])?.length).length}`,
    );
  }
