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
  // photos in open reviews (reviews.ts signs only those of its own store)
  /^files\.mangrove\.reviews$/,
];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// IGN's Panoramax catalogue now links straight to these JPEGs. The picture's UUID
// starts with four pairs of hex digits stored as directories. Never allow the whole bucket.
const IGN_DERIVATES = "https://panoramax-storage-public-fast.s3.gra.perf.cloud.ovh.net/derivates/";
const IGN_JPEG =
  /^(?:[0-9a-f]{2}\/){4}(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/(?:sd|thumb|tiles\/\d+_\d+)\.jpg$/;

let federatedHosts: readonly string[] = [];

/** The Panoramax federation's instances (host names), replacing the previous list. */
export function allowFederatedHosts(hosts: readonly string[]): void {
  federatedHosts = hosts.map((h) => h.toLowerCase());
}

export function allowedSource(src: string): boolean {
  try {
    if (src.startsWith(IGN_DERIVATES)) return IGN_JPEG.test(src.slice(IGN_DERIVATES.length));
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
export async function readCapped(res: Response, max: number): Promise<Buffer | undefined> {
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

/** After a refusal without `Retry-After` a Panoramax instance is left alone this long. */
const PAUSE_MS = 2_000;
/** For a while after a refusal, the tiles of 360° pictures are asked for one by one. */
const CAREFUL_MS = 60_000;
const TILE_GAP_MS = 1_000;
/** Nobody waits longer than this for an instance (the Android app gives up after 15 s). */
const MAX_WAIT_MS = 10_000;

/** The image's server has too many requests from us: there may be an image, later. */
export class UpstreamBusy extends Error {
  readonly retryAfterS: number;

  constructor(waitMs: number) {
    super("upstream busy");
    this.retryAfterS = Math.max(5, Math.ceil(waitMs / 1000));
  }
}

/** Rejects at once when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    const left = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", left, { once: true });
  });
}

/** A Panoramax instance that refused a request: to it, all our visitors are one client. */
interface Refusal {
  pausedUntil: number;
  nextTileAt: number;
  carefulUntil: number;
}

export class ImageCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private writes = 0;
  private readonly inflight = new Map<string, Promise<CachedImage | undefined>>();
  private readonly refusals = new Map<string, Refusal>();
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

  /** Drops our copy of an image that was taken back (a deleted review's photo). */
  async forget(src: string): Promise<void> {
    const file = join(this.dir, createHash("sha256").update(src).digest("hex"));
    await rm(`${file}.bin`, { force: true });
    await rm(`${file}.type`, { force: true });
  }

  /**
   * The image, or undefined if there is none. One that its server refused (429) is asked for
   * once more after a pause; throws `UpstreamBusy` if that fails too or takes too long.
   * `signal`: the client has gone, so stop waiting. `kind`: a tile of a 360° picture, which is
   * shown blurry until its tiles arrive: they go behind whole pictures. One fetched ahead of a
   * step that may never come isn't asked for at all for a while after a refusal.
   */
  async get(
    src: string,
    signal?: AbortSignal,
    kind?: "tile" | "ahead",
  ): Promise<CachedImage | undefined> {
    const key = createHash("sha256").update(src).digest("hex");
    const file = join(this.dir, key);
    const host = URL.parse(src)?.hostname ?? "";
    const giveUpAt = Date.now() + MAX_WAIT_MS;
    let refused = false;
    for (;;) {
      // async: a burst of photo requests must not stall everything else on disk reads
      const hit = await Promise.all([
        readFile(`${file}.bin`),
        readFile(`${file}.type`, "utf8"),
      ]).catch(() => undefined);
      if (hit) return { body: hit[0], contentType: hit[1] };
      let pending = this.inflight.get(key);
      if (!pending) {
        // gone while the disk was read: don't take a turn from those still waiting
        signal?.throwIfAborted();
        const waitMs = this.takeTurn(host, kind);
        if (waitMs > 0) {
          // (the browser would let the step wait for the request made ahead of it)
          if (kind === "ahead" || Date.now() + waitMs > giveUpAt) throw new UpstreamBusy(waitMs);
          await sleep(waitMs, signal);
          continue;
        }
        pending = this.fetchAndStore(src, file).finally(() => this.inflight.delete(key));
        this.inflight.set(key, pending);
      }
      try {
        return await pending;
      } catch (err) {
        if (!(err instanceof UpstreamBusy) || refused) throw err;
        refused = true;
      }
    }
  }

  /** 0: ask `host` now; else how long to leave it alone before trying again. */
  private takeTurn(host: string, kind: "tile" | "ahead" | undefined): number {
    const refusal = this.refusals.get(host);
    const now = Date.now();
    if (!refusal || now >= refusal.carefulUntil) return 0;
    if (kind === "ahead") return refusal.carefulUntil - now;
    const at = kind === "tile" ? refusal.nextTileAt : refusal.pausedUntil;
    if (now < at) return at - now;
    refusal.nextTileAt = now + TILE_GAP_MS;
    return 0;
  }

  private refusedBy(host: string, res: Response): UpstreamBusy {
    const now = Date.now();
    // seconds or a date
    const header = res.headers.get("retry-after") ?? "";
    const asked = Number(header) * 1000 || Date.parse(header) - now || 0;
    const pauseMs = Math.max(asked, PAUSE_MS);
    const before = this.refusals.get(host);
    if (!before || now >= before.carefulUntil)
      console.warn(
        `${new Date(now).toISOString()} images: ${host} refuses requests (HTTP ${res.status}), slowing down`,
      );
    const pausedUntil = Math.max(now + pauseMs, before?.pausedUntil ?? 0);
    const carefulUntil = pausedUntil + CAREFUL_MS;
    this.refusals.set(host, { pausedUntil, nextTileAt: pausedUntil, carefulUntil });
    return new UpstreamBusy(pauseMs);
  }

  private async fetchAndStore(src: string, file: string): Promise<CachedImage | undefined> {
    // redirects are followed by hand (at most two), each target checked like the source
    let url = src;
    let res: Response | undefined;
    for (let hop = 0; hop < 3; hop++) {
      // Only IGN's own picture API may redirect to its storage.
      if (hop > 0 && url.startsWith(IGN_DERIVATES)) {
        if (hop !== 1 || !src.startsWith("https://panoramax.ign.fr/api/pictures/"))
          return undefined;
      } else if (!allowedSource(url)) return undefined;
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
    // not Wikimedia: it also answers 429 for a single thumbnail it can't draw
    const { hostname } = new URL(src);
    if ((res.status === 429 || res.status === 503) && !hostname.endsWith("wikimedia.org")) {
      await res.body?.cancel();
      throw this.refusedBy(hostname, res);
    }
    let contentType = res.headers.get("content-type") ?? "";
    // Some IGN files are labelled as generic binary data. Check the JPEG signature
    // before serving those, and never forward the generic type to the browser.
    const binary = url.startsWith(IGN_DERIVATES) && contentType === "binary/octet-stream";
    // (no SVG from a review: opened from our address it could run a script there)
    const script = hostname === "files.mangrove.reviews" && contentType.startsWith("image/svg");
    if (!res.ok || (!binary && !contentType.startsWith("image/")) || script) {
      await res.body?.cancel();
      return undefined;
    }
    const body = await readCapped(res, MAX_IMAGE_BYTES);
    if (!body) return undefined;
    if (binary) {
      if (body[0] !== 0xff || body[1] !== 0xd8 || body[2] !== 0xff) return undefined;
      contentType = "image/jpeg";
    }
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
