import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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

/** Hosts we fetch images from (defence in depth on top of the signature). */
const ALLOWED_HOSTS = [
  /(^|\.)wikimedia\.org$/,
  /(^|\.)panoramax\.[a-z]+$/,
  /(^|\.)panoramax\.[a-z]+\.[a-z]+$/,
];

export function allowedSource(src: string): boolean {
  try {
    const url = new URL(src);
    return url.protocol === "https:" && ALLOWED_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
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

  async get(src: string): Promise<CachedImage | undefined> {
    const key = createHash("sha256").update(src).digest("hex");
    const file = join(this.dir, key);
    if (existsSync(`${file}.bin`)) {
      return {
        body: readFileSync(`${file}.bin`),
        contentType: readFileSync(`${file}.type`, "utf8"),
      };
    }
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.fetchAndStore(src, file).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    return pending;
  }

  private async fetchAndStore(src: string, file: string): Promise<CachedImage | undefined> {
    const res = await fetch(src, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(20_000),
    });
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.startsWith("image/")) return undefined;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > 8 * 1024 * 1024) return undefined;
    writeFileSync(`${file}.bin`, body);
    writeFileSync(`${file}.type`, contentType);
    if (++this.writes % 50 === 0) this.prune();
    return { body, contentType };
  }

  /** Deletes the oldest files when the cache is over its size limit. */
  prune(): void {
    const files = readdirSync(this.dir)
      .filter((f) => f.endsWith(".bin"))
      .map((f) => {
        const st = statSync(join(this.dir, f));
        return { f, size: st.size, at: st.mtimeMs };
      })
      .sort((a, b) => a.at - b.at);
    let total = files.reduce((s, x) => s + x.size, 0);
    for (const x of files) {
      if (total <= this.maxBytes) break;
      rmSync(join(this.dir, x.f), { force: true });
      rmSync(join(this.dir, x.f.replace(/\.bin$/, ".type")), { force: true });
      total -= x.size;
    }
  }
}
