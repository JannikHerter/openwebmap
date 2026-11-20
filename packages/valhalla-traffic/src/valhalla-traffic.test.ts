import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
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
    expect(cleared.slotsScanned).toBe(105);
    expect(cleared.slotsCleared).toBe(1);
    expect(cleared.bytesWritten).toBe(5 * 8); // only the one dirty chunk (tile B's slots)
    expect(archive.read(other)?.valid).toBe(false);
    // a clean archive is scanned but not written
    expect(archive.clearAllTiles()).toEqual({
      slotsScanned: 105,
      slotsCleared: 0,
      bytesWritten: 0,
    });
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
});
