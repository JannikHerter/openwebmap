#!/usr/bin/env node
/**
 * One script against everybody else: does the map stay usable when a single client asks for all it
 * can get, and do ordinary people never hear "too many requests" (ADR 0030)? The real gateway
 * configuration and the real limits container, on this machine. The router is a stand-in with
 * Valhalla's six places, which holds each route for as long as Valhalla computes on average.
 *
 *   node scripts/bench/limits.ts [--image openwebmap/geocoder:local]
 *
 * It runs once without the limits and once with them, at the same time, for about a minute.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { image } = parseArgs({
  options: { image: { type: "string", default: "openwebmap/geocoder:local" } },
}).values;
const root = fileURLToPath(new URL("../..", import.meta.url));
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ROUTER_PLACES = 6;
/** What the script asks for in turn: a drive of 500 km, a bike ride of 290, and the same for a rider so slow that
 * the router has no lower bounds for it (ADR 0023). */
const FAR = { locations: [place(52.5, 13.4), place(48.1, 11.6)], costing: "auto" };
const RIDE = { locations: [place(50.94, 6.96), place(48.78, 9.18)], costing: "bicycle" };
const SLOW_RIDE = { ...RIDE, costing_options: { bicycle: { cycling_speed: 8 } } };
const DEAR = [FAR, RIDE, SLOW_RIDE];
const NEAR = { locations: [place(50.94, 6.96), place(50.73, 7.1)], costing: "auto" };
function place(lat: number, lon: number) {
  return { lat, lon };
}
/** How long they keep openwebmap.org's router busy (docs/research/2026-12-long-routes.md); others 0.1 s. */
const HOLD = new Map([
  [JSON.stringify(FAR), 200],
  [JSON.stringify(RIDE), 3000],
  [JSON.stringify(SLOW_RIDE), 13_000],
]);
const TILE = 16_384;
const ARCHIVE = 64 * 1024 * 1024;

interface Answer {
  status: number;
  ms: number;
}
type Ask = (client: string, path: string, body?: unknown, range?: string) => Promise<Answer>;

function router() {
  const waiting: Array<() => void> = [];
  let free = ROUTER_PLACES;
  return createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (free > 0) free--;
    else await new Promise<void>((r) => waiting.push(r));
    await sleep(HOLD.get(body) ?? 100);
    const next = waiting.shift();
    if (next) next();
    else free++;
    res.end("{}");
  });
}

const percentile = (list: number[], p: number) =>
  Math.round(list.toSorted((a, b) => a - b)[Math.floor((list.length - 1) * p)] ?? Number.NaN);

const folder = mkdtempSync(join(tmpdir(), "owm-limits-"));
writeFileSync(join(folder, "basemap.pmtiles"), Buffer.alloc(ARCHIVE, 7));

async function run(limited: boolean) {
  const name = `owm-limits-${process.pid}-${limited ? "with" : "without"}`;
  const valhalla = router();
  await new Promise<void>((r) => valhalla.listen(0, "0.0.0.0", r));
  const agent = new Agent({ keepAlive: true, maxSockets: 400 });
  const lines: string[] = [];
  try {
    docker("network", "create", name);
    if (limited) {
      docker(
        ...[
          "run",
          "-d",
          "--name",
          `${name}-limits`,
          "--network",
          name,
          "--network-alias",
          "limits",
        ],
        ...["--memory", "32m", image, "limits"],
      );
    }
    docker(
      ...["run", "-d", "--name", name, "--network", name, "-p", "127.0.0.1::8080"],
      ...["--memory", "128m", "--add-host", "host.docker.internal:host-gateway"],
      ...[
        "-e",
        `VALHALLA_UPSTREAM=host.docker.internal:${(valhalla.address() as AddressInfo).port}`,
      ],
      ...["-e", `LIMITS_UPSTREAM=${limited ? "limits:2324" : "127.0.0.1:8004"}`],
      // so that every client here can have an address of its own (X-Forwarded-For)
      ...[
        "-e",
        "TRAFFIC_UPSTREAM=127.0.0.1:1",
        "-e",
        "TRUSTED_PROXIES=10.0.0.0/8 172.16.0.0/12 192.168.0.0/16",
      ],
      ...["-v", `${root}/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro`],
      ...["-v", `${folder}:/srv/tiles:ro`, "caddy:2.11"],
    );
    const [host, port] = (docker("port", name, "8080/tcp").split("\n")[0] ?? "").split(":");
    const ask: Ask = (client, path, body, range) =>
      new Promise((resolve) => {
        const start = performance.now();
        const done = (status: number) => resolve({ status, ms: performance.now() - start });
        const req = request(
          {
            ...{ host, port, agent, path, method: body ? "POST" : "GET" },
            // (the apps give up then too)
            signal: AbortSignal.timeout(15_000),
            headers: { "x-forwarded-for": client, ...(range ? { range } : {}) },
          },
          (res) => res.resume().on("end", () => done(res.statusCode ?? 0)),
        );
        req.on("error", () => done(0));
        req.end(body ? JSON.stringify(body) : undefined);
      });
    while ((await ask("127.0.0.1", "/.well-known/assetlinks.json")).status !== 200)
      await sleep(200);

    // what the question costs a tile, one after the other on a quiet gateway
    const tiles: number[] = [];
    for (let i = 0; i < 1500; i++) {
      const range = `bytes=${i * TILE}-${(i + 1) * TILE - 1}`;
      tiles.push(
        (await ask(`198.51.100.${i % 200}`, "/tiles/basemap.pmtiles", undefined, range)).ms * 1000,
      );
    }
    lines.push(`a tile: ${percentile(tiles, 0.5) / 1000} ms (median)`);

    // 20 people behind one address, one more every two seconds, each doing what was recorded (apps/geocoder/testdata/limits)
    const visits = ["visit", "bike", "drive"].map((file) =>
      readFileSync(`${root}/apps/geocoder/testdata/limits/${file}.tsv`, "utf8").trim().split("\n"),
    );
    const start = performance.now();
    const shared = Promise.all(
      Array.from({ length: 20 }, async (_, person) => {
        const answers: Array<Promise<Answer>> = [];
        for (const line of visits[person % visits.length] ?? []) {
          const [at, what = "", detail = ""] = line.split("\t");
          const when = Number(at) + person * 2000;
          if (when > 45_000) break;
          const wait = when - (performance.now() - start);
          if (wait > 0) await sleep(wait);
          const kind = what.replace("/route/", "/api/route/");
          if (what === "/archive") {
            answers.push(ask("203.0.113.9", "/tiles/basemap.pmtiles", undefined, detail));
          } else if (what === "/search") answers.push(ask("203.0.113.9", "/api/search/api?q=x"));
          else if (what === "/file") answers.push(ask("203.0.113.9", "/tiles/lez.geojson"));
          else {
            const body = detail.startsWith("{")
              ? JSON.parse(detail)
              : { shape: "x".repeat(+detail) };
            answers.push(ask("203.0.113.9", kind, body));
          }
        }
        return Promise.all(answers);
      }),
    ).then((all) => all.flat());

    // somebody who looks at routes, before and while a script asks for all it can get
    const routes: Array<Answer & { at: number }> = [];
    let over = false;
    const visitor = (async () => {
      while (!over) {
        const at = performance.now();
        routes.push({ ...(await ask("198.51.100.250", "/api/route/route", NEAR)), at });
        await sleep(200);
      }
    })();
    await sleep(8_000);
    const attack = performance.now();
    const got = new Map<number, number>();
    const script = Promise.all(
      Array.from({ length: 150 }, async (_, i) => {
        for (let n = i; !over; n++) {
          const { status } = await ask("203.0.113.66", "/api/route/route", DEAR[n % DEAR.length]);
          got.set(status, (got.get(status) ?? 0) + 1);
          // (a real one wouldn't wait: this keeps the machine free for the measurement)
          if (status !== 200) await sleep(100);
        }
      }),
    );
    await sleep(40_000);
    over = true;
    const crowd = await shared;
    await Promise.all([visitor, script]);

    const times = (from: number, to: number) => {
      const list = routes.filter((r) => r.at >= from && r.at < to);
      const bad = list.filter((r) => r.status !== 200).length;
      const ms = list.map((r) => r.ms);
      return `${percentile(ms, 0.5)} / ${percentile(ms, 0.95)} ms (${list.length} routes, ${bad} not answered)`;
    };
    lines.push(`somebody's route, median / p95: before the script ${times(0, attack)}`);
    lines.push(`  its first 15 s: ${times(attack, attack + 15_000)}`);
    lines.push(`  after that: ${times(attack + 15_000, Number.POSITIVE_INFINITY)}`);
    lines.push(`the script got: ${[...got].map(([s, n]) => `${s}: ${n}`).join(", ")}`);
    const refused = crowd.filter((a) => a.status === 429).length;
    lines.push(`20 people behind one address: ${crowd.length} requests, ${refused} refused`);
    if (limited) {
      lines.push(
        `limits: ${docker("stats", "--no-stream", "--format", "{{.MemUsage}}", `${name}-limits`)}`,
      );
      lines.push(docker("logs", `${name}-limits`));
    }
  } finally {
    for (const c of limited ? [name, `${name}-limits`] : [name]) {
      try {
        docker("kill", c);
        docker("rm", c);
      } catch {}
    }
    docker("network", "rm", name);
    valhalla.closeAllConnections();
    valhalla.close();
    agent.destroy();
  }
  return `${limited ? "With" : "Without"} the limits\n  ${lines.join("\n  ")}`;
}

try {
  console.log((await Promise.all([run(false), run(true)])).join("\n\n"));
} finally {
  rmSync(folder, { recursive: true });
}
// (the routes nobody waits for any more would keep the stand-in busy for minutes)
process.exit();
