import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { REGION } from "../../../apps/places/src/region.ts";
import { REGION_BOUNDS } from "../../../apps/web/src/config.ts";
import { countryAt } from "../../../apps/web/src/lib/region.ts";
import { encodePolyline } from "../../../packages/shared/src/polyline.ts";
import { REGION_CODES, ROAD_ROUTE_LIMIT_M } from "../../../packages/shared/src/region.ts";
import { readRegion } from "../region-clients.ts";
import {
  archive,
  bounds,
  countries,
  extracts,
  osmInputs,
  overture,
  photon,
  photonInputs,
  relations,
} from "./region-config.ts";

const script = resolve(import.meta.dirname, "../check-coverage.py");
const app = resolve(
  import.meta.dirname,
  "../../../apps/android/app/src/main/java/org/openwebmap/app",
);

const [trips, borders] = JSON.parse(
  execFileSync(
    "python3",
    [
      "-I",
      "-c",
      'import json, runpy, sys; d=runpy.run_path(sys.argv[1]); print(json.dumps([d["TRIPS"],list(d["BORDERS"].items())]))',
      script,
    ],
    { encoding: "utf8" },
  ),
) as [
  Record<string, [string, [number, number], [number, number]]>,
  [[string, string], [[number, number], [number, number]]][],
];

it("keeps the country list, trip probes, offline areas and all three region boxes in sync", () => {
  expect(new Set(countries).size).toBe(countries.length);
  expect(overture).toEqual(countries.map((code) => code.toUpperCase()));
  expect(new Set(relations).size).toBe(countries.length);
  expect(new Set(extracts).size).toBe(extracts.length);
  expect(new Set(osmInputs).size).toBe(extracts.length);
  expect(new Set(photon).size).toBe(photon.length);
  expect(new Set(photonInputs).size).toBe(photon.length);
  expect(photon).toContain("europe/switzerland-liechtenstein");
  expect(photon).toContain("europe/luxemburg");
  expect(REGION_CODES).toEqual(countries);
  expect(readRegion()).toEqual({ countries, bounds, roadLimit: ROAD_ROUTE_LIMIT_M });
  expect(REGION_BOUNDS.flat()).toEqual(bounds);
  expect([REGION.west, REGION.south, REGION.east, REGION.north]).toEqual(bounds);
  const kotlin = readFileSync(resolve(app, "core/geo/Region.kt"), "utf8");
  const data = readFileSync(resolve(app, "core/geo/RegionData.kt"), "utf8");
  const box = /val REGION_BOUNDS = BBox\(([^)]+)\)/.exec(data)?.[1];
  expect(box?.split(",").map(Number)).toEqual(bounds);
  expect(data).toContain(`val ROAD_ROUTE_LIMIT_M = ${ROAD_ROUTE_LIMIT_M}.0\n`);
  execFileSync("python3", ["-I", script, "--config"]);
  for (const code of countries) {
    const trip = trips[code];
    if (!trip) throw new Error(`missing trip for ${code}`);
    expect(countryAt(trip[1])).toBe(code);
    expect(countryAt(trip[2])).toBe(code);
    if (code === "de") expect(kotlin).toContain('return "de"');
    else if (!kotlin.includes(`Country("${code}",`))
      expect(data).toContain(`CountryArea("${code}",`);
  }
  for (const [[a, b], [start, end]] of borders) {
    expect(trips[a]).toBeDefined();
    expect(trips[b]).toBeDefined();
    if (!countries.includes(a) || !countries.includes(b)) continue;
    expect(countryAt(start), `${a} → ${b} start`).toBe(a);
    expect(countryAt(end), `${a} → ${b} end`).toBe(b);
  }
});

it("traces both border directions and detects missing admin and elevation data", async () => {
  const dir = mkdtempSync(resolve(tmpdir(), "owm-border-trace-"));
  const shapes = new Set<string>();
  const traced: string[] = [];
  let broken = false;
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    if (req.url === "/route" && body.elevation_interval === 100) {
      const points = body.locations.map(({ lon, lat }: { lon: number; lat: number }) => [lon, lat]);
      const shape = encodePolyline(points, 6);
      shapes.add(shape);
      const elevation = broken && points[0][0] === trips.fr?.[1][0] ? [1, null] : [1, 2];
      const trip = { status: 0, legs: [{ shape, elevation }], summary: { length: 4 } };
      return res.end(JSON.stringify({ trip }));
    }
    if (
      req.url === "/trace_attributes" &&
      body.shape_match === "edge_walk" &&
      shapes.has(body.encoded_polyline) &&
      body.filters?.attributes.includes("node.admin_index") &&
      body.filters?.attributes.includes("admin.country_code")
    ) {
      traced.push(body.encoded_polyline);
      const codes = broken ? ["DE"] : ["DE", "FR"];
      return res.end(JSON.stringify({ admins: codes.map((country_code) => ({ country_code })) }));
    }
    res.writeHead(400).end();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    mkdirSync(resolve(dir, "data"));
    mkdirSync(resolve(dir, "bench"));
    const config = resolve(dir, "data/check-coverage.py");
    copyFileSync(script, config);
    copyFileSync(
      resolve(import.meta.dirname, "../../bench/valhalla-compare.py"),
      resolve(dir, "bench/valhalla-compare.py"),
    );
    writeFileSync(
      resolve(dir, "data/regions.sh"),
      'TILES_BBOX="-7,41,24,58"\nCOUNTRY_CODES=(de fr)\n',
    );
    const run = () =>
      promisify(execFile)("python3", [
        "-I",
        config,
        "--router",
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        "--trace",
      ]);
    const { stdout } = await run();
    expect(stdout).toContain("de → fr route");
    expect(stdout).toContain("fr → de route");
    expect(traced).toHaveLength(4);
    expect(new Set(traced).size).toBe(4);
    broken = true;
    await expect(run()).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(
        /fr route.*invalid route elevation.*de → fr route.*trace missing countries: fr.*fr → de route.*trace missing countries: fr/s,
      ),
    });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rejects ambiguous offline ids and boxes the map cannot cover", async () => {
  const dir = mkdtempSync(resolve(tmpdir(), "owm-coverage-"));
  try {
    const config = resolve(dir, "check-coverage.py");
    const tsv = resolve(dir, "offline-regions.tsv");
    copyFileSync(script, config);
    copyFileSync(resolve(import.meta.dirname, "../regions.sh"), resolve(dir, "regions.sh"));
    const run = (box: string) => {
      writeFileSync(tsv, box);
      return promisify(execFile)("python3", ["-I", config, "--config"]);
    };
    const row = `one\tOne\t${bounds.join(",")}\n`;
    await run(row);
    await expect(run(row + row)).rejects.toMatchObject({
      stderr: expect.stringContaining("duplicate offline region"),
    });
    await expect(run("one\tOne\t-180,-90,180,90\n")).rejects.toMatchObject({
      stderr: expect.stringContaining("outside TILES_BBOX"),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("exports routing probes for an isolated graph without an offline catalogue", () => {
  const dir = mkdtempSync(resolve(tmpdir(), "owm-route-coverage-"));
  try {
    const config = resolve(dir, "check-coverage.py");
    copyFileSync(script, config);
    copyFileSync(resolve(import.meta.dirname, "../regions.sh"), resolve(dir, "regions.sh"));
    const result = execFileSync("python3", ["-I", config, "--trips", "li,lu"], {
      encoding: "utf8",
    });
    const probes = JSON.parse(result) as { name: string; at: number[]; end: number[] }[];
    expect(probes.map(({ name, at, end }) => [name, at, end])).toEqual([trips.li, trips.lu]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("checks a standalone geocoder before the other data and services are ready", async () => {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    calls.push(url.pathname);
    const features = Object.entries(trips).flatMap(([code, [name, coordinates]]) => {
      const match =
        url.pathname === "/api"
          ? url.searchParams.get("q") === name
          : url.pathname === "/reverse" &&
            Number(url.searchParams.get("lon")) === coordinates[0] &&
            Number(url.searchParams.get("lat")) === coordinates[1];
      return match ? [{ properties: { countrycode: code }, geometry: { coordinates } }] : [];
    });
    res.end(JSON.stringify({ features }));
  });
  const dir = mkdtempSync(resolve(tmpdir(), "owm-search-coverage-"));
  try {
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const config = resolve(dir, "check-coverage.py");
    copyFileSync(script, config);
    copyFileSync(resolve(import.meta.dirname, "../regions.sh"), resolve(dir, "regions.sh"));
    const { stdout } = await promisify(execFile)("python3", [
      "-I",
      config,
      "--search",
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    ]);
    expect(stdout).toContain("ok    li reverse");
    expect(calls).toEqual(countries.flatMap(() => ["/api", "/reverse"]));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("checks each gateway service and reports several independent gaps in a single pass", async () => {
  const regions = readFileSync(resolve(import.meta.dirname, "../offline-regions.tsv"), "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [id, , bbox] = line.split("\t");
      return {
        id,
        bbox: bbox?.split(",").map(Number),
        built: "test",
        mapBytes: 1,
        ...(id === "luxembourg" ? { poisBytes: 1 } : {}),
        routingBytes: 2,
        routingGzBytes: 1,
        searchBytes: 1,
        searchFormat: 2,
      };
    });
  let gaps = false;
  const downloads = new Set<string>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "HEAD" && url.pathname.startsWith("/tiles/offline/")) {
      downloads.add(url.pathname);
      if (gaps && url.pathname.endsWith("/luxembourg.test.pmtiles"))
        return res.writeHead(404).end();
      const size = url.pathname.endsWith(".pmtiles")
        ? 1
        : url.pathname.endsWith(".tar")
          ? 2
          : url.pathname.endsWith(".tar.gz")
            ? 1
            : url.pathname.endsWith(".search.sqlite")
              ? 1
              : 0;
      const truncated = gaps && url.pathname.endsWith("/luxembourg.test.routing.tar");
      return res.writeHead(200, { "content-length": truncated ? 1 : size }).end();
    }
    if (url.pathname.endsWith(".pmtiles")) {
      const terrain = url.pathname.includes("terrain");
      const data = terrain ? archive("x", bounds, gaps ? 11 : 12) : archive("x", bounds, 15, 1);
      if (url.pathname.endsWith("/shields.pmtiles")) {
        data[100] = 7;
        data[118] = gaps ? 6 : 7;
      }
      if (req.headers.range !== "bytes=0-126") return res.writeHead(416).end();
      return res
        .writeHead(206, { "content-range": `bytes 0-126/${data.length}` })
        .end(data.subarray(0, 127));
    }
    if (url.pathname.endsWith("regions.json")) {
      const stale = regions
        .filter((r) => r.id !== "oesterreich")
        .map((r) => (r.id === "schweiz-liechtenstein" ? { ...r, searchFormat: 1 } : r));
      return res.end(JSON.stringify({ regions: gaps ? stale : regions }));
    }
    if (url.pathname === "/api/route/route" || url.pathname === "/route") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { locations } = JSON.parse(body) as { locations: { lat: number; lon: number }[] };
      const x = locations.map((p) => p.lon);
      const y = locations.map((p) => p.lat);
      const summary = {
        length: 4,
        min_lon: Math.min(...x),
        max_lon: Math.max(...x),
        min_lat: Math.min(...y),
        max_lat: Math.max(...y),
      };
      // Reversing the path preserves the bounds but both ends are wrong.
      if (gaps) locations.reverse();
      const shape = encodePolyline(
        locations.map(({ lon, lat }) => [lon, lat]),
        6,
      );
      return res.end(JSON.stringify({ trip: { status: 0, legs: [{ shape }], summary } }));
    }
    const features = Object.entries(trips).map(([code, [, coordinates]]) => ({
      properties: { countrycode: gaps && code === "li" ? "CH" : code },
      geometry: { coordinates },
    }));
    res.end(JSON.stringify({ features }));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const data = mkdtempSync(resolve(tmpdir(), "owm-city-tiles-"));
  const run = (...args: string[]) =>
    promisify(execFile)(
      "python3",
      [
        "-I",
        script,
        "--url",
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        ...args,
      ],
      { env: { ...process.env, OWM_DATA: data } },
    );
  try {
    expect((await run()).stdout).toContain("ok    offline catalogue");
    const graph = await promisify(execFile)("python3", [
      "-I",
      script,
      "--router",
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ]);
    expect(graph.stdout).toContain("ok    de → be route");
    expect(graph.stdout).toContain("ok    ch → li route");
    expect(graph.stdout).not.toContain("offline catalogue");
    expect(downloads.size).toBe(0);
    mkdirSync(resolve(data, "bin"));
    writeFileSync(
      resolve(data, "bin/pmtiles"),
      `#!/bin/bash
[[ $1 == tile && $4 =~ ^[0-9]+$ && $5 =~ ^[0-9]+$ ]] || exit 1
case "$2/$3" in
  */basemap.pmtiles/15) cat "$OWM_DATA/map" ;;
  */terrain.pmtiles/12) cat "$OWM_DATA/terrain" ;;
  *) exit 1 ;;
esac`,
      { mode: 0o755 },
    );
    writeFileSync(resolve(data, "map"), gzipSync("\n\x05roads\n\x09buildings"));
    writeFileSync(resolve(data, "terrain"), "RIFF\x08\0\0\0WEBPdata");
    const full = await run("--files", "--tiles");
    expect(full.stdout).toContain("ok    offline catalogue and files");
    expect(full.stdout).toContain("ok    li basemap z15");
    expect(full.stdout).toContain("ok    at terrain z12");
    expect(downloads.size).toBe(regions.length * 4 + 1);
    expect([...downloads].some((url) => url.endsWith("/luxembourg.test.pois.pmtiles"))).toBe(true);
    gaps = true;
    writeFileSync(resolve(data, "map"), gzipSync("\n\x05roads"));
    writeFileSync(resolve(data, "terrain"), "RIFF\x08\0\0\0WEBP");
    await expect(run("--files", "--tiles")).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(
        /route misses.*de → be route.*centre zoom 6 outside z7–15.*z0–11.*16942\/11167.*expected roads and buildings.*2117\/1395.*incomplete WebP.*li search.*li reverse.*luxembourg.*404.*reports 1 bytes, expected 2.*oesterreich missing.*uses search format 1/s,
      ),
    });
  } finally {
    server.close();
    rmSync(data, { recursive: true, force: true });
  }
});
