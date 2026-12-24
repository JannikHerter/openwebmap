import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { gunzipSync, gzipSync } from "node:zlib";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";

export const W = process.env.W ?? "w";
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const sh = (cmd: string) => execFileSync("bash", ["-c", cmd], { encoding: "utf8" }).trim();
export function mulberry(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const http = (port: number, method: string, path: string, body?: Buffer | string, timeoutMs = 60_000) =>
  new Promise<{ status: number; body: Buffer; ms: number }>((resolve, reject) => {
    const t = performance.now();
    const r = request({ host: "127.0.0.1", port, path, method, headers: body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {} }, (res) => {
      const c: Buffer[] = [];
      res.on("data", (d) => c.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(c), ms: performance.now() - t }));
      res.on("error", reject);
    });
    r.setTimeout(timeoutMs, () => r.destroy(new Error("timeout")));
    r.on("error", reject);
    r.end(body);
  });

/** Valhalla's answers, kept on disk by request. With no upstream only the kept ones. */
export const valhalla = { misses: 0, hits: 0 };
export function valhallaProxy(port: number, upstream?: number) {
  const dir = `${W}/valhalla-answers`;
  mkdirSync(dir, { recursive: true });
  createServer(async (req, res) => {
    const c: Buffer[] = [];
    for await (const d of req) c.push(d as Buffer);
    const body = Buffer.concat(c);
    if (req.url === "/status") { res.end("{}"); return; }
    const key = createHash("sha1").update(`${req.url}\n`).update(body).digest("hex");
    const f = `${dir}/${key}`;
    try {
      if (existsSync(f)) { valhalla.hits++; const b = readFileSync(f); res.statusCode = (b[0] ?? 0) * 4; res.end(gunzipSync(b.subarray(1))); return; }
      if (!upstream) { valhalla.misses++; res.statusCode = 500; res.end("not kept"); return; }
      const a = await http(upstream, req.method ?? "GET", req.url ?? "/", body.length ? body : undefined);
      if (a.status === 200 || a.status === 400) writeFileSync(f, Buffer.concat([Buffer.from([a.status / 4]), gzipSync(a.body, { level: 1 })]));
      res.statusCode = a.status; res.end(a.body);
    } catch (e) { res.statusCode = 502; res.end(String(e)); }
  }).listen(port, "127.0.0.1");
}

export interface Asked { q: string; svc: string; far: boolean; ms: number; cpu: number; status: number; nf: number; nt: number; window: number; bytes: number; n: number; timeout: string | null }
/** Between a transit service and MOTIS: what each plan request costs. `serial`: one at a time, so its processor time is its own. */
export class MotisProxy {
  q = ""; log: Asked[] = []; keep?: string; cg = "";
  private turn: Promise<unknown> = Promise.resolve();
  readonly svc: string; readonly upstream: () => number; readonly serial: boolean;
  constructor(svc: string, port: number, upstream: () => number, serial: boolean) {
    this.svc = svc; this.upstream = upstream; this.serial = serial;
    createServer(async (req, res) => {
      const c: Buffer[] = [];
      for await (const d of req) c.push(d as Buffer);
      const body = Buffer.concat(c);
      const run = async () => {
        const isPlan = (req.url ?? "").startsWith("/api/v6/plan");
        const cpu0 = isPlan && this.serial ? this.cpu() : 0;
        try {
          const a = await http(this.upstream(), req.method ?? "GET", req.url ?? "/", body.length ? body : undefined);
          if (isPlan) {
            const u = new URL(req.url ?? "", "http://x"); const b = body.length ? JSON.parse(body.toString()) : {};
            const far = (u.searchParams.get("transitModes") ?? "").startsWith("TRAM,SUBWAY,FERRY,AIRPLANE");
            let its: any[] = []; try { its = JSON.parse(a.body.toString()).itineraries ?? []; } catch {}
            this.log.push({ q: this.q, svc: this.svc, far, ms: a.ms, cpu: this.serial ? this.cpu() - cpu0 : 0, status: a.status, nf: b.fromOffsets?.length ?? 0, nt: b.toOffsets?.length ?? 0, window: Number(u.searchParams.get("searchWindow")), bytes: a.body.length, n: its.length, timeout: u.searchParams.get("timeout") });
            if (this.keep) {
              const slim = JSON.parse(a.body.toString(), (k, v) => (k === "legGeometry" ? { points: "", precision: 6, length: 0 } : k === "intermediateStops" || k === "alerts" || k === "debugOutput" || k === "requestParameters" ? undefined : v));
              appendFileSync(this.keep, `${JSON.stringify({ q: this.q, far, query: u.search, from: b.fromOffsets, to: b.toOffsets, res: slim })}\n`);
            }
          }
          res.statusCode = a.status; if (!res.destroyed) res.end(a.body);
        } catch (e) { res.statusCode = 502; if (!res.destroyed) res.end(String(e)); }
      };
      if (this.serial) { const p = this.turn.then(run); this.turn = p.catch(() => {}); } else void run();
    }).listen(port, "127.0.0.1");
  }
  cpu() { return Number(/usage_usec (\d+)/.exec(readFileSync(`${this.cg}/cpu.stat`, "utf8"))?.[1]) / 1000; }
}

export const cgroup = (name: string) => `/sys/fs/cgroup/system.slice/docker-${sh(`docker inspect -f '{{.Id}}' ${name}`)}.scope`;
export function memory(cg: string) {
  const m = Object.fromEntries(readFileSync(`${cg}/memory.stat`, "utf8").split("\n").map((l) => l.split(" ")));
  let io = 0;
  try { for (const x of readFileSync(`${cg}/io.stat`, "utf8").matchAll(/rbytes=(\d+)/g)) io += Number(x[1]); } catch {}
  const M = (v: unknown) => Math.round(Number(v ?? 0) / 2 ** 20);
  return { anon: M(m.anon), file: M(m.file), peak: M(readFileSync(`${cg}/memory.peak`, "utf8")), read: M(io), again: Math.round((Number(m.workingset_refault_file ?? 0) * 4096) / 2 ** 20), faults: Number(m.pgmajfault), oom: Number(/oom_kill (\d+)/.exec(readFileSync(`${cg}/memory.events`, "utf8"))?.[1]) };
}
/** A MOTIS of its own, with nothing in the file cache. */
export async function motis(name: string, dir: string, port: number, gb: string, cpus = 3) {
  if (process.env.LOCAL) return process.env.LOCAL; // a try on another machine: a tunnel on the port, and a made up cgroup
  sh(`docker rm -f ${name} >/dev/null 2>&1 || true; sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null`);
  sh(`docker run -d --name ${name} --network n --cpus ${cpus} --memory ${gb} --memory-swap ${gb} -v "$PWD/${dir}:/data" -p 127.0.0.1:${port}:8080 localhost/openwebmap-motis:2.11.4-mmap /motis server -d /data`);
  for (let i = 0; ; i++) {
    try { if ((await http(port, "GET", "/api/v1/health", undefined, 5000)).status === 200) break; } catch {}
    if (i > 300) throw new Error(`${name} doesn't answer: ${sh(`docker logs --tail 20 ${name} 2>&1`)}`);
    await sleep(1000);
  }
  return cgroup(name);
}
export async function service(svc: string, dir: string, port: number, motisPort: number, valhallaPort: number, more: Record<string, string> = {}): Promise<ChildProcess> {
  const p = spawn("node", ["--max-old-space-size=256", "src/main.ts"], {
    cwd: `${dir}/apps/transit`, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TRANSIT_PORT: String(port), TRANSIT_MOTIS_URL: `http://127.0.0.1:${motisPort}`, TRANSIT_VALHALLA_URL: `http://127.0.0.1:${valhallaPort}`, TRANSIT_GBFS_FEEDS_FILE: "/none", TRANSIT_CARPARKS_FILE: "/none", TRANSIT_HIKING_ROUTES_FILE: "/none", TRANSIT_PLAN_BURST: "1000000", TRANSIT_PLAN_RATE: "100000", RATE_LIMIT_PRIVATE_CLIENTS: "0", ...more },
  });
  for (const s of [p.stdout, p.stderr]) s?.on("data", (d) => appendFileSync(`out/service-${svc}.log`, d));
  for (let i = 0; i < 60; i++) { try { if ((await http(port, "GET", "/health")).status) return p; } catch {} await sleep(500); }
  throw new Error(`service ${svc} doesn't start: ${readFileSync(`out/service-${svc}.log`, "utf8").slice(-2000)}`);
}
export interface Question { id: string; from: [number, number]; to: [number, number]; time: string; arriveBy: boolean; page?: boolean }
export const planPath = (q: Question, cursor?: string) =>
  `/api/v6/plan?${new URLSearchParams({ fromPlace: q.from.map((x) => x.toFixed(6)).join(), toPlace: q.to.map((x) => x.toFixed(6)).join(), arriveBy: String(q.arriveBy), maxPreTransitTime: "900", maxPostTransitTime: "900", directModes: "WALK", maxDirectTime: "3600", language: "en", numItineraries: "5", searchWindow: "3600", detailedTransfers: "false", joinInterlinedLegs: "false", time: q.time, ...(cursor ? { pageCursor: cursor } : {}) })}`;
export const pct = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; };
