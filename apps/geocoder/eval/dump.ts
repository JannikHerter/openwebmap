/**
 * Streaming reader for the Photon/Nominatim JSON dumps (`*.jsonl.zst`), used by gen.ts.
 *
 * The dumps are huge once decompressed (the Netherlands alone is ~50 GB, mostly polygon
 * geometries at the end of each line), so lines are split on raw bytes and only the part before
 * `,"geometry":` is ever decoded, and only in parts (see `DumpLine`). Callers use the cheap
 * field extractors below before a full parse of the few lines they keep.
 */
import { spawn } from "node:child_process";

const GEOMETRY = Buffer.from(',"geometry":');
const ADDRESS = Buffer.from('"address":{');
const CENTROID = Buffer.from('"centroid":[');
const NEWLINE = 10;
const CLOSE_BRACE = 0x7d;
/** Check a long partial line for the geometry key once it has grown by this much. */
const CHECK_STEP = 1 << 18;

/**
 * One line of a dump, decoded lazily: `pre` is everything before the (often huge, all the
 * languages of the city and state) `address` object, `tail` everything after it up to the
 * geometry, `head()` the whole line before the geometry.
 */
export class DumpLine {
  buf: Buffer = Buffer.alloc(0);
  lineNo = 0;
  #end = 0;
  #addrStart = -1;
  #addrEnd = -1;
  #pre: string | undefined;
  #tail: string | undefined;

  set(buf: Buffer, lineNo: number): void {
    this.buf = buf;
    this.lineNo = lineNo;
    const g = buf.indexOf(GEOMETRY);
    this.#end = g < 0 ? buf.length : g;
    this.#addrStart = buf.indexOf(ADDRESS);
    if (this.#addrStart > this.#end) this.#addrStart = -1;
    this.#addrEnd = this.#addrStart < 0 ? -1 : buf.indexOf(CLOSE_BRACE, this.#addrStart);
    this.#pre = undefined;
    this.#tail = undefined;
  }

  /** The line up to the address object (ids, keys, importance, names, house number). */
  get pre(): string {
    this.#pre ??= this.buf.toString("utf8", 0, this.#addrStart < 0 ? this.#end : this.#addrStart);
    return this.#pre;
  }

  /** After the address object: extra tags, postcode, country code, centroid, bbox. */
  get tail(): string {
    this.#tail ??= this.#addrEnd < 0 ? "" : this.buf.toString("utf8", this.#addrEnd + 1, this.#end);
    return this.#tail;
  }

  /** The whole line before the geometry. */
  head(): string {
    return this.buf.toString("utf8", 0, this.#end);
  }

  /** `"centroid":[lon,lat]`, read without decoding the line. */
  centroid(): [number, number] | undefined {
    const at = this.buf.lastIndexOf(CENTROID, this.#end);
    if (at < 0) return undefined;
    return centroidOf(this.buf.toString("latin1", at, Math.min(at + 64, this.#end)));
  }
}

/** Calls `onLine(line)` for every line of the zstd-compressed file (the object is reused). */
export function streamLines(file: string, onLine: (line: DumpLine) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn("zstd", ["-dcq", file], { stdio: ["ignore", "pipe", "inherit"] });
    const line = new DumpLine();
    let parts: Buffer[] = [];
    let partLen = 0;
    let nextCheck = CHECK_STEP;
    let skipping = false;
    let lineNo = 0;

    const emit = (buf: Buffer) => {
      line.set(buf, lineNo++);
      onLine(line);
    };

    proc.stdout.on("data", (chunk: Buffer) => {
      let start = 0;
      while (start < chunk.length) {
        const nl = chunk.indexOf(NEWLINE, start);
        if (skipping) {
          if (nl < 0) return;
          skipping = false;
          start = nl + 1;
          continue;
        }
        if (nl < 0) {
          parts.push(chunk.subarray(start));
          partLen += chunk.length - start;
          if (partLen >= nextCheck) {
            const joined = Buffer.concat(parts);
            const g = joined.indexOf(GEOMETRY);
            if (g >= 0) {
              emit(joined.subarray(0, g));
              skipping = true;
              parts = [];
              partLen = 0;
              nextCheck = CHECK_STEP;
            } else {
              parts = [joined];
              nextCheck = partLen * 2;
            }
          }
          return;
        }
        const seg = chunk.subarray(start, nl);
        if (parts.length) {
          parts.push(seg);
          emit(Buffer.concat(parts));
          parts = [];
          partLen = 0;
          nextCheck = CHECK_STEP;
        } else {
          emit(seg);
        }
        start = nl + 1;
      }
    });
    proc.stdout.on("end", () => {
      if (!skipping && partLen) emit(Buffer.concat(parts));
    });
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0 ? resolve(lineNo) : reject(new Error(`zstd exited with ${code} for ${file}`)),
    );
  });
}

/** The string value of `"key":"…"` (first occurrence), undefined if absent. Unescapes simply. */
export function strField(head: string, key: string, from = 0): string | undefined {
  const pat = `"${key}":"`;
  const at = head.indexOf(pat, from);
  if (at < 0) return undefined;
  const s = at + pat.length;
  let e = head.indexOf('"', s);
  while (e > 0 && head[e - 1] === "\\") {
    // count backslashes: an even number means the quote is not escaped
    let bs = 0;
    for (let i = e - 1; head[i] === "\\"; i--) bs++;
    if (bs % 2 === 0) break;
    e = head.indexOf('"', e + 1);
  }
  if (e < 0) return undefined;
  const raw = head.slice(s, e);
  return raw.includes("\\") ? (JSON.parse(`"${raw}"`) as string) : raw;
}

/** The number value of `"key":123.4` (first occurrence). */
export function numField(head: string, key: string): number | undefined {
  const pat = `"${key}":`;
  const at = head.indexOf(pat);
  if (at < 0) return undefined;
  const v = Number.parseFloat(head.slice(at + pat.length, at + pat.length + 32));
  return Number.isFinite(v) ? v : undefined;
}

/** `"centroid":[lon,lat]`. */
export function centroidOf(head: string): [number, number] | undefined {
  const at = head.lastIndexOf('"centroid":[');
  if (at < 0) return undefined;
  const end = head.indexOf("]", at);
  const comma = head.indexOf(",", at);
  if (end < 0 || comma < 0 || comma > end) return undefined;
  const lon = Number.parseFloat(head.slice(at + 12, comma));
  const lat = Number.parseFloat(head.slice(comma + 1, end));
  return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : undefined;
}

/** The `"name":{…}` object of the place (names never contain a closing brace in practice). */
export function nameObject(head: string): Record<string, string> | undefined {
  const at = head.indexOf('"name":{');
  if (at < 0) return undefined;
  const end = head.indexOf("}", at);
  if (end < 0) return undefined;
  try {
    return JSON.parse(head.slice(at + 7, end + 1)) as Record<string, string>;
  } catch {
    return undefined;
  }
}

/** Fields of one place as gen.ts uses them (from a full parse of the head). */
export interface DumpPlace {
  place_id?: string;
  object_type?: "N" | "W" | "R";
  object_id?: number;
  osm_key: string;
  osm_value: string;
  address_type?: string;
  importance?: number;
  name?: Record<string, string>;
  housenumber?: string;
  address?: Record<string, string | string[]>;
  postcode?: string;
  country_code?: string;
  centroid: [number, number];
  extra?: Record<string, string>;
}

/** Parses a head (closing the truncated JSON) into the first place of the line. */
export function parseHead(head: string): DumpPlace | undefined {
  const text = head.endsWith("}]}") ? head : `${head}}]}`;
  try {
    const o = JSON.parse(text) as { type?: string; content?: DumpPlace[] };
    if (o.type !== "Place") return undefined;
    return o.content?.[0];
  } catch {
    return undefined;
  }
}
