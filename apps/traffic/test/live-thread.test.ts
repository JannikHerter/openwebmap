import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { encodeGraphId, TrafficArchive } from "@openwebmap/valhalla-traffic";
import { buildTar, trafficTile } from "@openwebmap/valhalla-traffic/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LiveTrafficThread } from "../src/live-thread.ts";
import { createApp } from "../src/server.ts";
import { emptySnapshot, type TrafficSource } from "../src/sources/types.ts";
import { TrafficState } from "../src/state.ts";
import { WriterLock } from "../src/writer-lock.ts";

const TILE = encodeGraphId({ level: 2, tileId: 753001, id: 0 });
const edge = (id: number) => encodeGraphId({ level: 2, tileId: 753001, id });
const archive = () => buildTar([["2/000/753/001.gph", trafficTile(TILE, 16)]]);

let dir: string;
let tarPath: string;
let live: LiveTrafficThread;
const failures: Error[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-live-thread-"));
  tarPath = join(dir, "traffic.tar");
  writeFileSync(tarPath, archive());
  failures.length = 0;
  live = new LiveTrafficThread({ tarPath, tilesPath: "", sources: ["a", "b"] }, (err) =>
    failures.push(err),
  );
});
afterEach(async () => {
  await live.shutdown();
  rmSync(dir, { recursive: true, force: true });
  expect(failures).toEqual([]);
});

function read(id: number) {
  const a = TrafficArchive.open(tarPath, "read");
  const v = a.read(edge(id));
  a.close();
  return v?.valid ? (v.closed ? 0 : v.overallSpeedKph) : undefined;
}
const speed = (id: number, speedKph: number) => new Map([[edge(id), { speedKph, origin: "" }]]);
async function write() {
  const all: { edges: number; changed: number }[] = [];
  await live.write((written) => all.push(written));
  return all;
}

describe("LiveTrafficThread", { timeout: 60_000 }, () => {
  it("marks the reset and partial writes until even the last poll has reached the router", async () => {
    const state = new TrafficState();
    for (const [id, country] of [
      ["a", "DE"],
      ["b", "NL"],
    ])
      state.register({ info: { id, country, pollIntervalS: 60 } } as TrafficSource);
    const app = createApp({ state, live, matcher: {} as never });
    const missing = async () =>
      (await app.request("/routing-traffic")).headers.get("X-Owm-Traffic-Missing");

    await live.init();
    expect(await missing()).toBe("*");
    // A feed that has no closures is ready too, once written.
    live.set("a", new Map());
    const partial = write();
    const closure = { ...emptySnapshot(), edgeSpeeds: speed(3, 0) };
    state.update("b", closure, 0);
    live.set("b", closure.edgeSpeeds);
    await partial;
    expect(read(3)).toBeUndefined();
    expect(await missing()).toBe("nl");
    await write();
    expect(read(3)).toBe(0);
    expect(await missing()).toBe("none");
    // A feed that is down doesn't leave its whole country loading.
    state.markError("b", new Error("offline"));
    for (const id of state.expire(300_000)) live.drop(id);
    await write();
    expect(read(3)).toBeUndefined();
    expect(await missing()).toBe("none");
  });

  it("writes the sources' speeds, drops them and cleans up at the end", async () => {
    await live.init();
    live.set("b", speed(3, 40));
    live.set("a", speed(3, 60));
    live.set("a", speed(4, 60));
    expect(await write()).toEqual([{ edges: 2, changed: 2 }]);
    expect(live.status).toMatchObject({ enabled: true, edgesWithTraffic: 2 });
    expect([read(3), read(4)]).toEqual([40, 60]);
    live.drop("b");
    expect(await write()).toEqual([{ edges: 1, changed: 1 }]);
    expect([read(3), read(4)]).toEqual([undefined, 60]);
    const end = live.shutdown();
    await live.write(() => expect.unreachable()); // a write asked for too late
    await end;
    expect(read(4)).toBeUndefined();
    expect(new WriterLock(`${tarPath}.lock`).owner()).toBeUndefined();
  });

  it("does one more write for all that were asked for during a write", async () => {
    await live.init();
    live.set("a", speed(3, 40));
    const written: number[] = [];
    const first = live.write(({ edges }) => written.push(edges));
    live.set("b", speed(4, 40));
    await Promise.all([first, live.write(() => {}), live.write(() => {})]);
    expect(written).toEqual([1, 2]);
  });

  it("forgets speeds and archive when the graph was replaced", async () => {
    await live.init();
    live.set("a", speed(3, 40));
    await write();
    expect(await live.fileReplaced()).toBe(false);
    writeFileSync(`${tarPath}.new`, archive());
    renameSync(`${tarPath}.new`, tarPath);
    expect(await live.fileReplaced()).toBe(true);
    await live.reopen();
    expect(live.status.missingSources).toBeUndefined();
    expect(await write()).toEqual([{ edges: 0, changed: 0 }]);
    expect(read(3)).toBeUndefined();
    expect(live.status.missingSources).toEqual(["a", "b"]);
    expect(await live.fileReplaced()).toBe(false);
  });

  it("refuses an archive another service writes", async () => {
    writeFileSync(
      `${tarPath}.lock`,
      JSON.stringify({ pid: process.ppid, host: hostname(), startedAt: "x" }),
    );
    await expect(live.init()).rejects.toThrow(/another traffic service/);
  });

  it("does nothing without an archive", async () => {
    const off = new LiveTrafficThread({ tarPath: "", tilesPath: "", sources: [] }, () => {});
    await off.init();
    off.set("a", speed(3, 40));
    off.drop("a");
    await off.write(() => expect.unreachable());
    expect(await off.fileReplaced()).toBe(false);
    expect(off.status.enabled).toBe(false);
    await off.shutdown();
  });
});
