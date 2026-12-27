/**
 * Serves builds of the web app for `bench` where the Docker stack isn't (CI's `web-perf`
 * job, .github/workflows/web-perf.yml): each build on a port of its own, over HTTP/2 with TLS,
 * with production's cache headers and the build's Brotli copies, and every backend request
 * (/api, /tiles, /map-assets) answered from one cache that both builds share. The cache is
 * filled from an upstream gateway (openwebmap.org) the first time a request is seen, so a
 * warm-up pass of the same bench fetches what the measured pass will ask for, and the
 * measured pass times the builds, not the internet and production's load.
 *
 *   node scripts/bench-server.ts <dist> [<dist> …] [--upstream=https://openwebmap.org]
 *       [--delay=40]
 *     prints one URL per build, in the order given, then serves until stopped
 *     --delay   ms before every answer, static files included: the round trip a real
 *               network has (bench's --rtt blocks the service worker; this doesn't)
 *
 *   GET <url>/__bench/stats         answers from the cache and from upstream, per build
 *   GET <url>/__bench/stats?reset   the same, and starts counting again
 *
 * The certificate is made with `openssl` at start, for 127.0.0.1; bench trusts it by its key.
 * Writes that production would pass on to OSM or Mangrove are refused, as by the dev server's
 * proxy (vite.config.ts). The cache lives in memory only.
 */
import { existsSync } from "node:fs";
import { createSecureServer, type Http2ServerRequest, type Http2ServerResponse } from "node:http2";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import {
  type Answer,
  askUpstream,
  BACKEND,
  buildFile,
  localCertificate,
  publicWrite,
  requestBody,
  requestKey,
} from "./gateway.ts";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.slice(2).split("=");
      return [k as string, v ?? "1"];
    }),
);
const dists = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("--"))
  .map((d) => resolve(d));
if (!dists.length) {
  console.error("usage: bench-server.ts <dist> [<dist> …] [--upstream=url] [--delay=ms]");
  process.exit(2);
}
for (const dist of dists)
  if (!existsSync(join(dist, "index.html"))) {
    console.error(`no build in ${dist}`);
    process.exit(1);
  }
const upstream = (args.get("upstream") ?? "https://openwebmap.org").replace(/\/$/, "");
const delay = Number(args.get("delay") ?? 40);

/** Per request (method, URL, range, accepted encodings, body): the upstream's answer, shared by all builds. */
const cache = new Map<string, Promise<Answer>>();
const stats = dists.map(() => ({ requests: 0, fromCache: 0, fromUpstream: 0, upstreamErrors: 0 }));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function backend(req: Http2ServerRequest, side: number): Promise<Answer> {
  if (publicWrite(req))
    return { status: 404, headers: {}, body: Buffer.from("not sent upstream by bench-server") };
  const payload = await requestBody(req);
  const key = requestKey(req, payload);
  const seen = cache.get(key);
  const stat = stats[side] as (typeof stats)[number];
  if (seen) {
    stat.fromCache++;
    return seen;
  }
  stat.fromUpstream++;
  // which requests the warm-up didn't see (in the job's artifact)
  console.error(
    `upstream ${"AB"[side] ?? side} ${req.method} ${req.url} ${req.headers.range ?? ""}`,
  );
  const answer = askUpstream(upstream, req, payload);
  cache.set(key, answer);
  try {
    const a = await answer;
    // a rate limit or a failing service is no answer to replay
    if (a.status === 429 || a.status >= 500) {
      stat.upstreamErrors++;
      cache.delete(key);
    }
    return a;
  } catch (e) {
    stat.upstreamErrors++;
    cache.delete(key);
    throw e;
  }
}

async function handle(
  dist: string,
  side: number,
  req: Http2ServerRequest,
  res: Http2ServerResponse,
) {
  const path = req.url.split("?")[0] ?? "/";
  if (path === "/__bench/stats") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ upstream, delay, cached: cache.size, builds: stats }));
    if (req.url.includes("?reset"))
      for (const s of stats)
        Object.assign(s, { requests: 0, fromCache: 0, fromUpstream: 0, upstreamErrors: 0 });
    return;
  }
  (stats[side] as (typeof stats)[number]).requests++;
  let answer: Answer;
  try {
    answer = BACKEND.test(path)
      ? await backend(req, side)
      : buildFile(
          dist,
          path,
          /\bbr\b/.test(String(req.headers["accept-encoding"] ?? "")),
          req.headers["if-none-match"],
        );
  } catch (e) {
    answer = { status: 502, headers: {}, body: Buffer.from(String(e)) };
  }
  if (delay) await sleep(delay);
  if (res.destroyed) return;
  res.writeHead(answer.status, answer.headers);
  if (req.method === "HEAD") res.end();
  else res.end(answer.body);
}

const { key, cert } = localCertificate();

const urls = await Promise.all(
  dists.map(
    (dist, side) =>
      new Promise<string>((ready) => {
        const server = createSecureServer({ key, cert, allowHTTP1: true }, (req, res) => {
          void handle(dist, side, req, res);
        });
        server.listen(0, "127.0.0.1", () =>
          ready(`https://127.0.0.1:${(server.address() as AddressInfo).port}`),
        );
      }),
  ),
);
console.log(urls.join(" "));
