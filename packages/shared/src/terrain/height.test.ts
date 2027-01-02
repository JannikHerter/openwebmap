import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { COARSER_TILE } from "../coarser-tile.ts";
import { terrainHeight } from "./height.ts";
import { PmTiles, tileId } from "./pmtiles.ts";

/** 96 × 80 px, Terrarium: height (m) = (2000 + (3x² + 5y² + xy) mod 997) / 4 (webp-lossless.test.ts) */
const tile = readFileSync(join(import.meta.dirname, "fixtures", "webp", "terrain-m4.webp"));
const pixelHeight = (x: number, y: number) => (2000 + ((x * x * 3 + y * y * 5 + x * y) % 997)) / 4;

const varint = (v: number): number[] => {
  const out: number[] = [];
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  return [...out, v];
};

/**
 * A PMTiles v3 archive of the given tiles (each its own entry) with a root directory only,
 * or with `leaf` the entries in one leaf directory. Internal compression gzip or none.
 */
function archive(
  tiles: Array<[z: number, x: number, y: number, Uint8Array]>,
  gzip = true,
  leaf = false,
): Buffer {
  const sorted = tiles
    .map(([z, x, y, b]) => ({ id: tileId(z, x, y), b }))
    .sort((a, b) => a.id - b.id);
  const dir = (entries: Array<{ id: number; run: number; len: number; off: number }>) => {
    const out: number[] = [...varint(entries.length)];
    let last = 0;
    for (const e of entries) {
      out.push(...varint(e.id - last));
      last = e.id;
    }
    for (const e of entries) out.push(...varint(e.run));
    for (const e of entries) out.push(...varint(e.len));
    for (const e of entries) out.push(...varint(e.off + 1));
    const raw = Buffer.from(out);
    return gzip ? gzipSync(raw) : raw;
  };
  let off = 0;
  const entries = sorted.map((t) => {
    const e = { id: t.id, run: 1, len: t.b.length, off };
    off += t.b.length;
    return e;
  });
  const leafDir = leaf ? dir(entries) : Buffer.alloc(0);
  const root = leaf
    ? dir([{ id: entries[0]?.id ?? 0, run: 0, len: leafDir.length, off: 0 }])
    : dir(entries);
  const data = Buffer.concat(sorted.map((t) => t.b));
  const h = Buffer.alloc(127);
  h.write("PMTiles", 0, "latin1");
  h[7] = 3;
  const u64 = (at: number, v: number) => h.writeBigUInt64LE(BigInt(v), at);
  u64(8, 127); // root
  u64(16, root.length);
  u64(24, 127 + root.length); // metadata (none)
  u64(32, 0);
  u64(40, 127 + root.length); // leaves
  u64(48, leafDir.length);
  u64(56, 127 + root.length + leafDir.length); // tile data
  u64(64, data.length);
  h[97] = gzip ? 2 : 1;
  h[98] = 1;
  h[99] = 4; // webp
  h[100] = 0;
  h[101] = 12;
  return Buffer.concat([h, root, leafDir, data]);
}

const dir = mkdtempSync(join(tmpdir(), "owm-terrain-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** lon/lat of a pixel's centre in tile z/x/y of the given size */
function lonLat(
  z: number,
  x: number,
  y: number,
  px: number,
  py: number,
  w = 96,
  h = 80,
): [number, number] {
  const n = 2 ** z;
  const lon = ((x + (px + 0.5) / w) / n) * 360 - 180;
  const my = Math.PI * (1 - (2 * (y + (py + 0.5) / h)) / n);
  return [lon, (Math.atan(Math.sinh(my)) * 180) / Math.PI];
}

describe("PmTiles", () => {
  it("numbers tiles along the Hilbert curve, lower zooms first", () => {
    expect([
      tileId(0, 0, 0),
      tileId(1, 0, 0),
      tileId(1, 0, 1),
      tileId(1, 1, 1),
      tileId(1, 1, 0),
    ]).toEqual([0, 1, 2, 3, 4]);
    expect(tileId(2, 0, 0)).toBe(5);
    // the terrain archive's tiles around Garmisch-Partenkirchen
    expect(tileId(12, 2173, 1438)).toBe(19845474);
    expect(tileId(14, 8692, 5753)).toBe(317527590);
  });

  for (const [name, gzip, leaf] of [
    ["gzip root directory", true, false],
    ["uncompressed directories", false, false],
    ["leaf directory", true, true],
  ] as const) {
    it(`reads tiles through a ${name}`, async () => {
      const other = new Uint8Array([1, 2, 3]);
      const file = join(dir, `t-${gzip}-${leaf}.pmtiles`);
      writeFileSync(
        file,
        archive(
          [
            [12, 2173, 1438, tile],
            [12, 2174, 1438, other],
          ],
          gzip,
          leaf,
        ),
      );
      const pm = await PmTiles.open(file);
      expect(await pm.tile(12, 2173, 1438)).toEqual(new Uint8Array(tile));
      expect(await pm.tile(12, 2174, 1438)).toEqual(other);
      expect(await pm.tile(12, 2175, 1438)).toBeUndefined();
      expect(await pm.tile(3, 1, 1)).toBeUndefined();
      await pm.close();
    });
  }

  it("has none where one was left out on purpose", async () => {
    const file = join(dir, "coarser.pmtiles");
    writeFileSync(file, archive([[12, 2173, 1438, Buffer.from(COARSER_TILE)]]));
    const pm = await PmTiles.open(file);
    expect(await pm.tile(12, 2173, 1438)).toBeUndefined();
    await pm.close();
  });

  it("refuses other files", async () => {
    const file = join(dir, "not.pmtiles");
    writeFileSync(file, Buffer.alloc(200));
    await expect(PmTiles.open(file)).rejects.toThrow(/PMTiles/);
  });
});

describe("terrainHeight", () => {
  it("reads Terrarium heights, bilinear between pixel centres", async () => {
    const file = join(dir, "terrain.pmtiles");
    writeFileSync(file, archive([[12, 2173, 1438, tile]]));
    const terrain = terrainHeight(file);
    for (const [px, py] of [
      [0, 0],
      [10, 20],
      [95, 79],
      [47, 33],
    ] as const) {
      const [lon, lat] = lonLat(12, 2173, 1438, px, py);
      expect(await terrain.at(lon, lat)).toBeCloseTo(pixelHeight(px, py), 3);
    }
    // halfway between two pixel centres: their mean
    const [a] = lonLat(12, 2173, 1438, 10, 20);
    const [b, lat] = lonLat(12, 2173, 1438, 11, 20);
    expect(await terrain.at((a + b) / 2, lat)).toBeCloseTo(
      (pixelHeight(10, 20) + pixelHeight(11, 20)) / 2,
      2,
    );
    // outside the archive
    expect(await terrain.at(6.95, 50.94)).toBeUndefined();
    await terrain.close();
  });

  it("answers undefined without an archive, and picks up one that appears or is replaced", async () => {
    const file = join(dir, "later.pmtiles");
    const terrain = terrainHeight(file, { recheckMs: 0 });
    const [lon, lat] = lonLat(12, 2173, 1438, 10, 20);
    expect(await terrain.at(lon, lat)).toBeUndefined();
    writeFileSync(file, archive([[12, 2173, 1438, tile]]));
    expect(await terrain.at(lon, lat)).toBeCloseTo(pixelHeight(10, 20), 3);
    // an update renames a new archive into place: here one without this tile
    const next = join(dir, "later.next");
    writeFileSync(next, archive([[12, 2174, 1438, tile]]));
    renameSync(next, file);
    expect(await terrain.at(lon, lat)).toBeUndefined();
    await terrain.close();
  });
});
