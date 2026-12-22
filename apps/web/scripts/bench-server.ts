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
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createSecureServer, type Http2ServerRequest, type Http2ServerResponse } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";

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

const BACKEND = /^\/(api|tiles|map-assets)\//;
/** What the places service passes on to others: OSM notes, Mangrove reviews, fuel price complaints. */
const PUBLIC_WRITES = /^\/api\/places\/v1\/(notes|reviews|fuel\/complaints)$/;
/** Content-hashed files: cached for good, as the gateway does (infra/caddy/Caddyfile). */
const IMMUTABLE = /^\/(assets|map-sprites)\//;
/** Headers of an upstream answer the browser gets too (not its encoding: fetch decodes it). */
const KEEP = ["content-type", "cache-control", "content-range", "accept-ranges", "etag"];
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".pbf": "application/x-protobuf",
};

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}
/** Per request (method, URL, range, body): the upstream's answer, shared by all builds. */
const cache = new Map<string, Promise<Answer>>();
const stats = dists.map(() => ({ requests: 0, fromCache: 0, fromUpstream: 0, upstreamErrors: 0 }));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function body(req: Http2ServerRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function fromUpstream(req: Http2ServerRequest, payload: Buffer): Promise<Answer> {
  const headers: Record<string, string> = { "user-agent": "openwebmap-bench" };
  for (const name of ["range", "accept", "accept-language", "content-type"]) {
    const value = req.headers[name];
    if (typeof value === "string") headers[name] = value;
  }
  const res = await fetch(`${upstream}${req.url}`, {
    method: req.method,
    headers,
    body: payload.length ? new Uint8Array(payload) : undefined,
    redirect: "manual",
  });
  const kept: Record<string, string> = {};
  for (const name of KEEP) {
    const value = res.headers.get(name);
    if (value) kept[name] = value;
  }
  return { status: res.status, headers: kept, body: Buffer.from(await res.arrayBuffer()) };
}

async function backend(req: Http2ServerRequest, side: number): Promise<Answer> {
  const path = req.url.split("?")[0] ?? "";
  if (req.method === "POST" && PUBLIC_WRITES.test(path))
    return { status: 404, headers: {}, body: Buffer.from("not sent upstream by bench-server") };
  const payload = await body(req);
  const key = [
    req.method,
    req.url,
    req.headers.range ?? "",
    payload.length ? createHash("sha256").update(payload).digest("hex") : "",
  ].join(" ");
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
  const answer = fromUpstream(req, payload);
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

async function file(dist: string, urlPath: string, acceptsBr: boolean): Promise<Answer> {
  let path: string;
  try {
    path = normalize(decodeURIComponent(urlPath));
  } catch {
    return { status: 400, headers: {}, body: Buffer.alloc(0) };
  }
  // like the gateway's try_files {path} {path}.html /index.html; never the page for a missing
  // bundle file or sprite
  const candidates = [path, `${path}.html`];
  if (!IMMUTABLE.test(path)) candidates.push("/index.html");
  for (const candidate of candidates) {
    const full = join(dist, candidate);
    if (!full.startsWith(dist + sep) || !existsSync(full) || !statSync(full).isFile()) continue;
    const headers: Record<string, string> = {
      "content-type": TYPES[extname(full)] ?? "application/octet-stream",
      "cache-control": IMMUTABLE.test(candidate)
        ? "public, max-age=31536000, immutable"
        : "no-cache",
      vary: "Accept-Encoding",
    };
    if (acceptsBr && existsSync(`${full}.br`)) {
      headers["content-encoding"] = "br";
      return { status: 200, headers, body: await readFile(`${full}.br`) };
    }
    return { status: 200, headers, body: await readFile(full) };
  }
  return { status: 404, headers: {}, body: Buffer.from("not found") };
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
      : await file(dist, path, /\bbr\b/.test(String(req.headers["accept-encoding"] ?? "")));
  } catch (e) {
    answer = { status: 502, headers: {}, body: Buffer.from(String(e)) };
  }
  if (delay) await sleep(delay);
  if (res.destroyed) return;
  res.writeHead(answer.status, answer.headers);
  if (req.method === "HEAD") res.end();
  else res.end(answer.body);
}

const certDir = mkdtempSync(join(tmpdir(), "owm-bench-server-"));
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-days",
    "2",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
    "-keyout",
    join(certDir, "key.pem"),
    "-out",
    join(certDir, "cert.pem"),
  ],
  { stdio: "ignore" },
);
const key = readFileSync(join(certDir, "key.pem"));
const cert = readFileSync(join(certDir, "cert.pem"));
rmSync(certDir, { recursive: true });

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
