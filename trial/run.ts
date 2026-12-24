// node trial/run.ts questions|record|serial|cancel|load
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { type Asked, cgroup, http, memory, motis, MotisProxy, mulberry, pct, planPath, type Question, service, sh, sleep, valhalla, valhallaProxy, W } from "./lib.ts";

const mode = process.argv[2];
const say = (s: string) => { console.log(s); appendFileSync("out/summary.txt", `${s}\n`); };
const D = Math.PI / 180;
const dist = (a: number[], b: number[]) => Math.hypot((a[0]! - b[0]!) * 111195, (a[1]! - b[1]!) * 111195 * Math.cos(a[0]! * D));
const move = (p: number[], m: number, angle: number): [number, number] => [p[0]! + (m * Math.cos(angle)) / 111195, p[1]! + (m * Math.sin(angle)) / 111195 / Math.cos(p[0]! * D)];

async function questions() {
  await motis("explore", "w/new", 18200, "8g");
  const rand = mulberry(786);
  const stops = async (p: number[], r: number) => {
    const a = move(p, r * Math.SQRT2, 1.25 * Math.PI), b = move(p, r * Math.SQRT2, 0.25 * Math.PI);
    const res = await http(18200, "GET", `/api/v6/map/stops?min=${a.join()}&max=${b.join()}&grouped=false`);
    const l = JSON.parse(res.body.toString());
    return (Array.isArray(l) ? l : []).filter((s: any) => dist(p, [s.lat, s.lon]) <= r) as Array<{ lat: number; lon: number }>;
  };
  const days = ["2026-12-27", "2026-12-28", "2026-12-30", "2027-01-03", "2027-01-04", "2027-01-12", "2027-01-13", "2027-01-14"];
  const when = () => new Date(Date.parse(`${days[Math.floor(rand() * days.length)]}T05:00:00Z`) + Math.floor(rand() * 15 * 60) * 60_000).toISOString();
  const out: Question[] = [
    { id: "known-1", from: [48.2349, 9.4022], to: [48.4966, 9.2094], time: "2027-01-03T08:00:00Z", arriveBy: false },
    { id: "known-2", from: [48.4966, 9.2094], to: [48.2349, 9.4022], time: "2027-01-03T12:00:00Z", arriveBy: false },
    { id: "known-3", from: [48.2349, 9.4022], to: [48.4966, 9.2094], time: "2027-01-12T11:00:00Z", arriveBy: true },
    { id: "known-4", from: [48.2349, 9.4022], to: [52.525, 13.369], time: "2027-01-03T08:00:00Z", arriveBy: false },
  ];
  // villages: a point with a few stops within 2 km, to near a stop 8 to 40 km away
  const few = !!process.env.LOCAL;
  const boxes: Array<[string, number, number, number, number, number]> = few ? [["de", 47.7, 49.9, 8.0, 10.5, 3]] : [["de", 47.7, 53.9, 7.0, 13.5, 110], ["fr", 43.5, 50.3, -0.5, 6.8, 50], ["ch", 46.4, 47.6, 6.9, 9.3, 12], ["nl", 51.5, 53.2, 5.0, 6.7, 12], ["cz", 49.0, 50.4, 13.5, 17.5, 16]];
  for (const [c, s, n, w, e, count] of boxes)
    for (let i = 0; i < count; ) {
      const p: [number, number] = [s + rand() * (n - s), w + rand() * (e - w)];
      const near = await stops(p, 2500);
      if (near.length < 1 || near.length > 24 || !near.some((x) => dist(p, [x.lat, x.lon]) < 1100)) continue;
      const far = await stops(move(p, 8000 + rand() * 32000, rand() * 2 * Math.PI), 2500);
      if (!far.length) continue;
      const t = far[Math.floor(rand() * far.length)]!;
      i++;
      out.push({ id: `village-${c}-${i}`, from: p, to: move([t.lat, t.lon], rand() * 600, rand() * 7), time: when(), arriveBy: rand() < 0.25, page: i % 4 === 0 });
    }
  const cities: Array<[string, number, number, number]> = [["berlin", 52.52, 13.4, 9000], ["hamburg", 53.55, 10.0, 7000], ["muenchen", 48.14, 11.57, 7000], ["koeln", 50.94, 6.95, 6000], ["frankfurt", 50.11, 8.68, 5500], ["stuttgart", 48.78, 9.18, 5000], ["leipzig", 51.34, 12.37, 5000], ["nuernberg", 49.45, 11.08, 4500], ["amsterdam", 52.37, 4.89, 5500], ["rotterdam", 51.92, 4.48, 5000], ["zuerich", 47.37, 8.54, 4500], ["praha", 50.08, 14.43, 6000], ["marseille", 43.3, 5.39, 5000], ["lille", 50.63, 3.06, 4500], ["bordeaux", 44.84, -0.58, 5000], ["nantes", 47.22, -1.55, 4500]];
  for (const [c, lat, lon, r] of few ? cities.slice(3, 4) : cities)
    for (let i = 1; i <= (few ? 2 : 7); ) {
      const a = move([lat, lon], Math.sqrt(rand()) * r, rand() * 7), b = move([lat, lon], Math.sqrt(rand()) * r, rand() * 7);
      if (dist(a, b) < 1800) continue;
      out.push({ id: `big-${c}-${i}`, from: a, to: b, time: when(), arriveBy: rand() < 0.25, page: i === 1 });
      i++;
    }
  // the questions France was measured with
  const n: Record<string, number> = {};
  for (const l of readFileSync("trial/q.txt", "utf8").trim().split("\n")) {
    const [s, a, b, c, d, t, arr] = l.split(" ") as string[];
    n[s!] = (n[s!] ?? 0) + 1;
    if (n[s!]! > (few ? 0 : s!.startsWith("in") ? 25 : 45)) continue;
    let time = Number(t);
    while (time > 1799179200) time -= 604800;
    out.push({ id: `${s}-${n[s!]}`, from: [Number(a), Number(b)], to: [Number(c), Number(d)], time: new Date(time * 1000).toISOString(), arriveBy: arr === "1" });
  }
  writeFileSync("out/questions.json", JSON.stringify(out));
  say(`${out.length} questions`);
}

const load = () => JSON.parse(readFileSync("out/questions.json", "utf8")) as Question[];
const set = (id: string) => id.split("-")[0]!;
const dirs: Record<string, string> = Object.fromEntries((process.env.SVCS ?? "main=../main new=.").split(" ").map((x) => x.split("=") as [string, string]));

async function record() {
  valhallaProxy(18300, 8002);
  new MotisProxy("record", 18210, () => 18200, false);
  const p = await service("record", dirs.main!, 18400, 18210, 18300);
  const qs = load(); let i = 0, failed = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let q = qs[i++]; q; q = qs[i++]) {
      const r = await http(18400, "GET", planPath(q)).catch(() => ({ status: 0 }));
      if (r.status !== 200) { failed++; continue; }
    }
  }));
  p.kill(); say(`recorded ${sh(`ls ${W}/valhalla-answers | wc -l`)} answers of Valhalla, ${sh(`du -sm ${W}/valhalla-answers | cut -f1`)} MB, ${failed} plans failed`);
}

/** One question at a time, one MOTIS search at a time: what each costs, and what is offered. */
async function serial() {
  delete dirs.before;
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : undefined;
  const shard = process.env.SHARD;
  const qs = load().filter((q, i) => (!only || only.test(q.id)) && (shard === undefined || i % 4 === Number(shard)));
  valhallaProxy(18300);
  const cg = await motis("one", "w/new", 18200, "6g");
  const names = Object.keys(dirs);
  const proxies = Object.fromEntries(names.map((n, i) => { const p = new MotisProxy(n, 18210 + i, () => 18200, true); p.cg = cg; if (n === "main") p.keep = "out/motis.jsonl"; return [n, p]; }));
  const ps = await Promise.all(names.map((n, i) => service(n, dirs[n]!, 18400 + i, 18210 + i, 18300)));
  const res: any[] = [];
  for (const [i, q] of qs.entries()) {
    const order = [...names.slice(i % names.length), ...names.slice(0, i % names.length)];
    // everything it reads is in memory before anything counts
    for (const n of names) { const k = proxies[n]!; const keep = k.keep; k.keep = undefined; k.q = "warm"; await http(18400 + names.indexOf(n), "GET", planPath(q)).catch(() => {}); k.keep = keep; }
    const row: any = { q };
    for (const n of order) {
      proxies[n]!.q = q.id;
      const r = await http(18400 + names.indexOf(n), "GET", planPath(q)).catch((e) => ({ status: 0, ms: 0, body: Buffer.from(String(e)) }));
      let j: any = {}; try { j = JSON.parse(r.body.toString()); } catch {}
      row[n] = { status: r.status, ms: r.ms, prev: j.previousPageCursor, next: j.nextPageCursor, direct: j.direct?.length, its: trips(j) };
      if (q.page && j.nextPageCursor) {
        proxies[n]!.q = `${q.id}+`;
        const r2 = await http(18400 + names.indexOf(n), "GET", planPath(q, q.arriveBy ? j.previousPageCursor : j.nextPageCursor)).catch(() => ({ body: Buffer.from("{}") }));
        const j2 = JSON.parse(r2.body.toString()); row[n].page2 = { prev: j2.previousPageCursor, next: j2.nextPageCursor, its: trips(j2) };
      }
    }
    res.push(row);
  }
  for (const p of ps) p.kill();
  const log = names.flatMap((n) => proxies[n]!.log.filter((l) => l.q !== "warm"));
  writeFileSync("out/serial.json.gz", gzipSync(JSON.stringify({ res, log })));
  sh("gzip -f out/motis.jsonl || true");
  report(res, log, names);
  say(`Valhalla: ${valhalla.hits} from the kept answers, ${valhalla.misses} missing`);
}
const trips = (j: any) => (j.itineraries ?? []).map((i: any) => ({ s: i.startTime, e: i.endTime, t: i.transfers, w: i.legs.filter((l: any) => l.mode === "WALK").map((l: any) => Math.round(l.duration / 60)), l: i.legs.filter((l: any) => l.mode !== "WALK").map((l: any) => `${l.mode}:${l.displayName ?? l.routeShortName}`).join(">") }));

function report(res: any[], log: Asked[], names: string[]) {
  const sets = [...new Set(res.map((r) => set(r.q.id)))];
  const sum = (n: string, s: string, far: boolean) => log.filter((l) => l.svc === n && set(l.q) === s && l.far === far).reduce((x, l) => x + l.cpu, 0);
  say("\nMOTIS' processor time, first page and extra searches (ms per plan), extra as a share of the first");
  for (const s of [...sets, "all"]) for (const n of names) {
    const ids = res.filter((r) => s === "all" || set(r.q.id) === s).length;
    const f = (far: boolean) => (s === "all" ? sets : [s]).reduce((x, y) => x + sum(n, y, far), 0) / ids;
    say(`${s.padEnd(8)} ${n.padEnd(6)} n=${String(ids).padStart(3)} first ${f(false).toFixed(0).padStart(6)} extra ${f(true).toFixed(0).padStart(6)} = ×${(f(true) / f(false)).toFixed(2)}  searches ${(log.filter((l) => l.svc === n && l.far && (s === "all" || set(l.q) === s)).length / ids).toFixed(2)}`);
  }
  const [a, ...others] = names;
  for (const b of others) {
    say(`\nOffered trips, ${a} → ${b}`);
    for (const s of sets) {
      let same = 0, lost = 0, more = 0, withLong = 0; const show: string[] = [];
      for (const r of res.filter((x) => set(x.q.id) === s)) for (const k of r[a!].page2 ? ["", "page2"] : [""]) {
        const x = (k ? r[a!].page2 : r[a!]).its, y = (k ? r[b].page2 : r[b])?.its ?? [];
        const key = (t: any) => `${t.s}|${t.e}|${t.t}|${t.w.reduce((p: number, q: number) => p + q, 0)}`;
        const long = (t: any) => t.w[0] > 15 || t.w.at(-1) > 15;
        if (x.some(long)) withLong++;
        const X = new Set(x.map(key)), Y = new Set(y.map(key));
        const l = x.filter((t: any) => !Y.has(key(t))), m = y.filter((t: any) => !X.has(key(t)));
        if (!l.length && !m.length) same++; else { lost += l.length; more += m.length; show.push(`   ${r.q.id}${k}: gone ${l.map((t: any) => `${key(t)} ${t.l}`).join("; ")} | new ${m.map((t: any) => `${key(t)} ${t.l}`).join("; ")}`); }
      }
      say(`${s.padEnd(8)} pages with a long walk ${withLong}, same ${same}, differ ${show.length} (trips gone ${lost}, new ${more})`);
      for (const l of show.slice(0, 6)) say(l);
    }
  }
}

/** Does a search that nobody waits for any more go on? */
async function cancel() {
  const cg = process.env.LOCAL ?? cgroup("one"); const cpu = () => Number(/usage_usec (\d+)/.exec(readFileSync(`${cg}/cpu.stat`, "utf8"))?.[1]) / 1000;
  const asked = readFileSync("out/heavy.json", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  for (const h of asked) {
    const body = JSON.stringify({ fromOffsets: h.from, toOffsets: h.to });
    const once = async (query: string, abort?: number) => {
      const c0 = cpu(), t0 = performance.now();
      const r = await http(18200, "POST", `/api/v6/plan${query}`, body, abort ?? 60_000).then((x) => `${x.status}, ${JSON.parse(x.body.toString()).itineraries?.length} trips`, () => "given up");
      const ms = performance.now() - t0; let last = cpu();
      for (;;) { await sleep(400); const now = cpu(); if (now - last < 20) break; last = now; }
      return `${ms.toFixed(0)} ms (${r}), ${(last - c0).toFixed(0)} ms of processor time`;
    };
    const q = h.query as string;
    say(`\n${h.q}: whole ${await once(q)}\n   given up after 500 ms: ${await once(q, 500)}\n   timeout=1: ${await once(`${q.replace(/&timeout=\d+/, "")}&timeout=1`)}`);
  }
}

/** Four people at once, as France was measured; each service has a MOTIS of its own that starts with nothing in memory. */
async function loadTest() {
  valhallaProxy(18300);
  const qs = load(); const rand = mulberry(3); const mix = qs.map((q) => [rand(), q] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((_, i) => !process.env.HALF || i % 2 === Number(process.env.HALF));
  const streets = Number(process.env.VALHALLA ?? 18300); const each: any = {};
  const gb = process.env.GB ?? "2g"; const clients = Number(process.env.CLIENTS ?? 4);
  if (!process.env.LOCAL) sh(`docker rm -f one explore >/dev/null 2>&1 || true`);
  const names = Object.keys(dirs);
  for (const [i, n] of names.entries()) {
    const cg = await motis("busy", "w/rt", 18200, gb);
    const proxy = new MotisProxy(n, 18220 + i, () => 18200, false);
    const p = await service(`${n}-load`, dirs[n]!, 18420 + i, 18220 + i, streets);
    await sleep(process.env.LOCAL ? 100 : 130_000); // two rounds of realtime
    const cpu = () => Number(/usage_usec (\d+)/.exec(readFileSync(`${cg}/cpu.stat`, "utf8"))?.[1]) / 1e6;
    const c0 = cpu(), t0 = performance.now(); const ms: Record<string, number[]> = {}; let errors = 0, k = 0, rss = 0;
    const watch = setInterval(() => { try { rss = Math.max(rss, Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.pid}/status`, "utf8"))?.[1]) / 1024); } catch {} }, 200);
    await Promise.all(Array.from({ length: clients }, async () => {
      for (let q = mix[k++]; q; q = mix[k++]) {
        const r = await http(18420 + i, "GET", planPath(q)).catch(() => ({ status: 0, ms: 0 }));
        if (r.status !== 200) errors++;
        (each[q.id] ??= {})[n] = r.ms;
        (ms[set(q.id)] ??= []).push(r.ms); (ms.all ??= []).push(r.ms);
      }
    }));
    clearInterval(watch);
    const took = (performance.now() - t0) / 1000; const m = memory(cg); p.kill();
    const late = readFileSync(`out/service-${n}-load.log`, "utf8").split("longer walks failed").length - 1;
    say(`\n${n}, ${clients} clients, ${gb}: ${mix.length} plans in ${took.toFixed(0)} s, MOTIS ${(cpu() - c0).toFixed(0)} s of processor time, errors ${errors}, without longer walks after 5 s: ${late}, service up to ${rss.toFixed(0)} MB`);
    say(`   memory ${JSON.stringify(m)}`);
    for (const [s, v] of Object.entries(ms)) say(`   ${s.padEnd(8)} n=${v.length} p50 ${pct(v, 0.5).toFixed(0)} p90 ${pct(v, 0.9).toFixed(0)} p95 ${pct(v, 0.95).toFixed(0)} max ${Math.max(...v).toFixed(0)} ms, over 3 s ${v.filter((x) => x > 3000).length}`);
    const first = proxy.log.filter((l) => !l.far).map((l) => l.ms), far = proxy.log.filter((l) => l.far).map((l) => l.ms);
    say(`   MOTIS answers: first p50 ${pct(first, 0.5).toFixed(0)} p95 ${pct(first, 0.95).toFixed(0)}, extra n=${far.length} p50 ${pct(far, 0.5).toFixed(0)} p95 ${pct(far, 0.95).toFixed(0)}`);
    writeFileSync(`out/load-${n}.json`, JSON.stringify({ ms, log: proxy.log }));
  }
  writeFileSync("out/each.json", JSON.stringify(each));
}
await ({ questions, record, serial, cancel, load: loadTest } as Record<string, () => Promise<void>>)[mode!]!();
process.exit(0);
