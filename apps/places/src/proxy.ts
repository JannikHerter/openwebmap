import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Image proxy. The browser only ever loads images from our origin; we fetch them from
 * Wikimedia/Panoramax once and cache them on disk.
 *
 * Only URLs we signed ourselves are served (HMAC), so this is not an open proxy that
 * anyone could use to fetch arbitrary URLs through our server.
 */

export function sign(secret: string, src: string): string {
  return createHmac("sha256", secret).update(src).digest("base64url").slice(0, 22);
}

export function verify(secret: string, src: string, signature: string): boolean {
  const expected = Buffer.from(sign(secret, src));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function proxyUrl(prefix: string, secret: string, src: string): string {
  return `${prefix}/v1/image/${sign(secret, src)}?src=${encodeURIComponent(src)}`;
}

/**
 * Hosts we fetch images from (defence in depth on top of the signature): Wikimedia, and the
 * Panoramax instances whose pictures cover our region. The other instances of the Panoramax
 * federation are added at run time from its instance list (`allowFederatedHosts`, those with
 * an open licence): pictures of our region sit on a dozen of them (OSM Belgium, private ones
 * in Germany and the Netherlands), and new ones appear every few months.
 */
const ALLOWED_HOSTS = [
  /(^|\.)wikimedia\.org$/,
  /(^|\.)panoramax\.xyz$/,
  /^panoramax\.openstreetmap\.fr$/,
  /^panoramax\.ign\.fr$/,
  // MapComplete's instance (federated with panoramax.xyz; licence per picture, as elsewhere)
  /^panoramax\.mapcomplete\.org$/,
];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

let federatedHosts: readonly string[] = [];

/** The Panoramax federation's instances (host names), replacing the previous list. */
export function allowFederatedHosts(hosts: readonly string[]): void {
  federatedHosts = hosts.map((h) => h.toLowerCase());
}

export function allowedSource(src: string): boolean {
  try {
    const url = new URL(src);
    if (url.protocol !== "https:") return false;
    const host = url.hostname;
    if (ALLOWED_HOSTS.some((re) => re.test(host))) return true;
    // an instance may serve its files from a subdomain (images.panoramax.osm.be); a host from
    // someone else's list only on the standard port, not whatever service listens elsewhere
    return url.port === "" && federatedHosts.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** The body, or undefined (and the download stopped) once it passes `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Buffer | undefined> {
  if (Number(res.headers.get("content-length") ?? 0) > max) {
    await res.body?.cancel();
    return undefined;
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export interface CachedImage {
  body: Buffer;
  contentType: string;
}

export class ImageCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private writes = 0;
  private readonly inflight = new Map<string, Promise<CachedImage | undefined>>();
  private readonly userAgent: string;

  constructor(dir: string, maxBytes: number, userAgent: string) {
    this.dir = join(dir, "images");
    this.maxBytes = maxBytes;
    this.userAgent = userAgent;
    mkdirSync(this.dir, { recursive: true });
  }

  /**
   * Starts fetching an image the browser will ask for in a moment (a place card's first
   * photo): its request then waits for this download instead of starting its own.
   */
  warm(src: string): void {
    this.get(src).catch(() => {});
  }

  async get(src: string): Promise<CachedImage | undefined> {
    const key = createHash("sha256").update(src).digest("hex");
    const file = join(this.dir, key);
    // async: a burst of photo requests must not stall everything else on disk reads
    const hit = await Promise.all([
      readFile(`${file}.bin`),
      readFile(`${file}.type`, "utf8"),
    ]).catch(() => undefined);
    if (hit) return { body: hit[0], contentType: hit[1] };
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.fetchAndStore(src, file).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    return pending;
  }

  private async fetchAndStore(src: string, file: string): Promise<CachedImage | undefined> {
    // redirects are followed by hand (at most two), each target checked like the source
    let url = src;
    let res: Response | undefined;
    for (let hop = 0; hop < 3; hop++) {
      if (!allowedSource(url)) return undefined;
      res = await fetch(url, {
        headers: { "user-agent": this.userAgent },
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      await res.body?.cancel();
      url = new URL(location, url).toString();
      res = undefined;
    }
    if (!res) return undefined;
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.startsWith("image/")) {
      await res.body?.cancel();
      return undefined;
    }
    const body = await readCapped(res, MAX_IMAGE_BYTES);
    if (!body) return undefined;
    // each file appears whole (temp file + rename), the body last: a reader that finds both
    // never gets half an image (served with a long cache lifetime)
    const tmp = `${file}.${process.pid}.${++this.writes}.tmp`;
    await writeFile(tmp, contentType);
    await rename(tmp, `${file}.type`);
    await writeFile(tmp, body);
    await rename(tmp, `${file}.bin`);
    if (this.writes % 50 === 0) void this.prune().catch(() => {});
    return { body, contentType };
  }

  /** Deletes the oldest files when the cache is over its size limit. */
  async prune(): Promise<void> {
    const names = (await readdir(this.dir)).filter((f) => f.endsWith(".bin"));
    const files = (
      await Promise.all(
        names.map(async (f) => {
          const st = await stat(join(this.dir, f)).catch(() => undefined);
          return st ? { f, size: st.size, at: st.mtimeMs } : undefined;
        }),
      )
    )
      .filter((x) => x !== undefined)
      .sort((a, b) => a.at - b.at);
    let total = files.reduce((s, x) => s + x.size, 0);
    for (const x of files) {
      if (total <= this.maxBytes) break;
      await rm(join(this.dir, x.f), { force: true });
      await rm(join(this.dir, x.f.replace(/\.bin$/, ".type")), { force: true });
      total -= x.size;
    }
  }
}
