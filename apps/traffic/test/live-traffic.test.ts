import { mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { encodeGraphId, encodeTrafficSpeed, TrafficArchive } from "@openwebmap/valhalla-traffic";
import { buildTar, graphTile, trafficTile } from "@openwebmap/valhalla-traffic/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EdgeValues, LiveTrafficWriter } from "../src/live-traffic.ts";
import { emptySnapshot, type TrafficSource } from "../src/sources/types.ts";
import { TrafficState } from "../src/state.ts";
import { LockHeldError, WriterLock } from "../src/writer-lock.ts";

const TILE = encodeGraphId({ level: 2, tileId: 753001, id: 0 });
const EDGE = encodeGraphId({ level: 2, tileId: 753001, id: 7 });

let dir: string;
let tarPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-live-"));
  tarPath = join(dir, "traffic.tar");
  writeFileSync(tarPath, buildTar([["2/000/753/001.gph", trafficTile(TILE, 16)]]));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function readEdge() {
  const a = TrafficArchive.open(tarPath, "read");
  const v = a.read(EDGE);
  a.close();
  return v;
}

describe("LiveTrafficWriter", () => {
  it("resets leftovers of a crashed writer at init, before any poll succeeds", () => {
    // a previous process wrote a closure and died without cleaning up
    const crashed = TrafficArchive.open(tarPath);
    crashed.writeRaw(EDGE, encodeTrafficSpeed({ speedKph: 0 }));
    crashed.close();
    expect(readEdge()?.closed).toBe(true);

    const writer = new LiveTrafficWriter(tarPath);
    writer.init(); // no apply() — e.g. no network after a reboot
    expect(readEdge()?.valid).toBe(false);
    expect(writer.status.lastReset?.slotsCleared).toBe(1);
    writer.close();
  });

  it("reads only the tiles that may hold speeds when it starts again", () => {
    const writer = new LiveTrafficWriter(tarPath);
    writer.init();
    expect(writer.status.lastReset).toMatchObject({ tilesScanned: 1 }); // a fresh archive
    writer.apply(new Map([[EDGE, { speedKph: 0, closed: true, origin: "x" }]]));
    writer.close(); // a crash: what it wrote stays

    const next = new LiveTrafficWriter(tarPath);
    next.init();
    expect(next.status.lastReset).toMatchObject({ tilesScanned: 1, slotsCleared: 1 });
    expect(readEdge()?.valid).toBe(false);
    next.apply(new Map([[EDGE, { speedKph: 0, closed: true, origin: "x" }]]));
    next.clearAll(); // a clean shutdown marks the archive clean
    next.close();

    const third = new LiveTrafficWriter(tarPath);
    third.init();
    expect(third.status.lastReset).toMatchObject({ tilesScanned: 0, tilesSkipped: 1 });
    third.close();
  });

  it("removes closures of expired sources from the router (outage: every poll fails)", () => {
    const source: TrafficSource = {
      info: {
        id: "autobahn",
        name: "test",
        country: "DE",
        publisher: "test",
        license: "test",
        attribution: "test",
        homepage: "https://example.org",
        provides: ["closures"],
        pollIntervalS: 60,
      },
      poll: async () => emptySnapshot(),
    };
    const state = new TrafficState();
    state.register(source);
    const snapshot = emptySnapshot();
    snapshot.edgeSpeeds.set(EDGE, { speedKph: 0, closed: true, origin: "x" });
    const t0 = Date.parse("2026-11-20T08:00:00Z");
    state.update("autobahn", snapshot, t0);

    const writer = new LiveTrafficWriter(tarPath);
    writer.init();
    writer.apply(state.edgeSpeeds());
    expect(readEdge()?.closed).toBe(true);

    // 10 minutes later, no successful poll since: what the periodic sync does
    state.expire(t0 + 10 * 60_000);
    writer.apply(state.edgeSpeeds());
    expect(readEdge()?.valid).toBe(false);
    writer.close();
  });
});

describe("LiveTrafficWriter.apply", () => {
  const edge = (id: number) => encodeGraphId({ level: 2, tileId: 753001, id });
  const read = (id: number) => {
    const a = TrafficArchive.open(tarPath, "read");
    const v = a.read(edge(id));
    a.close();
    return v;
  };

  it("writes only what changed, clears what's gone, skips edges the archive lacks", () => {
    const writer = new LiveTrafficWriter(tarPath);
    writer.init();
    const speeds = (entries: Array<[number, number, boolean?]>) =>
      new Map(
        entries.map(([id, kph, closed]) => [
          id < 100 ? edge(id) : encodeGraphId({ level: 2, tileId: 753002, id: 1 }),
          closed
            ? { speedKph: 0, closed, origin: "t" }
            : { speedKph: kph, freeFlowKph: 100, origin: "t" },
        ]),
      );
    // tile 753002 isn't in the archive: not counted, not kept
    expect(
      writer.apply(
        speeds([
          [3, 40],
          [9, 0, true],
          [1, 80],
          [100, 10],
        ]),
      ),
    ).toBe(3);
    expect(writer.status).toMatchObject({ edgesWithTraffic: 3, closedEdges: 1 });
    expect(read(3)?.overallSpeedKph).toBe(40);
    expect(read(9)?.closed).toBe(true);
    // unchanged: nothing written; one changed, one gone, one new
    expect(
      writer.apply(
        speeds([
          [3, 40],
          [9, 0, true],
          [1, 80],
        ]),
      ),
    ).toBe(0);
    expect(
      writer.apply(
        speeds([
          [3, 20],
          [9, 0, true],
          [5, 60],
        ]),
      ),
    ).toBe(3);
    expect(read(3)?.overallSpeedKph).toBe(20);
    expect(read(1)?.valid).toBe(false);
    expect(read(5)?.overallSpeedKph).toBe(60);
    writer.clearAll();
    for (const id of [3, 5, 9]) expect(read(id)?.valid).toBe(false);
    writer.close();
  });
});

describe("EdgeValues", () => {
  it("walks both lists of edge ids in order with independent cursors", () => {
    const ids = Float64Array.of(0, 2, 5, 21501814268896, 9007199254740991);
    const values = new EdgeValues(ids, BigUint64Array.from(ids, BigInt));
    const find = values.ascendingLookup();
    expect(find(-1)).toBeUndefined();
    expect(find(0)).toBe(0n);
    expect(find(1)).toBeUndefined();
    expect(find(5)).toBe(5n);
    expect(find(5)).toBe(5n);
    expect(find(21501814268895)).toBeUndefined();
    expect(find(21501814268896)).toBe(21501814268896n);
    expect(find(Number.MAX_SAFE_INTEGER)).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    expect(find(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(values.ascendingLookup()(2)).toBe(2n);
    expect(values.size).toBe(5);
    expect(EdgeValues.empty.ascendingLookup()(0)).toBeUndefined();
  });
});

describe("WriterLock", () => {
  it("refuses a second writer on the same archive", () => {
    const first = new LiveTrafficWriter(tarPath);
    first.init();
    // a different live process on this host owns it (simulated with our parent process)
    writeFileSync(
      `${tarPath}.lock`,
      JSON.stringify({ pid: process.ppid, host: hostname(), startedAt: "x" }),
    );
    const second = new LiveTrafficWriter(tarPath);
    expect(() => second.init()).toThrow(LockHeldError);
    first.close();
  });

  it("takes over stale locks", () => {
    const lockPath = `${tarPath}.lock`;
    // heartbeat too old (e.g. crashed container on another host)
    writeFileSync(lockPath, JSON.stringify({ pid: 1, host: "other-host", startedAt: "x" }));
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lockPath, old, old);
    const lock = new WriterLock(lockPath);
    expect(() => lock.acquire()).not.toThrow();
    expect(lock.owner()?.pid).toBe(process.pid);
    lock.release();

    // fresh heartbeat but the process is gone on this host
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 2 ** 22 + 12345, host: hostname(), startedAt: "x" }),
    );
    expect(() => new WriterLock(lockPath).acquire()).not.toThrow();
  });

  it("respects a fresh lock from another host (container vs. host PID namespaces)", () => {
    const lockPath = `${tarPath}.lock`;
    writeFileSync(lockPath, JSON.stringify({ pid: 1, host: "some-container", startedAt: "x" }));
    expect(() => new WriterLock(lockPath).acquire()).toThrow(LockHeldError);
  });
});

describe("LiveTrafficWriter without data", () => {
  it("does not crash when the archive (and its directory) don't exist yet", () => {
    const missing = join(dir, "not-built-yet", "traffic.tar");
    const writer = new LiveTrafficWriter(missing);
    expect(() => writer.init()).not.toThrow();
    expect(writer.status.error).toMatch(/not found/);
    expect(writer.apply(new Map())).toBe(0);
    writer.close();
  });

  it("takes the lock once the archive appears", () => {
    const later = join(dir, "later.tar");
    const writer = new LiveTrafficWriter(later);
    writer.init();
    writeFileSync(later, buildTar([["2/000/753/001.gph", trafficTile(TILE, 16)]]));
    writer.apply(new Map([[EDGE, { speedKph: 0, closed: true, origin: "x" }]]));
    expect(writer.status.error).toBeUndefined();
    expect(new WriterLock(`${later}.lock`).owner()?.pid).toBe(process.pid);
    writer.close();
  });
});

describe("Matcher cache and graph builds", () => {
  it("clears cached matches when the routing graph build changes", async () => {
    const { Matcher } = await import("../src/matcher.ts");
    const { ValhallaClient } = await import("../src/valhalla.ts");
    const fake = new ValhallaClient("http://unused");
    fake.match = async () => ({ edges: [], shape: [], lengthM: 0 });
    const matcher = new Matcher(fake, join(dir, "cache.sqlite"));
    expect(matcher.setGraphVersion("1000")).toBe(false); // first run: nothing to clear
    const req = {
      coords: [
        [5, 52],
        [5, 52.0001],
      ] as [number, number][],
    };
    await matcher.match(req);
    expect(matcher.cached(req)).not.toBeNull();
    expect(matcher.setGraphVersion("1000")).toBe(false); // same build: keep
    expect(matcher.cached(req)).not.toBeNull();
    expect(matcher.setGraphVersion("2000")).toBe(true); // rebuilt: cleared
    expect(matcher.cached(req)).toBeNull();
    matcher.close();
  });
});

describe("LiveTrafficWriter and shortcuts", () => {
  // a motorway A(0) → B(1) → C(2) with a shortcut A⇒C (edge 1); edges per node:
  //   A: 0 A→B, 1 A⇒C   B: 2 B→A, 3 B→C   C: 4 C→B, 5 C⇒A (shortcut back)
  const L0 = encodeGraphId({ level: 0, tileId: 3106, id: 0 });
  const id = (n: number) => encodeGraphId({ level: 0, tileId: 3106, id: n });
  const tile = graphTile(L0, [
    [
      { endNode: id(1), oppIndex: 0, length: 1000, speed: 100, superseded: 1 },
      { endNode: id(2), oppIndex: 1, length: 2000, isShortcut: true, shortcut: 1 },
    ],
    [
      { endNode: id(0), oppIndex: 0, length: 1000, speed: 100 },
      { endNode: id(2), oppIndex: 0, length: 1000, speed: 100 },
    ],
    [
      { endNode: id(1), oppIndex: 1, length: 1000, speed: 100, superseded: 1 },
      { endNode: id(0), oppIndex: 1, length: 2000, isShortcut: true, shortcut: 1 },
    ],
  ]);
  let tilesPath: string;
  let l0TarPath: string;

  beforeEach(() => {
    tilesPath = join(dir, "valhalla_tiles.tar");
    l0TarPath = join(dir, "traffic-l0.tar");
    writeFileSync(tilesPath, buildTar([["0/003/106.gph", tile]]));
    writeFileSync(l0TarPath, buildTar([["0/003/106.gph", trafficTile(L0, 6)]]));
  });

  function read(edgeId: number) {
    const a = TrafficArchive.open(l0TarPath, "read");
    const v = a.read(edgeId);
    a.close();
    return v;
  }

  it("closes the shortcut over a closed edge and opens it again with the edge", () => {
    const writer = new LiveTrafficWriter(l0TarPath, tilesPath);
    writer.init();
    expect(writer.status.shortcutIndex).toMatchObject({ tiles: 1, shortcuts: 0 });

    writer.apply(new Map([[id(3), { speedKph: 0, closed: true, origin: "x" }]]));
    expect(read(id(1))?.closed).toBe(true); // A⇒C over the closed B→C
    expect(read(id(5))?.valid).toBe(false); // the other direction is open
    expect(writer.status).toMatchObject({
      edgesWithTraffic: 1,
      closedEdges: 1,
      shortcutsWithTraffic: 1,
      closedShortcuts: 1,
    });
    // looked up for the edge with live data only
    expect(writer.status.shortcutIndex).toMatchObject({ edgesLookedUp: 1, shortcuts: 1 });

    writer.apply(new Map());
    expect(read(id(1))?.valid).toBe(false);
    expect(writer.status.shortcutsWithTraffic).toBe(0);
    writer.close();
  });

  it("slows the shortcut to keep the travel time of its edges", () => {
    const writer = new LiveTrafficWriter(l0TarPath, tilesPath);
    writer.init();
    // 1 km at 100 + 1 km at 20 km/h: 2 km in 0.06 h = 33 km/h (stored in 2 km/h steps)
    writer.apply(new Map([[id(3), { speedKph: 20, origin: "x" }]]));
    expect(read(id(1))?.overallSpeedKph).toBe(34);
    writer.close();
  });

  it("counts an explicitly supplied shortcut id once and leaves the input map alone", () => {
    const writer = new LiveTrafficWriter(l0TarPath, tilesPath);
    writer.init();
    const speeds = new Map([
      [id(3), { speedKph: 0, closed: true, origin: "east" }],
      [id(1), { speedKph: 60, freeFlowKph: 100, origin: "direct" }],
      [id(4), { speedKph: 0, closed: true, origin: "west" }],
    ]);
    expect(writer.apply(speeds)).toBe(4);
    expect(writer.apply(speeds)).toBe(0);
    expect([...speeds.keys()]).toEqual([id(3), id(1), id(4)]);
    expect(read(id(1))?.overallSpeedKph).toBe(60);
    expect(read(id(5))?.closed).toBe(true);
    expect(writer.status).toMatchObject({
      edgesWithTraffic: 3,
      closedEdges: 2,
      shortcutsWithTraffic: 1,
      closedShortcuts: 1,
    });
    speeds.delete(id(1));
    expect(writer.apply(speeds)).toBe(1);
    expect(read(id(1))?.closed).toBe(true);
    expect(writer.status).toMatchObject({ shortcutsWithTraffic: 2, closedShortcuts: 2 });
    writer.close();
  });

  it("indexes the shortcuts once the extract appears, keeping what it wrote", () => {
    const later = join(dir, "later.tar");
    const writer = new LiveTrafficWriter(l0TarPath, later);
    writer.init();
    expect(writer.status.shortcutIndexError).toMatch(/not found/);
    const closure = new Map([[id(3), { speedKph: 0, closed: true, origin: "x" }]]);
    writer.apply(closure);
    expect(read(id(1))?.valid).toBe(false);
    writeFileSync(later, buildTar([["0/003/106.gph", tile]]));
    writer.apply(closure);
    expect(writer.status.shortcutIndex).toMatchObject({ tiles: 1, shortcuts: 1 });
    expect(read(id(1))?.closed).toBe(true);
    expect(read(id(3))?.closed).toBe(true);
    // the same extract: not indexed again
    const stats = writer.status.shortcutIndex;
    writer.apply(closure);
    expect(writer.status.shortcutIndex).toBe(stats);
    writer.close();
  });

  it("leaves a swapped pair of files to the reopen after the graph check", () => {
    const writer = new LiveTrafficWriter(l0TarPath, tilesPath);
    writer.init();
    const stats = writer.status.shortcutIndex;
    // a graph swap: both files replaced (new inodes)
    writeFileSync(`${tilesPath}.new`, buildTar([["0/003/106.gph", tile]]));
    renameSync(`${tilesPath}.new`, tilesPath);
    writeFileSync(`${l0TarPath}.new`, buildTar([["0/003/106.gph", trafficTile(L0, 6)]]));
    renameSync(`${l0TarPath}.new`, l0TarPath);
    writer.apply(new Map());
    expect(writer.status.shortcutIndex).toBe(stats); // not indexed against the old archive
    expect(writer.fileReplaced()).toBe(true);
    writer.reopen();
    writer.apply(new Map([[id(3), { speedKph: 0, closed: true, origin: "x" }]]));
    expect(writer.status.shortcutIndex).not.toBe(stats);
    expect(read(id(1))?.closed).toBe(true);
    writer.close();
  });

  it("writes regular edges when the extract can't even be looked at", () => {
    const loop = join(dir, "loop.tar");
    symlinkSync(loop, loop); // stat fails with ELOOP
    const writer = new LiveTrafficWriter(l0TarPath, loop);
    writer.init();
    expect(writer.status.shortcutIndexError).toMatch(/not found/);
    writer.apply(new Map([[id(3), { speedKph: 0, closed: true, origin: "x" }]]));
    expect(read(id(3))?.closed).toBe(true);
    writer.close();
  });

  it("does not index shortcuts of another graph build than the archive's", () => {
    writeFileSync(l0TarPath, buildTar([["0/003/106.gph", trafficTile(L0, 7)]]));
    const writer = new LiveTrafficWriter(l0TarPath, tilesPath);
    writer.init();
    expect(writer.status.shortcutIndex).toBeUndefined();
    expect(writer.status.shortcutIndexError).toMatch(/different graph builds/);
    writer.apply(new Map([[id(3), { speedKph: 0, closed: true, origin: "x" }]]));
    expect(read(id(1))?.valid).toBe(false);
    writer.close();
  });

  it("writes regular edges only when the tile extract is missing", () => {
    const writer = new LiveTrafficWriter(l0TarPath, join(dir, "missing.tar"));
    writer.init();
    expect(writer.status.shortcutIndexError).toMatch(/not found/);
    writer.apply(new Map([[id(3), { speedKph: 0, closed: true, origin: "x" }]]));
    expect(read(id(3))?.closed).toBe(true);
    expect(read(id(1))?.valid).toBe(false);
    writer.close();
  });
});
