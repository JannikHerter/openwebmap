/**
 * What the bench's local servers (bench-server.ts, speed/) share: a build's files the way the
 * gateway serves them, and one backend answer from an upstream gateway.
 */
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import type { Http2ServerRequest } from "node:http2";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";

export const BACKEND = /^\/(api|tiles|map-assets)\//;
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

export interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** A write that production would pass on to others: never sent upstream. */
export const publicWrite = (req: Http2ServerRequest) =>
  req.method === "POST" && PUBLIC_WRITES.test(req.url.split("?")[0] ?? "");

export async function requestBody(req: Http2ServerRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Two requests with the same key get the same answer from the upstream. */
export const requestKey = (req: Http2ServerRequest, payload: Buffer) =>
  [
    req.method,
    req.url,
    req.headers.range ?? "",
    payload.length ? createHash("sha256").update(payload).digest("hex") : "",
  ].join(" ");

export async function askUpstream(
  upstream: string,
  req: Http2ServerRequest,
  payload: Buffer,
): Promise<Answer> {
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

/**
 * A file of the build, like the gateway's try_files {path} {path}.html /index.html. `known`: the
 * request's If-None-Match, for a page the browser already has.
 */
export function buildFile(
  dist: string,
  urlPath: string,
  acceptsBr: boolean,
  known?: string,
): Answer {
  let path: string;
  try {
    path = normalize(decodeURIComponent(urlPath));
  } catch {
    return { status: 400, headers: {}, body: Buffer.alloc(0) };
  }
  const candidates = [path, `${path}.html`];
  // never the page for a missing bundle file or sprite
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
      etag: `"${createHash("sha256").update(readFileSync(full)).digest("hex").slice(0, 16)}"`,
    };
    if (known === headers.etag) return { status: 304, headers, body: Buffer.alloc(0) };
    if (acceptsBr && existsSync(`${full}.br`)) {
      headers["content-encoding"] = "br";
      return { status: 200, headers, body: readFileSync(`${full}.br`) };
    }
    return { status: 200, headers, body: readFileSync(full) };
  }
  return { status: 404, headers: {}, body: Buffer.from("not found") };
}

/** A certificate for 127.0.0.1, and its key's hash for Chrome's list of trusted ones. */
export function localCertificate() {
  const dir = mkdtempSync(join(tmpdir(), "owm-bench-server-"));
  const [keyFile, certFile] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  const options =
    "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1";
  execFileSync("openssl", [...options.split(" "), "-keyout", keyFile, "-out", certFile], {
    stdio: "ignore",
  });
  const [key, cert] = [readFileSync(keyFile), readFileSync(certFile)];
  rmSync(dir, { recursive: true });
  const spki = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
  return { key, cert, spki: createHash("sha256").update(spki).digest("base64") };
}
