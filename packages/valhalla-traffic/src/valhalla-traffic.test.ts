import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLEAN_MARK,
  congestionFromRatio,
  decodeGraphId,
  decodeTrafficSpeed,
  encodeGraphId,
  encodeTrafficSpeed,
  formatGraphId,
  TrafficArchive,
  tileKeyFromPath,
  tileKeyOf,
} from "./index.ts";
import { buildTar, trafficTile } from "./testing.ts";

describe("GraphId", () => {
  it("round-trips level, tile and id", () => {
    const value = encodeGraphId({ level: 2, tileId: 753001, id: 1234 });
    expect(decodeGraphId(value)).toEqual({ level: 2, tileId: 753001, id: 1234 });
    expect(formatGraphId(value)).toBe("2/753001/1234");
  });

  it("matches Valhalla's bit layout", () => {
    // level 1, tile 47701, id 130 — example from the Valhalla docs ("1/47701/130")
    expect(encodeGraphId({ level: 1, tileId: 47701, id: 130 })).toBe(1 + 47701 * 8 + 130 * 2 ** 25);
  });

  it("derives tile keys from paths and ids", () => {
    const key = tileKeyFromPath("2/000/753/001.gph");
    expect(key).toBe(encodeGraphId({ level: 2, tileId: 753001, id: 0 }));
    expect(tileKeyFromPath("valhalla_tiles/0/003/015.gph")).toBe(
      encodeGraphId({ level: 0, tileId: 3015, id: 0 }),
    );
    expect(tileKeyOf(encodeGraphId({ level: 2, tileId: 753001, id: 99 }))).toBe(key);
    expect(tileKeyFromPath("index.bin")).toBeUndefined();
  });
});

describe("TrafficSpeed", () => {
  it("encodes a uniform speed over the whole edge", () => {
    const decoded = decodeTrafficSpeed(encodeTrafficSpeed({ speedKph: 81, congestion: 20 }));
    expect(decoded.valid).toBe(true);
    expect(decoded.closed).toBe(false);
    expect(decoded.overallSpeedKph).toBe(82); // 2 km/h resolution
    expect(decoded.speedsKph[0]).toBe(82);
    expect(decoded.breakpoints).toEqual([255, 255]);
    expect(decoded.congestion).toEqual([20, 20, 20]);
  });

  it("encodes closures", () => {
    const decoded = decodeTrafficSpeed(encodeTrafficSpeed({ speedKph: 0 }));
    expect(decoded.valid).toBe(true);
    expect(decoded.closed).toBe(true);
  });

  it("treats zero as no data", () => {
    expect(decodeTrafficSpeed(0n).valid).toBe(false);
  });

  it("clamps very high speeds", () => {
    expect(decodeTrafficSpeed(encodeTrafficSpeed({ speedKph: 400 })).overallSpeedKph).toBe(252);
  });

  it("maps speed ratio to congestion", () => {
    expect(congestionFromRatio(1)).toBe(1);
    expect(congestionFromRatio(0)).toBe(63);
    expect(congestionFromRatio(0.5)).toBe(32);
    expect(congestionFromRatio(Number.NaN)).toBe(0);
  });
});

// --- TrafficArchive -----------------------------------------------------------------------

describe("TrafficArchive", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("indexes tiles and writes speeds in place", () => {
    dir = mkdtempSync(join(tmpdir(), "owm-traffic-"));
    const path = join(dir, "traffic.tar");
    const tileA = encodeGraphId({ level: 2, tileId: 753001, id: 0 });
    const tileB = encodeGraphId({ level: 0, tileId: 3015, id: 0 });
    const tar = buildTar([
      ["index.bin", Buffer.alloc(10)],
      ["2/000/753/001.gph", trafficTile(tileA, 100)],
      ["0/003/015.gph", trafficTile(tileB, 5)],
    ]);
    writeFileSync(path, tar);

    const archive = TrafficArchive.open(path);
    expect(archive.tileCount).toBe(2);

    const edge = encodeGraphId({ level: 2, tileId: 753001, id: 42 });
    expect(archive.read(edge)?.valid).toBe(false);
    expect(archive.writeRaw(edge, encodeTrafficSpeed({ speedKph: 30 }))).toBe(true);
    expect(archive.read(edge)?.overallSpeedKph).toBe(30);

    // edges outside the archive or beyond the tile's edge count are rejected
    expect(archive.writeRaw(encodeGraphId({ level: 1, tileId: 1, id: 1 }), 1n)).toBe(false);
    expect(archive.writeRaw(encodeGraphId({ level: 0, tileId: 3015, id: 5 }), 1n)).toBe(false);

    archive.touch([edge], new Date(1_700_000_000_000));
    archive.clear(edge);

    // clearAllTiles resets every slot (e.g. leftovers of a crashed writer)
    const other = encodeGraphId({ level: 0, tileId: 3015, id: 4 });
    archive.writeRaw(other, encodeTrafficSpeed({ speedKph: 0 }));
    expect(archive.read(other)?.closed).toBe(true);
    const cleared = archive.clearAllTiles();
    expect(cleared.slotsScanned).toBe(105); // a fresh archive: every tile is read once
    expect(cleared.slotsCleared).toBe(1);
    expect(cleared.bytesWritten).toBe(5 * 8); // only the one dirty chunk (tile B's slots)
    expect(archive.read(other)?.valid).toBe(false);
    // a clean archive is neither read nor written
    expect(archive.clearAllTiles()).toEqual({
      slotsScanned: 0,
      slotsCleared: 0,
      bytesWritten: 0,
      tilesScanned: 0,
      tilesSkipped: 2,
    });
    archive.touch([edge], new Date(1_700_000_000_000));
    archive.close();

    // file size never changes and the headers on disk survive the reset
    const after = readFileSync(path);
    expect(after.length).toBe(tar.length);
    const reopened = TrafficArchive.open(path, "read");
    expect(reopened.tileCount).toBe(2);
    expect(reopened.tileFor(edge)?.edgeCount).toBe(100);
    expect(reopened.tileFor(other)?.edgeCount).toBe(5);
    expect(reopened.tileFor(edge)?.version).toBe(3);
    expect(reopened.lastUpdate(edge)).toBe(1_700_000_000);
    expect(reopened.read(edge)?.valid).toBe(false);
    reopened.close();
  });

  describe("reset of the tiles that may hold speeds", () => {
    const tileA = encodeGraphId({ level: 2, tileId: 753001, id: 0 });
    const tileB = encodeGraphId({ level: 0, tileId: 3015, id: 0 });
    const inA = encodeGraphId({ level: 2, tileId: 753001, id: 7 });
    const inB = encodeGraphId({ level: 0, tileId: 3015, id: 2 });
    const closed = encodeTrafficSpeed({ speedKph: 0 });
    let path: string;
    /** The header field at `at` of tile A (offset 512: its data follows the tar header). */
    const headerA = (at: number) => readFileSync(path).readUInt32LE(512 + at);

    function fresh(): TrafficArchive {
      dir = mkdtempSync(join(tmpdir(), "owm-traffic-"));
      path = join(dir, "traffic.tar");
      writeFileSync(
        path,
        buildTar([
          ["2/000/753/001.gph", trafficTile(tileA, 100)],
          ["0/003/015.gph", trafficTile(tileB, 5)],
        ]),
      );
      const archive = TrafficArchive.open(path);
      archive.clearAllTiles(); // the first reset reads everything and marks the tiles
      return archive;
    }

    it("marks the tiles clean without touching the version Valhalla checks", () => {
      fresh().close();
      expect(headerA(24)).toBe(CLEAN_MARK);
      expect(headerA(8)).toBe(0); // last_update
      expect(headerA(20)).toBe(3); // traffic_tile_version
      expect(TrafficArchive.open(path).clearAllTiles()).toMatchObject({ tilesSkipped: 2 });
    });

    it("reads only the tiles that got speeds since", () => {
      let archive = fresh();
      expect(archive.markDirty([inA, inA])).toBe(1);
      expect(archive.markDirty([inA])).toBe(0); // already marked: no second sync
      expect(headerA(8)).toBeGreaterThan(0);
      archive.writeRaw(inA, closed);
      archive.close(); // a crash: nothing cleared
      archive = TrafficArchive.open(path);
      expect(archive.clearAllTiles()).toEqual({
        slotsScanned: 100,
        slotsCleared: 1,
        bytesWritten: 800,
        tilesScanned: 1,
        tilesSkipped: 1,
      });
      expect(archive.read(inA)?.valid).toBe(false);
      archive.close();
    });

    it("marks a tile before writing a speed into it, even without markDirty", () => {
      let archive = fresh();
      archive.writeRaw(inB, closed);
      archive.close();
      archive = TrafficArchive.open(path);
      expect(archive.clearAllTiles()).toMatchObject({ tilesScanned: 1, slotsCleared: 1 });
      archive.close();
    });

    it("reads a tile written by a writer that doesn't mark (its last_update is set, or not)", () => {
      const archive = fresh();
      archive.close();
      // an older writer: the speed in, the header as it was (cleared last_update, no mark)
      const bytes = readFileSync(path);
      bytes.writeUInt32LE(0, 512 + 24);
      bytes.writeBigUInt64LE(closed, 512 + 32 + 7 * 8);
      writeFileSync(path, bytes);
      const reopened = TrafficArchive.open(path);
      expect(reopened.clearAllTiles()).toMatchObject({ tilesScanned: 1, slotsCleared: 1 });
      reopened.close();
    });

    it("can be marked clean by the writer that cleared what it wrote", () => {
      let archive = fresh();
      archive.writeRaw(inA, closed);
      archive.touch([inA]);
      archive.clear(inA);
      archive.markAllClean();
      archive.close();
      archive = TrafficArchive.open(path);
      expect(archive.clearAllTiles()).toMatchObject({ tilesScanned: 0, tilesSkipped: 2 });
      archive.close();
    });
  });
});
