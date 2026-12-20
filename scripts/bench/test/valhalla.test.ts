import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseSmaps } from "../valhalla-memory.ts";
import {
  type BenchRequest,
  balance,
  bikeRoute,
  buildFollowUps,
  carRoute,
  carTrip,
  chunk,
  decodePolyline,
  distanceM,
  encodePolyline,
  isochrone,
  type LngLat,
  MIX,
  percentile,
  rng,
  transitMatrix,
  transitTree,
  transitWalk,
  walkRoute,
} from "../valhalla-requests.ts";

const MiB = 1024 * 1024;
const hex = (n: number) => n.toString(16).padStart(12, "0");
function mapping(
  start: number,
  size: number,
  perms: string,
  name = "",
  kb: Record<string, number> = {},
) {
  const fields = Object.entries({ Rss: 0, Anonymous: 0, AnonHugePages: 0, Swap: 0, ...kb })
    .map(([k, v]) => `${k}:${" ".repeat(16 - k.length)}${v} kB`)
    .join("\n");
  return `${hex(start)}-${hex(start + size)} ${perms} 00000000 00:00 0 ${name}\n${fields}\nVmFlags: rd wr mr mw me ac\n`;
}

describe("parseSmaps", () => {
  it("sums anonymous memory and finds the 64 MiB malloc heaps", () => {
    const base = 0x7f0000000000;
    const smaps = [
      mapping(0x5000, 4096, "r-xp", "/usr/bin/valhalla_service", { Rss: 4 }),
      mapping(0x600000, 2 * MiB, "rw-p", "[heap]", { Rss: 2048, Anonymous: 2048 }),
      // a heap partly in use: 40 MiB read-write, the rest reserved
      mapping(base, 40 * MiB, "rw-p", "", { Rss: 40960, Anonymous: 40960, AnonHugePages: 38912 }),
      mapping(base + 40 * MiB, 24 * MiB, "---p"),
      // a full heap
      mapping(base + 64 * MiB, 64 * MiB, "rw-p", "", { Rss: 65536, Anonymous: 65536 }),
      // a large block on a 64 MiB boundary by chance, but bigger than a heap
      mapping(base + 128 * MiB, 100 * MiB, "rw-p", "", { Rss: 1024, Anonymous: 1024 }),
    ].join("");
    const m = parseSmaps(smaps, "Name:\tvalhalla_servic\nTHP_enabled:\t0\n");
    expect(m).toEqual({
      rssMB: 107,
      anonMB: 107,
      anonHugeMB: 38,
      swapMB: 0,
      heaps: 2,
      heapsAnonMB: 104,
      heapsHugeMB: 38,
      thpEnabled: 0,
    });
  });
});

describe("request set", () => {
  it("encodes and decodes polyline6", () => {
    const points: LngLat[] = [
      [6.95, 50.94],
      [6.960123, 50.950456],
      [-0.1, 51.5],
    ];
    expect(decodePolyline(encodePolyline(points))).toEqual(points);
    // a walk in Köln as Valhalla 3.9.3 encodes it (from 6.95, 50.94)
    const valhalla =
      "qkcd`B_fegL?i\\yFB{IPqPx@oCPgOn@qA{@y@w@oAeBkAqBs@iQKwBQyEuAg_@u@iTu@kWcDJa@@wFN";
    const walk = decodePolyline(valhalla);
    expect(encodePolyline(walk)).toBe(valhalla);
    expect(distanceM(walk[0] as LngLat, [6.95, 50.94])).toBeLessThan(100);
  });

  it("draws the same trips for the same seed", () => {
    const a = rng(7);
    const b = rng(7);
    expect(Array.from({ length: 5 }, () => carTrip(a))).toEqual(
      Array.from({ length: 5 }, () => carTrip(b)),
    );
  });

  it("can concentrate every kind of request around one city", () => {
    const rand = rng(8);
    const at: LngLat = [6.1319, 49.6116];
    const cities = [{ name: "Luxembourg", at, weight: 1 }];
    for (let i = 0; i < 50; i++) {
      for (const p of carTrip(rand, cities)) expect(distanceM(at, p)).toBeLessThan(31_001);
      for (const { body } of [
        bikeRoute(rand, cities),
        walkRoute(rand, cities),
        isochrone(rand, cities),
        transitTree(rand, true, cities),
        transitTree(rand, false, cities),
        transitWalk(rand, cities),
        transitMatrix(rand, cities),
      ]) {
        const [p] = (body.locations ?? body.sources) as [{ lon: number; lat: number }];
        expect(distanceM(at, [p.lon, p.lat])).toBeLessThan(6_001);
      }
    }
  });

  it("retains a verified drive per selected country and fails on a missing country", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "owm-city-bench-"));
    const script = resolve(import.meta.dirname, "../valhalla.ts");
    const check = resolve(import.meta.dirname, "../../data/check-coverage.py");
    const trips = JSON.parse(
      execFileSync("python3", ["-I", check, "--trips", "all"], { encoding: "utf8" }),
    ) as Array<{ at: LngLat; end: LngLat }>;
    let distant = false;
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const reqBody = JSON.parse(raw) as { locations?: { lon: number; lat: number }[] };
      const shape = encodePolyline(
        (reqBody.locations ?? []).map(({ lon, lat }) => [lon + (distant ? 1 : 0), lat]),
      );
      res.end(JSON.stringify({ trip: { legs: [{ shape }] } }));
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const run = (countries: string, out: string) =>
      promisify(execFile)("node", [
        script,
        "requests",
        "--countries",
        countries,
        "--url",
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        "--total",
        String(Math.ceil(trips.length / MIX.car)),
        "--out",
        resolve(dir, out),
      ]);
    try {
      await run("all", "requests");
      const reqs = readFileSync(resolve(dir, "requests"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      for (const { at, end } of trips) expect(reqs).toContainEqual(carRoute([at, end]));
      distant = true;
      await expect(run("lu", "failed")).rejects.toMatchObject({
        stderr: expect.stringContaining("No route through Luxembourg"),
      });
      expect(existsSync(resolve(dir, "failed"))).toBe(false);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps all directed capital pairs, distance limits and bad elevations in the report", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "owm-capitals-"));
    const out = resolve(dir, "all.jsonl");
    const modes: string[] = [];
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { costing, locations } = JSON.parse(raw);
      modes.push(costing);
      if (modes.length === 2) {
        res.writeHead(400).end(JSON.stringify({ error_code: 154 }));
        return;
      }
      const shape = encodePolyline(
        locations.map(({ lon, lat }: { lon: number; lat: number }) => [lon, lat]),
      );
      const elevation = [15, modes.length === 3 ? null : 30];
      const summary = { length: 1500, time: 60000 };
      res.end(JSON.stringify({ trip: { status: 0, legs: [{ shape, elevation }], summary } }));
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const run = (costing: string, countries = "lu,ch,li") =>
      promisify(execFile)("node", [
        resolve(import.meta.dirname, "../valhalla.ts"),
        "capitals",
        "--countries",
        countries,
        "--costing",
        costing,
        "--url",
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        "--out",
        out,
      ]);
    try {
      await expect(run("bike")).rejects.toThrow("--costing");
      await expect(run("truck", "lu")).rejects.toThrow("at least two countries");
      await expect(run("truck")).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining("6 trips, 2 failed, 4 at least twice"),
      });
      expect(modes).toEqual(Array(6).fill("truck"));
      const rows = readFileSync(out, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(rows).toHaveLength(6);
      expect(rows[0]).toMatchObject({ from: "Luxembourg", to: "Bern", ok: true, roadKm: 1500 });
      expect(rows[1]).toMatchObject({ to: "Vaduz", ok: false, error: 154, status: 400 });
      expect(rows[2]).toMatchObject({ from: "Bern", to: "Luxembourg", ok: false, status: 200 });
      expect(rows[5].ratio).toBeGreaterThan(2);
      await expect(run("truck")).rejects.toThrow("EEXIST");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cuts long shapes into pieces that share their ends", () => {
    const shape: LngLat[] = Array.from({ length: 31 }, (_, i) => [6 + i * 0.1, 50]);
    const pieces = chunk(shape, 50_000);
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces[1]?.[0]).toEqual(pieces[0]?.[pieces[0].length - 1]);
    expect(pieces.flat().length).toBe(shape.length + pieces.length - 1);
  });

  it("builds a car route's follow-ups from its shape", () => {
    const shape: LngLat[] = Array.from({ length: 50 }, (_, i) => [
      6.9 + i * 0.002,
      50.9 + i * 0.001,
    ]);
    const reqs = buildFollowUps([shape[0] as LngLat, shape[49] as LngLat], shape, rng(1));
    expect(reqs.map((r) => r.kind)).toEqual([
      "car-exclude",
      "trace-attributes",
      "trace-lanes",
      "traffic-match",
      "height",
    ]);
    const exclude = reqs[0]?.body.exclude_locations as Array<{ heading: number }>;
    expect(exclude[0]?.heading).toBeGreaterThan(0);
    expect(exclude[0]?.heading).toBeLessThan(90);
  });

  it("keeps each kind's share of the mix", () => {
    const pool: BenchRequest[] = (Object.keys(MIX) as Array<keyof typeof MIX>).flatMap((kind) =>
      Array.from({ length: 100 }, () => ({ kind, action: "route", body: {} })),
    );
    const set = balance(pool, 200, rng(1));
    expect(set.filter((r) => r.kind === "car").length).toBe(Math.round(200 * MIX.car));
    expect(set.filter((r) => r.kind === "height").length).toBe(Math.round(200 * MIX.height));
  });

  it("takes nearest-rank percentiles", () => {
    const xs = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(95);
    expect(percentile([], 50)).toBeNaN();
  });
});
