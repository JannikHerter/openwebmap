import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

/** A JSON answer ready to send: compressed once, with the ETag of its text. */
export interface CachedBody {
  gzip: Uint8Array<ArrayBuffer>;
  etag: string;
}

interface Entry {
  version: number;
  body: Promise<CachedBody>;
  /** Compressed size plus `ENTRY_BYTES`, once known (0 while it is being built). */
  bytes: number;
}

/**
 * What an entry costs besides its body (key, ETag, objects), roughly: answers for empty views
 * are under 100 bytes, and without this a client asking for ever new ones could park
 * hundreds of thousands of them.
 */
const ENTRY_BYTES = 1024;

/**
 * Keeps the answers for the views asked most recently. The web app snaps its flow requests
 * to a grid (apps/web/src/traffic/grid.ts), so people looking at the same city ask for the
 * same views: one of them pays for the scan, the JSON and the compression, the others get
 * the stored bytes. An entry is good while the caller's `version` stands.
 */
export class ResponseCache {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = 24 * 1024 * 1024) {
    this.maxBytes = maxBytes;
  }

  get(key: string, version: number, build: () => unknown): Promise<CachedBody> {
    const hit = this.entries.get(key);
    if (hit && hit.version === version) {
      // most recently used last
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.body;
    }
    if (hit) this.drop(key, hit);
    const json = JSON.stringify(build());
    const etag = `W/"${createHash("sha1").update(json).digest("base64url")}"`;
    const entry: Entry = {
      version,
      bytes: 0,
      // zlib's buffers are never shared memory
      body: gzipAsync(json).then((gzip) => ({ gzip: gzip as Uint8Array<ArrayBuffer>, etag })),
    };
    this.entries.set(key, entry);
    entry.body.then(
      ({ gzip }) => {
        if (this.entries.get(key) !== entry) return;
        entry.bytes = gzip.length + ENTRY_BYTES;
        this.bytes += entry.bytes;
        // least recently used first; an answer larger than the whole cache isn't kept
        for (const [k, e] of this.entries) {
          if (this.bytes <= this.maxBytes) break;
          this.drop(k, e);
        }
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.body;
  }

  private drop(key: string, entry: Entry): void {
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }
}

/**
 * Whether a client takes gzip (`Accept-Encoding`): named, or by `*`, with a weight above 0.
 * No header means no.
 */
export function acceptsGzip(header: string | undefined): boolean {
  if (!header) return false;
  let wildcard = false;
  for (const part of header.split(",")) {
    const [name, ...params] = part.split(";").map((p) => p.trim().toLowerCase());
    if (name !== "gzip" && name !== "*") continue;
    const q = params.find((p) => p.startsWith("q="));
    const accepted = q === undefined || Number(q.slice(2)) > 0;
    if (name === "gzip") return accepted;
    wildcard = accepted;
  }
  return wildcard;
}
