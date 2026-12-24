/**
 * Reads tiles out of the basemap's PMTiles archive (spec v3) before the app is there. It asks
 * for the same byte ranges at the same addresses as the app's own reader (map/pmtiles.ts), which
 * takes the answers from here instead of downloading them again.
 */
import type { RangeResponse } from "pmtiles";

/** The answers so far, by address. `undefined`: it failed, the app asks itself. */
export type Ranges = Map<string, Promise<RangeResponse | undefined>>;

interface Entry {
  id: number;
  offset: number;
  length: number;
  /** 0: not a tile, but a directory with those from `id` on. */
  run: number;
}
/** The header and, behind it, the first directory: what the pmtiles library asks for too. */
const START = 16384;

export function openArchive(url: string, ranges: Ranges) {
  const read = async (offset: number, length: number): Promise<RangeResponse> => {
    const end = offset + length - 1;
    const key = `${url}?r=${offset}-${end}`;
    let answer = ranges.get(key);
    if (!answer) {
      answer = fetch(key, { headers: { range: `bytes=${offset}-${end}` } }).then(
        async (response) => {
          const etag = response.headers.get("etag");
          if (response.status !== 206 || !etag || etag.startsWith("W/")) return;
          return { data: await response.arrayBuffer(), etag };
        },
      );
      answer = answer.catch(() => undefined);
      ranges.set(key, answer);
    }
    const found = await answer;
    if (!found) throw new Error("no answer");
    return found;
  };

  const start = read(0, START).then(({ data, etag }) => {
    const view = new DataView(data);
    const number = (at: number) => Number(view.getBigUint64(at, true));
    return {
      data,
      etag,
      root: [number(8), number(16)] as const,
      leaves: number(40),
      tiles: number(56),
      zipped: [view.getUint8(97) === 2, view.getUint8(98) === 2] as const,
      maxzoom: view.getUint8(101),
    };
  });
  const directories = new Map<number, Promise<Entry[]>>();
  const directory = (offset: number, length: number) => {
    let entries = directories.get(offset);
    if (!entries) {
      entries = start.then(async ({ data, etag, zipped }) => {
        const inside = offset + length <= data.byteLength;
        const answer = inside
          ? { data: data.slice(offset, offset + length), etag }
          : await read(offset, length);
        // another version of the archive, just now: the app starts again with that one
        if (answer.etag !== etag) throw new Error("changed");
        return entriesOf(zipped[0] ? await unzip(answer.data) : new Uint8Array(answer.data));
      });
      directories.set(offset, entries);
    }
    return entries;
  };

  return {
    maxzoom: start.then((h) => h.maxzoom),
    /** Undefined: there is none. */
    async tile(z: number, x: number, y: number): Promise<Uint8Array | undefined> {
      const { root, leaves, tiles, zipped, etag } = await start;
      const id = tileId(z, x, y);
      let [offset, length] = root;
      for (let depth = 0; depth < 4; depth++) {
        const entry = (await directory(offset, length)).findLast((e) => e.id <= id);
        if (!entry) return;
        if (entry.run) {
          if (id >= entry.id + entry.run) return;
          const answer = await read(tiles + entry.offset, entry.length);
          if (answer.etag !== etag) return;
          return zipped[1] ? unzip(answer.data) : new Uint8Array(answer.data);
        }
        offset = leaves + entry.offset;
        length = entry.length;
      }
      return;
    },
  };
}

async function unzip(data: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function entriesOf(bytes: Uint8Array): Entry[] {
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const b = bytes[at++] as number;
      value += (b & 127) * scale;
      if (b < 128) return value;
    }
  };
  // column by column
  let id = 0;
  const entries: Entry[] = Array.from({ length: varint() }, () => {
    id += varint();
    return { id, offset: 0, length: 0, run: 0 };
  });
  for (const e of entries) e.run = varint();
  for (const e of entries) e.length = varint();
  let end = 0;
  for (const e of entries) {
    const offset = varint();
    // 0: right behind the one before
    e.offset = offset ? offset - 1 : end;
    end = e.offset + e.length;
  }
  return entries;
}

/** Its number along the Hilbert curve, behind all tiles of the zooms before. */
export function tileId(z: number, x: number, y: number): number {
  let id = (4 ** z - 1) / 3;
  let [px, py] = [x, y];
  for (let half = 2 ** (z - 1); half >= 1; half /= 2) {
    const right = px & half ? 1 : 0;
    const down = py & half ? 1 : 0;
    id += half * half * ((3 * right) ^ down);
    if (!down) {
      if (right) [px, py] = [half - 1 - px, half - 1 - py];
      [px, py] = [py, px];
    }
  }
  return id;
}
