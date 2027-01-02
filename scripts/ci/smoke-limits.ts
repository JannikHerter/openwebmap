#!/usr/bin/env node
/**
 * Checks the limits per client in the gateway (infra/caddy/Caddyfile, ADR 0030) with the real
 * Caddyfile between stand-ins for the limits container and for Valhalla: what the gateway asks the
 * limits and what it keeps to itself, that a refusal reaches the client and nobody else, and that
 * the map goes on working without the limits. How they count is tested in
 * apps/geocoder/src/limits.rs.
 *
 *   node scripts/ci/smoke-limits.ts [<Caddy image>]   (smoke-gateway.sh runs it)
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const IMAGE = process.argv[2] ?? "caddy:2.11";
const CADDYFILE = fileURLToPath(new URL("../../infra/caddy/Caddyfile", import.meta.url));
const NAME = `owm-limits-${process.pid}`;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

let failed = false;
function check(what: string, ok: boolean, got?: unknown) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`);
  if (!ok) failed = true;
}

/** The limits' answer to the next questions. */
let verdict: (res: ServerResponse) => void = (res) => res.end();
const asked: Array<{ what: string; headers: IncomingMessage["headers"] }> = [];
const limits = createServer((req, res) => {
  asked.push({ what: `${req.method} ${req.url}`, headers: req.headers });
  verdict(res);
});

let missing = "de,nl";
const traffic = createServer((req, res) => {
  check(
    "traffic sees no route or cookie",
    req.method === "GET" &&
      req.url === "/routing-traffic" &&
      !req.headers.cookie &&
      !req.headers["x-question"],
  );
  if (missing) res.writeHead(204, { "X-Owm-Traffic-Missing": missing }).end();
});

const routed: Array<{ what: string; body: string; type?: string }> = [];
const router = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  routed.push({ what: `${req.method} ${req.url}`, body, type: req.headers["content-type"] });
  res.end("{}");
});

for (const server of [limits, router, traffic]) {
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
}
const host = (server: typeof limits) =>
  `host.docker.internal:${(server.address() as AddressInfo).port}`;

try {
  docker(
    ...["run", "-d", "--name", NAME, "-p", "127.0.0.1::8080"],
    ...["--add-host", "host.docker.internal:host-gateway"],
    ...["-e", `VALHALLA_UPSTREAM=${host(router)}`, "-e", `LIMITS_UPSTREAM=${host(limits)}`],
    ...["-e", `TRAFFIC_UPSTREAM=${host(traffic)}`],
    ...["-v", `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, IMAGE],
  );
  const gateway = `http://${docker("port", NAME, "8080/tcp").split("\n")[0]}`;
  for (let i = 0; i < 60; i++) {
    const up = await fetch(`${gateway}/.well-known/assetlinks.json`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const post = (action: string, body = "{}", headers: Record<string, string> = {}) =>
    fetch(`${gateway}/api/route/${action}`, { method: "POST", body, headers });

  // what the limits hear
  const question = JSON.stringify({ locations: [{ lat: 50.9, lon: 6.9 }], costing: "bicycle" });
  const ok = await post("route?json=%7B%7D", question, {
    "x-client-ip": "198.51.100.1",
    "x-question": "e30=",
    cookie: "a=b",
    "accept-language": "nl",
    "x-owm-lane": "background",
  });
  const { what, headers } = asked[0] ?? { what: "", headers: {} };
  check(
    "the limits are asked about a route",
    ok.status === 200 && what === "GET /route/route",
    asked,
  );
  check(
    "with the question",
    Buffer.from(String(headers["x-question"]), "base64").toString() === question,
    headers,
  );
  check(
    "and the client's address, not the one it claims",
    !!headers["x-client-ip"] && headers["x-client-ip"] !== "198.51.100.1",
    headers,
  );
  check("and that nobody waits for it", headers["x-owm-lane"] === "background", headers);
  const known = /^(host|user-agent|accept-encoding|connection|x-client-ip|x-question|x-owm-lane)$/;
  const others = Object.keys(headers).filter((h) => !known.test(h));
  check("and nothing else", !others.length && headers["user-agent"] !== "node", headers);
  check(
    "the router gets the question whole, and none from the address",
    routed.length === 1 && routed[0]?.what === "POST /route" && routed[0].body === question,
    routed,
  );

  const live = JSON.stringify({ speed_types: ["current"] });
  const coverage = async () => {
    const res = await post("route", live, { cookie: "secret" });
    check("live route still reaches the router", res.ok && routed.at(-1)?.body === live);
    return res.headers.get("x-owm-traffic-missing");
  };
  check(
    "background searches carry the same header",
    ok.headers.get("x-owm-traffic-missing") === missing,
  );
  check("the route names countries still loading", (await coverage()) === missing);
  missing = "none";
  check("a fresh route sees the finished write", (await coverage()) === missing);
  missing = "";
  check("a stalled writer still leaves a route with a warning", (await coverage()) === "*");
  traffic.closeAllConnections();
  traffic.close();
  check("a stopped writer still leaves a route with a warning", (await coverage()) === "*");

  const about = async (request: () => Promise<Response>) => {
    asked.length = 0;
    await (await request()).arrayBuffer();
    return asked.map((a) => [a.what, a.headers["x-range"], a.headers["x-size"]].join(" ").trim());
  };
  const get = (path: string, headers = {}) => fetch(gateway + path, { headers });
  for (const [name, request, expected] of [
    ["a matrix", () => post("sources_to_targets"), "GET /route/sources_to_targets"],
    ["an area", () => post("isochrone"), "GET /route/isochrone"],
    ["the order of stops", () => post("optimized_route"), "GET /route/optimized_route"],
    [
      "speed limits",
      () => post("trace_attributes", "x".repeat(70_000)),
      "GET /route/trace_attributes  70000",
    ],
    ["lanes", () => post("trace_route"), "GET /route/trace_route  2"],
    ["a search, not for what", () => get("/api/search/api?q=secret"), "GET /search  0"],
    ["addresses nearby", () => get("/api/search/reverse?lat=1&lon=2"), "GET /search  0"],
    ["places along a route", () => get("/api/search/along?line=abc&q=secret"), "GET /along  0"],
    [
      "a map tile",
      () => get("/tiles/basemap.pmtiles?r=0-9", { range: "bytes=0-9" }),
      "GET /archive bytes=0-9",
    ],
    [
      "a slice, by the bytes it gets and not those it asks for",
      () => get("/tiles/basemap.pmtiles?s=0-9999999&b=x", { range: "bytes=0-9", "if-range": "9" }),
      "GET /archive bytes=0-9999999",
    ],
    ["all of the map as a slice", () => get("/tiles/basemap.pmtiles?s=0-&b=x"), "GET /archive"],
    [
      "all of the map in disguise",
      () => get("/tiles/basemap.pmtiles", { range: "bytes=0-", "if-range": "9" }),
      "GET /archive bytes=0- 9",
    ],
    ["a region", () => get("/tiles/offline/nl.1.routing.tar.gz"), "GET /archive"],
    [
      "a piece of the engine's data",
      () => get("/data/packs/graph-1.pack", { range: "bytes=0-9" }),
      "GET /pack bytes=0-9",
    ],
    [
      "… as a slice, whatever its header says",
      () => get("/data/packs/graph-1.pack?s=0-9999999", { range: "bytes=0-9", "if-range": "9" }),
      "GET /pack bytes=0-9999999",
    ],
    ["what the engine has", () => get("/data/current.json"), undefined],
    ["the regions' list", () => get("/tiles/offline/regions.json"), "GET /file  0"],
    ["a route's area", () => get("/tiles/offline/corridor/1-2.json"), "GET /file  0"],
    ["a small file", () => get("/tiles/region.json"), "GET /file  0"],
    ["nothing for the page", () => get("/"), undefined],
    ["nothing for the other services", () => get("/api/transit/v6/plan"), undefined],
  ] as Array<[string, () => Promise<Response>, string | undefined]>) {
    const got = await about(request);
    check(`${name}: ${expected ?? "not asked"}`, got.join() === (expected ?? ""), got);
  }

  // a question the limits can't see doesn't reach the router
  routed.length = 0;
  const read = await get("/api/route/route?json=%7B%7D");
  check("no question to the router in an address", read.status === 404 && !routed.length, routed);
  check(
    "nor a huge one",
    (await post("route", " ".repeat(70_000))).status === 413 && !routed.length,
  );

  // nor settings that make a short line a long search, however they are spelled
  for (const [name, body, status] of [
    ["settings for following a line", '{"trace_options":{"breakage_distance":1e6}}', 400],
    ["… in disguise", String.raw`{"shape":"a\\u","trace\u005foptions":{}}`, 400],
    ["a line with a backslash and a u", String.raw`{"encoded_polyline":"_p~iF\\u\\\\uU"}`, 200],
    ["a huge line", " ".repeat(600_000), 413],
  ] as const) {
    routed.length = 0;
    const res = await post("trace_attributes", body, { "content-type": "application/x-protobuf" });
    check(`${name}: ${status}`, res.status === status, res.status);
    check(
      status === 200 ? "  reaches the router, whole and as JSON" : "  doesn't reach the router",
      status === 200
        ? routed[0]?.body === body && routed[0].type === "application/json"
        : !routed.length,
      routed,
    );
  }

  // a refusal
  verdict = (res) =>
    res
      .writeHead(429, { "retry-after": "7", "content-type": "application/json" })
      .end('{"error":"too many requests, try later"}');
  for (const [name, request] of [
    ["a route", () => post("route")],
    ["a background search", () => post("route", "{}", { "x-owm-lane": "background-far" })],
    ["a search", () => get("/api/search/api?q=a")],
    ["a map tile", () => get("/tiles/basemap.pmtiles", { range: "bytes=0-9" })],
  ] as Array<[string, () => Promise<Response>]>) {
    const res = await request();
    const got = [res.status, res.headers.get("retry-after"), await res.text()];
    check(
      `${name} too many is refused, with the time to wait`,
      got.join() === '429,7,{"error":"too many requests, try later"}' && !routed.length,
      got,
    );
  }

  // what the limits can't read isn't free
  verdict = (res) => res.writeHead(400).end();
  check("a header they can't read is refused", (await post("route")).status === 400);

  // without limits the map works
  verdict = (res) => res.writeHead(503).end("busy");
  check("busy limits let a route pass", (await post("route")).status === 200);
  verdict = () => {};
  check("limits that hang, too", (await post("route")).status === 200);
  limits.closeAllConnections();
  limits.close();
  check("and none at all", (await post("route", question)).status === 200);
  check("with its question", routed.at(-1)?.body === question, routed.at(-1));
} catch (err) {
  failed = true;
  console.log(`FAIL ${err}`);
  console.log(execFileSync("docker", ["logs", "--tail", "20", NAME], { encoding: "utf8" }));
} finally {
  try {
    docker("rm", "-f", NAME);
  } catch {
    // it never started
  }
  for (const server of [limits, router, traffic]) {
    server.closeAllConnections();
    server.close();
  }
}
process.exitCode = failed ? 1 : 0;
