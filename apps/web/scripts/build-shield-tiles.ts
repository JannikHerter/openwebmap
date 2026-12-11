/**
 * Builds the road number shields' own tiles (data/tiles/shields.pmtiles) from the basemap
 * archive: per tile, the basemap's road pieces that show a shield at that zoom, with the same
 * geometry, and for each shield slot its text, colour and offset, worked out here by
 * evaluating the shield layers' expressions (src/map/basemap/shields.ts) with MapLibre's own
 * evaluator, `within` included. The web map's shield layers then only read these properties
 * (`shieldTileLayers`): the expressions (~525 kB of the style) are parsed once, here, not by
 * every MapLibre worker before it lays out the first tile, and not evaluated per road and tile
 * while the map loads (docs/map-style.md#road-shields).
 *
 *   node scripts/build-shield-tiles.ts <basemap.pmtiles> <out.mbtiles> [--threads=N]
 *   node scripts/build-shield-tiles.ts <basemap.pmtiles> --sample=200   # estimate size + time
 *
 * Run by scripts/data/build-shields.sh, which converts the MBTiles into PMTiles.
 */
import { open } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike } from "@maplibre/vt-pbf";
import { PbfReader as Pbf } from "pbf";
import { bytesToHeader, type Header, tileIdToZxy } from "pmtiles";
import { type ShieldTileProps, shieldEvaluator } from "../src/map/basemap/shield-values.ts";
import { SHIELD_TILE_LAYER, SHIELD_TILE_MIN_ZOOM } from "../src/map/basemap/shields.ts";

interface Entry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

/** A PMTiles directory (spec v3: varint columns). */
function readDirectory(bytes: Uint8Array): Entry[] {
  let pos = 0;
  const varint = () => {
    let value = 0;
    let shift = 1;
    for (;;) {
      const b = bytes[pos++] as number;
      value += (b & 0x7f) * shift;
      if (b < 0x80) return value;
      shift *= 128;
    }
  };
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

async function readAt(file: Awaited<ReturnType<typeof open>>, offset: number, length: number) {
  const buf = Buffer.alloc(length);
  await file.read(buf, 0, length, offset);
  return buf;
}

/** All tile entries of the archive at `minZoom` and deeper, leaf directories resolved. */
async function tileEntries(
  path: string,
  minZoom: number,
): Promise<{ header: Header; entries: Entry[] }> {
  const file = await open(path);
  try {
    const header = bytesToHeader((await readAt(file, 0, 127)).buffer as ArrayBuffer);
    const dir = async (offset: number, length: number) =>
      readDirectory(gunzipSync(await readAt(file, offset, length)));
    const out: Entry[] = [];
    const walk = async (entries: Entry[]) => {
      for (const e of entries) {
        if (e.runLength === 0)
          await walk(await dir(header.leafDirectoryOffset + e.offset, e.length));
        else if (tileIdToZxy(e.tileId + e.runLength - 1)[0] >= minZoom) out.push(e);
      }
    };
    await walk(await dir(header.rootDirectoryOffset, header.rootDirectoryLength));
    return { header, entries: out };
  } finally {
    await file.close();
  }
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
  const tile = new VectorTile(new Pbf(bytes));
  const roads = tile.layers.roads;
  if (!roads) return;
  const features: VectorTileFeatureLike[] = [];
  for (let i = 0; i < roads.length; i++) {
    const f = roads.feature(i);
    const props = f.properties as Record<string, string | number | boolean>;
    if (props.ref === undefined && props.shield_text === undefined) continue;
    const geometry = f.loadGeometry();
    const shield: ShieldTileProps | undefined = evaluate(props, f.type, geometry, roads.extent, {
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
  entries: Entry[];
}

/** Worker: the tiles of `entries`, posted back in batches. */
async function work({ path, tileDataOffset, entries }: Job) {
  const evaluate = shieldEvaluator();
  const file = await open(path);
  let batch: TileOut[] = [];
  let read = 0;
  for (const e of entries) {
    const bytes = gunzipSync(await readAt(file, tileDataOffset + e.offset, e.length));
    read++;
    for (let id = e.tileId; id < e.tileId + e.runLength; id++) {
      const [z, x, y] = tileIdToZxy(id);
      const out = shieldTile(bytes, z, x, y, evaluate);
      if (out) batch.push(out);
    }
    if (batch.length >= 200) {
      parentPort?.postMessage({ tiles: batch, read });
      batch = [];
      read = 0;
    }
  }
  parentPort?.postMessage({ tiles: batch, read, done: evaluate.stats });
  await file.close();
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
  const meta = db.prepare("INSERT INTO metadata VALUES (?, ?)");
  const bounds = [header.minLon, header.minLat, header.maxLon, header.maxLat] as const;
  for (const [k, v] of Object.entries({
    name: "OpenWebMap road shields",
    format: "pbf",
    type: "overlay",
    minzoom: String(SHIELD_TILE_MIN_ZOOM),
    maxzoom: String(header.maxZoom),
    bounds: bounds.join(","),
    center: `${(bounds[0] + bounds[2]) / 2},${(bounds[1] + bounds[3]) / 2},${SHIELD_TILE_MIN_ZOOM}`,
    attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>',
    json: JSON.stringify({
      vector_layers: [
        {
          id: SHIELD_TILE_LAYER,
          minzoom: SHIELD_TILE_MIN_ZOOM,
          maxzoom: header.maxZoom,
          fields: {},
        },
      ],
    }),
  }))
    meta.run(k, v);
  const insert = db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)");
  return {
    add(t: TileOut) {
      insert.run(t.z, t.x, 2 ** t.z - 1 - t.y, gzipSync(t.data));
    },
    begin: () => db.exec("BEGIN"),
    commit: () => db.exec("COMMIT"),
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
  const started = performance.now();
  const { header, entries } = await tileEntries(input, SHIELD_TILE_MIN_ZOOM);
  console.error(
    `${entries.length} tile entries from zoom ${SHIELD_TILE_MIN_ZOOM} (${Math.round(performance.now() - started)} ms)`,
  );

  let jobs = entries;
  // only the tiles over an area (for trying it out): --bbox=west,south,east,north
  const bbox = flag("bbox")?.split(",").map(Number);
  if (bbox) {
    const [w, s, e, n] = bbox as [number, number, number, number];
    jobs = entries.filter((entry) => {
      const [z, x, y] = tileIdToZxy(entry.tileId);
      const tiles = 2 ** z;
      const lat = (ty: number) =>
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / tiles))) * 180) / Math.PI;
      return (
        ((x + 1) / tiles) * 360 - 180 > w &&
        (x / tiles) * 360 - 180 < e &&
        lat(y) > s &&
        lat(y + 1) < n
      );
    });
  }
  const perZoom = new Map<number, number>();
  for (const e of entries) {
    const z = tileIdToZxy(e.tileId)[0];
    perZoom.set(z, (perZoom.get(z) ?? 0) + 1);
  }
  if (sample && !bbox) {
    // a random sample per zoom, for an estimate
    jobs = [];
    for (const z of perZoom.keys()) {
      const at = entries.filter((e) => tileIdToZxy(e.tileId)[0] === z);
      for (let i = 0; i < Math.min(sample, at.length); i++)
        jobs.push(at[Math.floor(Math.random() * at.length)] as Entry);
    }
  }
  // spread over the workers in interleaved chunks: dense areas aren't all in one chunk
  const chunks: Entry[][] = Array.from({ length: threads }, () => []);
  for (const [i, e] of jobs.entries()) chunks[Math.floor(i / 64) % threads]?.push(e);

  const db = output ? writeMbtiles(output, header) : undefined;
  db?.begin();
  const stats = new Map<number, { tiles: number; bytes: number; gz: number; features: number }>();
  let read = 0;
  const totals = { noCountry: 0, evaluated: 0, memoized: 0 };
  let lastLog = performance.now();
  await Promise.all(
    chunks.map(
      (chunk) =>
        new Promise<void>((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: {
              path: input,
              tileDataOffset: header.tileDataOffset,
              entries: chunk,
            } satisfies Job,
          });
          worker.on("message", (m: { tiles: TileOut[]; read: number; done?: typeof totals }) => {
            read += m.read;
            for (const t of m.tiles) {
              const s = stats.get(t.z) ?? { tiles: 0, bytes: 0, gz: 0, features: 0 };
              s.tiles++;
              s.bytes += t.data.length;
              s.features += t.features;
              if (sample) s.gz += gzipSync(t.data).length;
              stats.set(t.z, s);
              db?.add(t);
            }
            if (performance.now() - lastLog > 10_000) {
              lastLog = performance.now();
              console.error(`${read} / ${jobs.length} tiles read`);
            }
            if (m.done) {
              for (const k of Object.keys(totals) as (keyof typeof totals)[])
                totals[k] += m.done[k];
              resolve();
            }
          });
          worker.on("error", reject);
        }),
    ),
  );
  db?.commit();
  db?.close();
  const seconds = (performance.now() - started) / 1000;
  console.error(
    `done in ${seconds.toFixed(1)} s with ${threads} threads, peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB: ${read} tiles read; roads: ${totals.evaluated} evaluated, ${totals.memoized} remembered, ${totals.noCountry} in no country's layers (no shield, as in the style)`,
  );
  for (const [z, s] of [...stats].sort(([a], [b]) => a - b)) {
    const line = `z${z}: ${s.tiles} tiles, ${s.features} features, ${(s.bytes / 1e6).toFixed(1)} MB`;
    if (!sample) console.error(line);
    else {
      const sampled = Math.min(sample, perZoom.get(z) ?? 0);
      const scale = (perZoom.get(z) ?? 0) / sampled;
      console.error(
        `${line} of ${sampled} sampled; whole archive ≈ ${Math.round(s.tiles * scale)} tiles, ${((s.gz * scale) / 1e6).toFixed(1)} MB gzipped`,
      );
    }
  }
  if (sample) {
    const gz = [...stats].reduce(
      (sum, [z, s]) => sum + (s.gz * (perZoom.get(z) ?? 0)) / Math.min(sample, perZoom.get(z) ?? 1),
      0,
    );
    console.error(
      `estimate: ${(gz / 1e6).toFixed(0)} MB gzipped; ${(((seconds / jobs.length) * entries.length) / 60).toFixed(1)} min for ${entries.length} entries at ${threads} threads`,
    );
  }
}

if (isMainThread) await main();
else await work(workerData as Job);
