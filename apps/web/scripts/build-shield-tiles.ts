/**
 * Builds the road number shields' own tiles (data/tiles/shields.pmtiles) from the basemap
 * archive: per tile, the basemap's road pieces that show a shield at that zoom, with the same
 * geometry, and for each shield slot its text, look and offset, worked out here by evaluating
 * the expressions of the road's country (src/map/basemap/shield-table.ts) with MapLibre's own
 * evaluator. The web map's shield layers then only read these properties
 * (`shieldTileLayers`): the expressions are parsed once, here, not by
 * every MapLibre worker before it lays out the first tile, and not evaluated per road and tile
 * while the map loads (docs/map-style.md#road-shields).
 *
 *   node scripts/build-shield-tiles.ts <basemap.pmtiles> <out.mbtiles> [--threads=N]
 *   node scripts/build-shield-tiles.ts <basemap.pmtiles> --sample=200   # estimate size + time
 *   Add --bbox=west,south,east,north to build or sample just that area.
 *
 * Run by scripts/data/build-shields.sh, which converts the MBTiles into PMTiles.
 */
import { on, once } from "node:events";
import { type FileHandle, open } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike } from "@maplibre/vt-pbf";
import { isCoarserTile } from "@openwebmap/shared/coarser-tile";
import { PbfReader as Pbf } from "pbf";
import { bytesToHeader, type Entry, type Header, readVarint, tileIdToZxy } from "pmtiles";
import { type ShieldTileProps, shieldEvaluator } from "../src/map/basemap/shield-values.ts";
import { SHIELD_TILE_LAYER, SHIELD_TILE_MIN_ZOOM } from "../src/map/basemap/shields.ts";

/** A PMTiles directory (spec v3: varint columns). */
function readDirectory(bytes: Uint8Array): Entry[] {
  const cursor = { buf: bytes, pos: 0 };
  const varint = () => readVarint(cursor);
  const n = varint();
  const entries: Entry[] = Array.from({ length: n }, () => ({
    tileId: 0,
    offset: 0,
    length: 0,
    runLength: 0,
  }));
  let last = 0;
  for (const e of entries) {
    last += varint();
    e.tileId = last;
  }
  for (const e of entries) e.runLength = varint();
  for (const e of entries) e.length = varint();
  entries.forEach((e, i) => {
    const v = varint();
    const prev = entries[i - 1];
    e.offset = v === 0 && prev ? prev.offset + prev.length : v - 1;
  });
  return entries;
}

async function readAt(file: FileHandle, offset: number, length: number) {
  const buf = Buffer.alloc(length);
  let pos = 0;
  while (pos < length) {
    const { bytesRead } = await file.read(buf, pos, length - pos, offset + pos);
    if (!bytesRead) throw new Error(`unexpected end of PMTiles at ${offset + pos}`);
    pos += bytesRead;
  }
  return buf;
}

// Zoom z starts after the sum of 4**i tiles in each lower zoom.
const FIRST_ID = (4 ** SHIELD_TILE_MIN_ZOOM - 1) / 3;

/** Walk in archive order. Yield whole groups to avoid millions of individual promises. */
async function* directories(
  file: FileHandle,
  header: Header,
  offset = header.rootDirectoryOffset,
  length = header.rootDirectoryLength,
): AsyncGenerator<Entry[]> {
  const directory = readDirectory(gunzipSync(await readAt(file, offset, length)));
  let group: Entry[] = [];
  for (const e of directory) {
    if (!e.runLength) {
      if (group.length) yield group;
      group = [];
      yield* directories(file, header, header.leafDirectoryOffset + e.offset, e.length);
    } else if (e.tileId + e.runLength > FIRST_ID) {
      if (e.tileId < FIRST_ID) {
        e.runLength -= FIRST_ID - e.tileId;
        e.tileId = FIRST_ID;
      }
      group.push(e);
    }
  }
  if (group.length) yield group;
}

function intersects(id: number, bbox: number[]) {
  const [w, s, e, n] = bbox as [number, number, number, number];
  const [z, x, y] = tileIdToZxy(id);
  const tiles = 2 ** z;
  const lat = (ty: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / tiles))) * 180) / Math.PI;
  return (
    ((x + 1) / tiles) * 360 - 180 > w && (x / tiles) * 360 - 180 < e && lat(y) > s && lat(y + 1) < n
  );
}

// A sample of N tiles must not pull in the rest of a long run. A box can also
// intersect just the middle of a run. Walk individual addresses only for those
// two diagnostic modes. A full build reads the shared bytes once per batch.
function* addresses(entries: Entry[], bbox: number[] | undefined) {
  for (const e of entries) {
    for (let id = e.tileId; id < e.tileId + e.runLength; id++) {
      if (!bbox || intersects(id, bbox))
        yield e.runLength === 1 ? e : { ...e, tileId: id, runLength: 1 };
    }
  }
}

async function* select(
  file: FileHandle,
  header: Header,
  perZoom: Map<number, number>,
  bbox: number[] | undefined,
  sample: number,
) {
  const samples = new Map<number, Entry[]>();
  for await (const entries of directories(file, header)) {
    if (!sample) yield bbox ? addresses(entries, bbox) : entries;
    else {
      // Reservoir sampling gives every tile the same chance without storing the population.
      for (const entry of addresses(entries, bbox)) {
        const z = tileIdToZxy(entry.tileId)[0];
        const count = (perZoom.get(z) ?? 0) + 1;
        perZoom.set(z, count);
        const at = samples.get(z) ?? [];
        if (count <= sample) at.push(entry);
        else {
          const i = Math.floor(Math.random() * count);
          if (i < sample) at[i] = entry;
        }
        samples.set(z, at);
      }
    }
  }
  yield* samples.values();
}

/** A run represents many tiles sharing the same bytes. Bound the number of results too. */
const BATCH = 128;
async function* batches(input: AsyncIterable<Iterable<Entry>>) {
  let batch: Entry[] = [];
  let size = 0;
  for await (const group of input) {
    for (const entry of group) {
      for (let i = 0; i < entry.runLength; ) {
        const length = Math.min(BATCH - size, entry.runLength - i);
        batch.push(
          length === entry.runLength
            ? entry
            : { ...entry, tileId: entry.tileId + i, runLength: length },
        );
        size += length;
        i += length;
        if (size === BATCH) {
          yield batch;
          batch = [];
          size = 0;
        }
      }
    }
  }
  if (size) yield batch;
}

export interface TileOut {
  z: number;
  x: number;
  y: number;
  data: Uint8Array;
  features: number;
}

/** The shield tile for one basemap tile, or nothing if no road in it shows a shield. */
export function shieldTile(
  bytes: Uint8Array,
  z: number,
  x: number,
  y: number,
  evaluate: ReturnType<typeof shieldEvaluator>,
): TileOut | undefined {
  if (isCoarserTile(bytes)) return;
  const tile = new VectorTile(new Pbf(bytes));
  const roads = tile.layers.roads;
  if (!roads) return;
  const features: VectorTileFeatureLike[] = [];
  for (let i = 0; i < roads.length; i++) {
    const f = roads.feature(i);
    const props = f.properties as Record<string, string | number | boolean>;
    if (props.ref === undefined && props.shield_text === undefined) continue;
    const geometry = f.loadGeometry();
    const shield: ShieldTileProps | undefined = evaluate(props, geometry, roads.extent, {
      z,
      x,
      y,
    });
    if (!shield) continue;
    features.push({
      type: f.type,
      id: undefined,
      extent: roads.extent,
      properties: shield,
      loadGeometry: () => geometry,
    });
  }
  if (features.length === 0) return;
  const layer = {
    version: 2,
    name: SHIELD_TILE_LAYER,
    extent: roads.extent,
    length: features.length,
    feature: (i: number) => features[i] as VectorTileFeatureLike,
  };
  return {
    z,
    x,
    y,
    data: fromVectorTileJs({ layers: { [SHIELD_TILE_LAYER]: layer } }),
    features: features.length,
  };
}

interface Job {
  path: string;
  tileDataOffset: number;
}

type Compressed = TileOut & { rawBytes: number; data: Uint8Array<ArrayBuffer> };
type Stats = ReturnType<typeof shieldEvaluator>["stats"];
type Reply = { tiles: Compressed[]; read: number } | { done: Stats };

/** A worker asks for more only once its previous results have been written. */
async function work({ path, tileDataOffset }: Job) {
  const port = parentPort;
  if (!port) throw new Error("no parent port");
  const evaluate = shieldEvaluator();
  const file = await open(path);
  try {
    port.postMessage({ tiles: [], read: 0 } satisfies Reply);
    for (;;) {
      const [batch] = (await once(port, "message")) as [Entry[] | null];
      if (!batch) break;
      const tiles: Compressed[] = [];
      for (const e of batch) {
        const bytes = gunzipSync(await readAt(file, tileDataOffset + e.offset, e.length));
        for (let id = e.tileId; id < e.tileId + e.runLength; id++) {
          const [z, x, y] = tileIdToZxy(id);
          const out = shieldTile(bytes, z, x, y, evaluate);
          if (out) {
            // gzipSync normally backs even a 200-byte tile with a 16 KiB slab.
            // Transfer just the result and release it from this worker immediately.
            const data = Uint8Array.from(gzipSync(out.data));
            tiles.push({ ...out, rawBytes: out.data.length, data });
          }
        }
      }
      port.postMessage(
        { tiles, read: batch.reduce((n, e) => n + e.runLength, 0) } satisfies Reply,
        tiles.map((t) => t.data.buffer),
      );
    }
    port.postMessage({ done: evaluate.stats } satisfies Reply);
  } finally {
    await file.close();
    port.close();
  }
}

function writeMetadata(db: DatabaseSync, header: Header, zooms: number[]) {
  // A zoom allowed by the style may contain no shields. PMTiles derives the zoom
  // range from the rows it converts, so its initial view must use a populated zoom.
  // A diagnostic sample with no matches keeps the requested range.
  const minZoom = zooms.length ? Math.min(...zooms) : SHIELD_TILE_MIN_ZOOM;
  const maxZoom = zooms.length ? Math.max(...zooms) : header.maxZoom;
  const meta = db.prepare("INSERT INTO metadata VALUES (?, ?)");
  const bounds = [header.minLon, header.minLat, header.maxLon, header.maxLat] as const;
  for (const [k, v] of Object.entries({
    name: "OpenWebMap road shields",
    format: "pbf",
    type: "overlay",
    minzoom: String(minZoom),
    maxzoom: String(maxZoom),
    bounds: bounds.join(","),
    center: `${(bounds[0] + bounds[2]) / 2},${(bounds[1] + bounds[3]) / 2},${minZoom}`,
    attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>',
    json: JSON.stringify({
      vector_layers: [
        {
          id: SHIELD_TILE_LAYER,
          minzoom: minZoom,
          maxzoom: maxZoom,
          fields: {},
        },
      ],
    }),
  }))
    meta.run(k, v);
}

function writeMbtiles(path: string, header: Header) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
    DROP TABLE IF EXISTS metadata; DROP TABLE IF EXISTS tiles;
    CREATE TABLE metadata (name TEXT, value TEXT);
    CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);
    CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
  `);
  const insert = db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)");
  return {
    add(t: Compressed) {
      insert.run(t.z, t.x, 2 ** t.z - 1 - t.y, t.data);
    },
    begin: () => db.exec("BEGIN"),
    commit(zooms: number[]) {
      writeMetadata(db, header, zooms);
      db.exec("COMMIT");
    },
    close: () => db.close(),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
  const [input, output] = args.filter((a) => !a.startsWith("--"));
  const sample = Number(flag("sample") ?? 0);
  if (!input || (!output && !sample)) {
    console.error(
      "usage: build-shield-tiles.ts <basemap.pmtiles> <out.mbtiles> [--threads=N] | --sample=N",
    );
    process.exit(1);
  }
  const threads = Number(flag("threads") ?? Math.max(1, Math.min(8, availableParallelism() - 2)));
  if (!Number.isSafeInteger(threads) || threads < 1)
    throw new Error("--threads must be a positive integer");
  if (!Number.isSafeInteger(sample) || sample < 0)
    throw new Error("--sample must be a nonnegative integer");
  const started = performance.now();
  const file = await open(input);
  const header = bytesToHeader((await readAt(file, 0, 127)).buffer as ArrayBuffer);
  const bbox = flag("bbox")?.split(",").map(Number);
  const perZoom = new Map<number, number>();
  const jobs = batches(select(file, header, perZoom, bbox, sample));
  const db = output ? writeMbtiles(output, header) : undefined;
  const stats = new Map<number, { tiles: number; bytes: number; gz: number; features: number }>();
  let read = 0;
  const totals = { noCountry: 0, evaluated: 0, memoized: 0 };
  let lastLog = performance.now();
  let firstBatch: number | undefined;
  const workers: Worker[] = [];

  async function runWorker() {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { path: input as string, tileDataOffset: header.tileDataOffset } satisfies Job,
    });
    workers.push(worker);
    for await (const [m] of on(worker, "message", { close: ["exit"] }) as AsyncIterable<[Reply]>) {
      if ("done" in m) {
        for (const k of Object.keys(totals) as (keyof Stats)[]) totals[k] += m.done[k];
        return;
      }
      read += m.read;
      for (const t of m.tiles) {
        const s = stats.get(t.z) ?? { tiles: 0, bytes: 0, gz: 0, features: 0 };
        s.tiles++;
        s.bytes += t.rawBytes;
        s.features += t.features;
        s.gz += t.data.length;
        stats.set(t.z, s);
        db?.add(t);
      }
      if (performance.now() - lastLog > 10_000) {
        lastLog = performance.now();
        console.error(`${read} tiles read (archive: ${header.numAddressedTiles})`);
      }
      // Concurrent next() calls on an async generator are serialised. Each worker
      // has at most one batch, even when SQLite or the filesystem is slow.
      const next = await jobs.next();
      firstBatch ??= performance.now();
      worker.postMessage(next.done ? null : next.value);
    }
    throw new Error("shield worker exited early");
  }

  try {
    db?.begin();
    await Promise.all(Array.from({ length: threads }, runWorker));
    db?.commit([...stats.keys()]);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    await jobs.return();
    db?.close();
    await file.close();
  }
  const totalTiles = [...perZoom.values()].reduce((a, b) => a + b, 0);
  const seconds = (performance.now() - started) / 1000;
  console.error(
    `done in ${seconds.toFixed(1)} s with ${threads} threads, peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB: ${read} tiles read; roads: ${totals.evaluated} evaluated, ${totals.memoized} remembered, ${totals.noCountry} outside the known countries (neutral)`,
  );
  for (const [z, s] of [...stats].sort(([a], [b]) => a - b)) {
    const line = `z${z}: ${s.tiles} tiles, ${s.features} features, ${(s.bytes / 1e6).toFixed(1)} MB`;
    if (!sample) console.error(line);
    else {
      const sampled = Math.min(sample, perZoom.get(z) ?? 0);
      const scale = (perZoom.get(z) ?? 0) / sampled;
      console.error(
        `${line} of ${sampled} sampled; ${bbox ? "selected area" : "whole archive"} ≈ ${Math.round(s.tiles * scale)} tiles, ${((s.gz * scale) / 1e6).toFixed(1)} MB gzipped`,
      );
    }
  }
  if (sample) {
    const gz = [...stats].reduce(
      (sum, [z, s]) => sum + (s.gz * (perZoom.get(z) ?? 0)) / Math.min(sample, perZoom.get(z) ?? 1),
      0,
    );
    // The sample already walked every directory. Count that time just once.
    const setup = ((firstBatch ?? started) - started) / 1000;
    const estimate = setup + ((seconds - setup) / Math.max(read, 1)) * totalTiles;
    console.error(
      `estimate: ${(gz / 1e6).toFixed(0)} MB gzipped; ${(estimate / 60).toFixed(1)} min for ${totalTiles} tiles at ${threads} threads`,
    );
  }
}

if (isMainThread) await main();
else await work(workerData as Job);
