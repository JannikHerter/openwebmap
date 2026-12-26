#!/usr/bin/env node
/**
 * Checks the address for other websites (infra/caddy/platform/site.caddy, ADR 0027): the real
 * Caddyfile and the real platform service (apps/platform) between stand-ins for the limits container
 * and for the router. What other sites get and what not, and that our own apps' visitors still get
 * their routes and tiles while other sites ask for all they can get.
 *
 *   node scripts/ci/smoke-platform.ts [<Caddy image>]   (smoke-gateway.sh runs it)
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const IMAGE = process.argv[2] ?? "caddy:2.11";
const root = fileURLToPath(new URL("../..", import.meta.url));
const NAME = `owm-platform-${process.pid}`;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const SHOP = { origin: "https://shop.example" };

let failed = false;
function check(what: string, ok: boolean, got?: unknown) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`);
  if (!ok) failed = true;
}
async function until(what: string, met: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 150; i++) {
    if (await met()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`waited in vain: ${what}`);
}

/** The limits: every question costs 5 points, and 198.51.100.66 has none left. */
const asked: Array<{ what: string; headers: IncomingMessage["headers"] }> = [];
const limits = createServer((req, res) => {
  asked.push({ what: `${req.method} ${req.url}`, headers: req.headers });
  if (req.headers["x-client-ip"] === "198.51.100.66") res.writeHead(429, { "retry-after": "7" });
  else res.setHeader("x-points", "5");
  res.end();
});

/** A router with six threads that answers what our own visitors wait for, and holds all others. */
const THREADS = 6;
const held: Array<{ res: ServerResponse; body: string }> = [];
let busy = 0;
let most = 0;
const router = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  most = Math.max(most, ++busy);
  res.on("close", () => busy--);
  if (body.includes("somebody waits")) res.end("{}");
  else held.push({ res, body });
});

for (const server of [limits, router]) {
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
}
const port = (server: typeof limits) => (server.address() as AddressInfo).port;
const host = (server: typeof limits) => `host.docker.internal:${port(server)}`;

const files = mkdtempSync(join(tmpdir(), "owm-platform-"));
for (const folder of ["tiles", "assets", "web"]) mkdirSync(join(files, folder));
writeFileSync(join(files, "tiles/basemap.pmtiles"), Buffer.alloc(100_000, 7));
writeFileSync(join(files, "tiles/secret.pmtiles"), "ours");
writeFileSync(join(files, "tiles/region.json"), "{}");
writeFileSync(join(files, "web/legal-notice.html"), "credits");
// opening this file waits for somebody who writes to it: a download that doesn't end
execFileSync("mkfifo", [join(files, "tiles/shields.pmtiles")]);

let service: ReturnType<typeof spawn> | undefined;
try {
  // (the service's own port is a free one, but the gateway has to know it before both start)
  const free = createServer().listen(0, "0.0.0.0");
  await once(free, "listening");
  const PORT = port(free);
  free.close();
  docker(
    ...["run", "-d", "--name", NAME, "-p", "127.0.0.1::8080", "-p", "127.0.0.1::8005"],
    ...["-p", "127.0.0.1::8088", "--add-host", "host.docker.internal:host-gateway"],
    ...["-e", `VALHALLA_UPSTREAM=${host(router)}`, "-e", `LIMITS_UPSTREAM=${host(limits)}`],
    ...["-e", "TRAFFIC_UPSTREAM=127.0.0.1:1", "-e", "OWM_PLATFORM_SITE=http://:8088"],
    ...["-e", `PLATFORM_UPSTREAM=host.docker.internal:${PORT}`, "-e", "OWM_PLATFORM_DOWNLOADS=2"],
    // so that a client here can have the address it says (X-Forwarded-For)
    ...["-e", "TRUSTED_PROXIES=10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16"],
    ...["-v", `${root}infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro`],
    ...["-v", `${root}infra/caddy/platform:/etc/caddy/platform:ro`],
    ...["-v", `${files}/tiles:/srv/tiles:ro`, "-v", `${files}/assets:/srv/map-assets:ro`],
    ...["-v", `${files}/web:/srv/web:ro`, IMAGE],
  );
  const at = (inside: number) =>
    `http://${docker("port", NAME, `${inside}/tcp`).split("\n")[0]?.replace("0.0.0.0", "127.0.0.1")}`;
  const [app, site] = [at(8080), at(8088)];
  service = spawn(process.execPath, [`${root}apps/platform/src/main.ts`], {
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: String(PORT),
      VALHALLA_URL: at(8005),
      LIMITS_URL: `http://127.0.0.1:${port(limits)}`,
      OWM_PLATFORM_OFFERS: "search,route",
      OWM_PLATFORM_SITE: "api.maps.example.org",
      OWM_PLATFORM_BLOCKED: "spam.example",
    },
  });
  await until("the gateway and the service", () =>
    fetch(`${site}/v0/status`).then(
      (r) => r.ok,
      () => false,
    ),
  );

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(site + path, { headers: { ...SHOP, ...headers }, signal: AbortSignal.timeout(20_000) });
  const PIECE = { range: "bytes=0-9" };

  // the map
  asked.length = 0;
  const tile = await get("/tiles/basemap.pmtiles?r=0-9", { ...PIECE, "if-range": '"old"' });
  check(
    "a piece of the map, for any site",
    tile.status === 206 &&
      (await tile.arrayBuffer()).byteLength === 10 &&
      tile.headers.get("access-control-allow-origin") === "*",
    [tile.status, ...tile.headers],
  );
  check(
    "costs the client points, as in our own apps",
    asked.length === 1 && asked[0]?.headers["x-range"]?.toString().trim() === "bytes=0-9",
    asked,
  );
  const status = async (path: string, headers = {}) => {
    const response = await get(path, headers);
    await response.arrayBuffer();
    return response.status;
  };
  for (const [what, path, headers, expected] of [
    ["not all of the map", "/tiles/basemap.pmtiles", {}, 400],
    ["nor from somewhere to the end", "/tiles/basemap.pmtiles", { range: "bytes=5-" }, 400],
    ["nor megabytes at once", "/tiles/basemap.pmtiles", { range: "bytes=0-9999999" }, 400],
    ["no other archive", "/tiles/secret.pmtiles", PIECE, 404],
    [
      "nothing for a blocked site",
      "/tiles/basemap.pmtiles",
      { ...PIECE, origin: "https://www.spam.example" },
      403,
    ],
    [
      "nor for a client without points",
      "/tiles/basemap.pmtiles",
      { ...PIECE, "x-forwarded-for": "198.51.100.66" },
      429,
    ],
    ["the region", "/tiles/region.json", {}, 200],
    ["the page with the credits", "/legal-notice.html", {}, 200],
    ["none of the app", "/", {}, 404],
    ["not the gateway's question to the service", "/gate", {}, 404],
  ] as Array<[string, string, Record<string, string>, number]>) {
    const got = await status(path, headers);
    check(`${what}: ${expected}`, got === expected, got);
  }
  const before = await fetch(`${site}/tiles/basemap.pmtiles`, { method: "OPTIONS", headers: SHOP });
  check(
    "a map may say that its archive changed",
    /x-owm-newer/i.test(before.headers.get("access-control-allow-headers") ?? ""),
    [...before.headers],
  );

  // other sites ask for all they can get, our own apps too, and somebody waits for a route
  const question = (name: string) =>
    JSON.stringify({
      costing: "auto",
      locations: [
        { lat: 52, lon: 4 },
        { lat: 52.1, lon: 4 },
      ],
      language: name,
    });
  const gone = new AbortController();
  const quietly = (request: Promise<Response>) => void request.catch(() => {});
  for (let i = 0; i < 40; i++) {
    const json = encodeURIComponent(question("de"));
    quietly(
      fetch(`${site}/v0/route?json=${json}`, {
        headers: { origin: `https://s${i}.example`, "x-forwarded-for": `203.0.113.${i}` },
        signal: gone.signal,
      }),
    );
  }
  await until("two routes of other sites are at the router", () => held.length === 2);
  for (let i = 0; i < 40; i++)
    quietly(
      fetch(`${app}/api/route/route`, {
        method: "POST",
        body: question("nl"),
        headers: { "x-owm-lane": "background" },
        signal: gone.signal,
      }),
    );
  await until("the places for searches nobody waits for are full", () => held.length === 4);
  // (more would come at once)
  for (let i = 0; i < 20; i++) {
    const route = await fetch(`${app}/api/route/route`, {
      method: "POST",
      body: question("somebody waits"),
    });
    if (!route.ok) check("our own visitors get their route", false, route.status);
    await route.arrayBuffer();
  }
  check(
    `our own visitors get their routes next to 80 others: ${most} of the router's ${THREADS} threads were busy`,
    held.filter(({ body }) => body.includes('"language":"de"')).length === 2 &&
      held.length === 4 &&
      most < THREADS,
    { held: held.map(({ body }) => body), most },
  );
  gone.abort();
  for (const { res } of held) res.end("{}");

  // and for downloads that don't end
  const stuck = new AbortController();
  for (let i = 0; i < 2; i++)
    quietly(
      fetch(`${site}/tiles/shields.pmtiles`, {
        headers: { ...SHOP, ...PIECE },
        signal: stuck.signal,
      }),
    );
  await until("two downloads are on their way", async () => {
    const third = await get("/tiles/basemap.pmtiles", PIECE);
    await third.arrayBuffer();
    if (third.status !== 429) return false;
    check("a third at once waits", third.headers.get("retry-after") === "2", [...third.headers]);
    return true;
  });
  const own = await fetch(`${app}/tiles/basemap.pmtiles`, { headers: PIECE });
  check("our own map goes on", own.status === 206, own.status);
  check("the layer's files wait with them", (await status("/compat/v0/engine-x.js")) === 429);
  stuck.abort();

  service.kill();
  await once(service, "exit");
  await get("/v0/search?q=visitors-question", { "user-agent": "visitors-browser" });
  const log = docker("logs", NAME);
  check("without the service: no map", (await status("/tiles/basemap.pmtiles", PIECE)) >= 500);
  check("and no visitor in the log", !/visitors-|client_ip|shop\.example/.test(log), log);
} catch (error) {
  check(String(error), false, docker("logs", "--tail", "20", NAME));
} finally {
  service?.kill();
  docker("rm", "-f", NAME);
  rmSync(files, { recursive: true, force: true });
  router.closeAllConnections();
}
process.exit(failed ? 1 : 0);
