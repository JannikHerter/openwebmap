/**
 * A stand-in for the opened gateway, for development and the runs of real projects: the layer's
 * build and our public paths on an origin of their own, with the CORS headers the real gateway
 * doesn't send yet (infra/caddy/Caddyfile). Data comes from a gateway (default openwebmap.org) and
 * is kept on disk: the server is asked once for each thing, however often a page is run.
 *
 *   node eval/gateway.ts [--port 18200] [--from https://openwebmap.org] [--cache <folder>]
 *
 * It also listens on a Unix socket in the cache folder: the runner's container has no network
 * and reaches it there (run.sh).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Budget } from "../../../apps/platform/src/budget.ts";
import { OFFERS } from "../../../apps/platform/src/offers.ts";
import { createApp } from "../../../apps/platform/src/server.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "18200" },
    host: { type: "string", default: "127.0.0.1" },
    from: { type: "string", default: "https://openwebmap.org" },
    cache: { type: "string", default: join(homedir(), ".cache/owm-compat-eval") },
  },
});
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const local = fileURLToPath(new URL("../../../apps/web/public/", import.meta.url));
const cache = values.cache;
mkdirSync(cache, { recursive: true });

/** What the opened gateway would offer to other sites. */
const OPEN = /^\/(tiles|map-assets|api\/(search|route))\//;
const KEEP = ["content-type", "content-range", "etag", "accept-ranges", "cache-control"];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "ETag, Content-Range, Content-Length",
  "cross-origin-resource-policy": "cross-origin",
};

const plenty = {
  sitePerDay: 1e6,
  allPerDay: 1e6,
  visitorBurst: 1e5,
  visitorPerSecond: 1e3,
  visitorPerDay: 1e9,
};
const self = `http://127.0.0.1:${values.port}`;
const platform = createApp({
  // through the cache below
  upstreams: {
    geocoder: `${self}/api/search`,
    valhalla: `${self}/api/route`,
  },
  limits: "http://limits",
  site: self,
  offers: new Set(OFFERS),
  live: false,
  // the runs of all projects are one visitor, and every question costs one point
  budget: new Budget(plenty),
  traffic: new Budget(plenty),
  fetch: async (url, init) =>
    String(url).startsWith("http://limits")
      ? new Response(null, { headers: { "x-points": "1" } })
      : fetch(url, init),
});

let asked = 0;
const running = new Map<string, Promise<void>>();

const gateway = async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", "http://x");
  const send = (status: number, headers: Record<string, string>, body?: Buffer | string) => {
    res.writeHead(status, { ...headers, ...CORS });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  if (req.method === "OPTIONS") {
    console.log(`preflight ${url.pathname}`);
    return send(204, {
      "access-control-allow-headers": "range, x-owm-newer",
      "access-control-max-age": "86400",
    });
  }
  // (the router's questions, from the front door below)
  const asks = req.method === "POST" && url.pathname.startsWith("/api/route/");
  if (!asks && req.method !== "GET" && req.method !== "HEAD") return send(405, {});
  let question = "";
  for await (const chunk of req) question += chunk;
  const file = (path: string, type: string, maxAge: number) =>
    existsSync(path)
      ? send(
          200,
          { "content-type": type, "cache-control": `max-age=${maxAge}` },
          readFileSync(path),
        )
      : send(404, {});
  const own = /^\/compat\/v0\/([\w.-]+)$/.exec(url.pathname);
  if (own?.[1]) return file(join(dist, own[1]), "text/javascript", 0);
  // this checkout's sprite: the style of the build names its version
  const sprite = /^\/map-sprites\/([\w]+\/[\w@]+\.(json|png))$/.exec(url.pathname);
  if (sprite?.[1])
    return file(
      join(local, "map-sprites", sprite[1]),
      sprite[2] === "png" ? "image/png" : "application/json",
      60,
    );
  // the public interfaces, through the real front door (apps/platform)
  if (url.pathname.startsWith("/v0/")) {
    const answer = await platform.request(url.pathname + url.search, {
      headers: { origin: req.headers.origin ?? "", "x-client-ip": "127.0.0.1" },
    });
    if (answer.status >= 400) console.log(`${answer.status} ${url.pathname}${url.search}`);
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    return res.end(Buffer.from(await answer.arrayBuffer()));
  }
  if (!OPEN.test(url.pathname)) return send(404, {});

  const range = req.headers.range ?? "";
  const id = createHash("sha256")
    .update(`${url.pathname}${url.search} ${range}${question}`)
    .digest("hex");
  const path = join(cache, id);
  if (!existsSync(`${path}.json`)) {
    let fetching = running.get(id);
    if (!fetching) {
      fetching = (async () => {
        asked++;
        const answer = await fetch(`${values.from}${url.pathname}${url.search}`, {
          ...(asks ? { method: "POST", body: question } : {}),
          headers: { ...(range ? { range } : {}), "user-agent": "owm-compat-eval" },
          signal: AbortSignal.timeout(30_000),
        });
        // never a whole archive because a range was lost
        if (Number(answer.headers.get("content-length")) > 20_000_000) throw new Error("too large");
        const body = Buffer.from(await answer.arrayBuffer());
        const headers = Object.fromEntries(
          KEEP.flatMap((k) =>
            answer.headers.get(k) ? [[k, answer.headers.get(k) as string]] : [],
          ),
        );
        if (answer.status >= 500 || answer.status === 429)
          throw new Error(`${answer.status} ${url.pathname}`);
        writeFileSync(path, body);
        writeFileSync(`${path}.json`, JSON.stringify({ status: answer.status, headers }));
        if (asked % 100 === 0) console.log(`${asked} requests to ${values.from}`);
      })().finally(() => running.delete(id));
      running.set(id, fetching);
    }
    try {
      await fetching;
    } catch (error) {
      console.log(String(error));
      return send(502, {});
    }
  }
  const meta = JSON.parse(readFileSync(`${path}.json`, "utf8"));
  send(meta.status, meta.headers, readFileSync(path));
};

const socket = join(cache, "socket", "gateway.sock");
mkdirSync(dirname(socket), { recursive: true });
rmSync(socket, { force: true });
createServer(gateway).listen(socket);
createServer(gateway).listen(Number(values.port), values.host, () =>
  console.log(`gateway on http://${values.host}:${values.port} and ${socket}`),
);
