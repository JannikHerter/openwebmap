/** Reuse across Android region downloads. Only the layout of the requested build
 * leaves the server. No source paths, archive reads or list of the phone's files. */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { type PackedIndex, partsTag } from "./offline-corridor.ts";
import type { Recipe } from "./offline-files.ts";

export interface RegionLayout {
  name: string;
  /** One immutable archive, shared by builds with different timestamps (ADR 0018). */
  source: string;
  /** As for a corridor: source offset, wire length, length on disk. */
  parts: number[];
}

/** Split at the same offsets in the basemap even when extracts begin at different
 * tiles. One block fits in AreaFile's copy buffer, so it is checked before any of
 * it becomes a resumable prefix. */
const BLOCK = 256 << 10;

function mapParts({ parts }: Recipe): number[] | null {
  if (parts[0] !== -1 || parts.length < 6) return null;
  const header = parts[2] as number;
  const result = [-1, header, header];
  for (let i = 3; i < parts.length; i += 3) {
    if (parts[i] !== 0) return null;
    let at = parts[i + 1] as number;
    const end = at + (parts[i + 2] as number);
    while (at < end) {
      if (result.length >= 3 * 8192) return null;
      const length = Math.min(BLOCK - (at % BLOCK), end - at);
      result.push(at, length, length);
      at += length;
    }
  }
  return result;
}

/** A packed recipe coalesces adjacent reads, including many tiles. Undo that
 * using this source's small index. A tile includes its tar header, padding and
 * all its gzip members. Only the end of the tar belongs to the region itself. */
async function routingParts({ parts, own }: Recipe, index: string): Promise<number[] | null> {
  if (
    parts.length < 6 ||
    parts.at(-3) !== -1 ||
    parts.at(-2) !== 0 ||
    parts.at(-1) !== own.length ||
    own.length < 18
  )
    return null;
  if ((await stat(index)).size > 4 << 20) return null;
  const { tiles } = JSON.parse(await readFile(index, "utf8")) as PackedIndex;
  const byOffset = new Map(Object.values(tiles).map((t) => [t[0], t]));
  const result: number[] = [];
  for (let i = 0; i < parts.length - 3; i += 3) {
    if (parts[i] !== 0) return null;
    let at = parts[i + 1] as number;
    const end = at + (parts[i + 2] as number);
    while (at < end) {
      const tile = byOffset.get(at);
      if (!tile || result.length >= 3 * 768) return null;
      const [, wire, bytes] = tile;
      if (
        !Number.isSafeInteger(wire) ||
        wire <= 0 ||
        at + wire > end ||
        !Number.isSafeInteger(bytes) ||
        bytes <= 0
      )
        return null;
      result.push(at, wire, bytes);
      at += wire;
    }
  }
  // The tail is a single short member. Its trailer gives its unpacked length.
  result.push(-1, own.length, own.readUInt32LE(own.length - 4));
  return result;
}

export async function regionLayout(dir: string, name: string, recipe: Recipe) {
  const [s] = recipe.sources;
  // (the unpacked .routing.tar has none: its parts are not those of the source)
  if (recipe.sources.length !== 1 || !s || s.gzip) return null;
  const map = name.endsWith(".pmtiles");
  const pattern = map
    ? /^\.sources\/map\.[0-9a-f]+\.pmtiles$/
    : /^\.sources\/routing\.[0-9a-f]+\.tar\.packed$/;
  if (!pattern.test(s.path)) return null;
  const parts = map ? mapParts(recipe) : await routingParts(recipe, resolve(dir, `${s.path}.idx`));
  if (!parts) return null;
  const source = createHash("sha256")
    .update(JSON.stringify([s.path, s.size, s.mtimeMs]))
    .digest("hex");
  const tag = partsTag(`${name}:${source}`, parts);
  const bytes = map ? recipe.size : parts.reduce((n, v, i) => (i % 3 === 2 ? n + v : n), 0);
  return { layout: { name, source, parts }, tag, archive: s, bytes };
}
