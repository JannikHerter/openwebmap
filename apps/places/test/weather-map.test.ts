import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import type { WeatherMapResponse } from "@openwebmap/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mercator } from "../src/radar/area.ts";
import { createApp } from "../src/server.ts";
import { type GribField, readGrib } from "../src/weather/grib.ts";
import {
  AREA,
  directionIndex,
  ICON_EU,
  NO_CELL,
  nearestCells,
  parseRuns,
  temperatureIndex,
  WeatherMap,
  windIndex,
} from "../src/weather/weather-map.ts";

const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures/icon-eu", `${name}.grib2`));
const RUN = "2026-12-25T12:00";
const NOW = Date.parse("2026-12-25T16:00:00Z");

const pixelOf = (lon: number, lat: number, side = 1) => {
  const [west, south, , north] = AREA.bounds;
  const perPixel = (mercator(north) - mercator(south)) / AREA.height;
  const x = Math.floor((lon - west) * (AREA.width / (AREA.bounds[2] - west)));
  const y = Math.floor((mercator(north) - mercator(lat)) / perPixel);
  return Math.floor(y / side) * (AREA.width / side) + Math.floor(x / side);
};

/** The palette indices of a picture, and its size. */
function indicesOf(png: Uint8Array) {
  const b = Buffer.from(png);
  const [width, height] = [b.readUInt32BE(16), b.readUInt32BE(20)];
  const start = b.indexOf("IDAT");
  const rows = inflateSync(b.subarray(start + 4, start + 4 + b.readUInt32BE(start - 4)));
  const indices = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    indices.set(rows.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  return { width, height, indices };
}

/**
 * DWD's server with the fixtures: the first 8192 cells of the model, a ring around it. The files
 * are all of the run's 24th hour.
 */
function dwd(runs: Record<string, "complete" | "growing"> = { [RUN]: "complete" }) {
  const asked: string[] = [];
  let down = false;
  const fetchImpl = (async (input: string) => {
    const path = decodeURIComponent(input.slice(ICON_EU.length + 1));
    asked.push(path);
    if (down) return new Response("", { status: 503 });
    const [parameter = "", , run = "", , file] = path.split("/");
    if (!run)
      return new Response(
        ["2026-12-25T15:00", ...Object.keys(runs)]
          .map((r) => `<a href="${encodeURIComponent(r)}/">`)
          .join("\n"),
      );
    if (!runs[run] || (runs[run] === "growing" && parameter === "U_10M"))
      return new Response("", { status: 404 });
    if (!file)
      return new Response(
        `"PT000H00M.grib2"${runs[run] === "complete" || parameter === "T_2M" ? '"PT120H00M.grib2"' : ""}`,
      );
    return new Response(new Uint8Array(fixture(parameter)));
  }) as typeof fetch;
  return { asked, fetchImpl, runs, fail: (on: boolean) => (down = on) };
}

function later() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "weather-map-"));
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the runs of ICON-EU", () => {
  it("takes the ones that reach five days ahead, newest first", () => {
    const listing = ["03", "06", "09", "12", "15"]
      .map((h) => `<a href="2026-12-25T${h}%3A00/">2026-12-25T${h}:00/</a>`)
      .join("\n");
    expect(parseRuns(listing).map((t) => new Date(t).getUTCHours())).toEqual([12, 6]);
  });

  it("waits for a run to be complete, in all three parameters", async () => {
    const server = dwd({ "2026-12-25T06:00": "complete", [RUN]: "growing" });
    const map = new WeatherMap(dir, "test", server.fetchImpl);
    expect((await map.hours()).run).toBe("2026-12-25T06:00:00.000Z");
    server.runs[RUN] = "complete";
    vi.setSystemTime(NOW + 11 * 60_000);
    expect((await map.hours()).run).toBe("2026-12-25T12:00:00.000Z");
  });

  it("offers every third hour from about now to the fifth day", async () => {
    const { hours, bounds } = await new WeatherMap(dir, "test", dwd().fetchImpl).hours();
    expect(hours[0]).toEqual({ id: "2026122512-003", time: "2026-12-25T15:00:00.000Z" });
    expect(hours.at(-1)).toEqual({ id: "2026122512-120", time: "2026-12-30T12:00:00.000Z" });
    expect(hours).toHaveLength(40);
    expect(bounds).toEqual([-25, 30, 50, 71.75]);
  });

  it("keeps to the run it knows while DWD doesn't answer, and says so in the feed", async () => {
    const server = dwd();
    const map = new WeatherMap(dir, "test", server.fetchImpl);
    await map.hours();
    server.fail(true);
    vi.setSystemTime(NOW + 11 * 60_000);
    expect((await map.hours()).run).toBe("2026-12-25T12:00:00.000Z");
    expect(map.feeds()[0]?.status.lastError).toContain("HTTP 503");
    // (but not for ever: a forecast from two days ago would pass for one of today)
    vi.setSystemTime(NOW + 48 * 3600_000);
    await expect(map.hours()).rejects.toThrow("HTTP 503");
  });
});

describe("the values' indices", () => {
  it("are whole degrees and metres a second, never 0 (no data)", () => {
    expect([273.15, 263.4, 300.65, 0].map(temperatureIndex)).toEqual([100, 90, 128, 1]);
    expect([windIndex(0, 0), windIndex(3, -4)]).toEqual([1, 6]);
  });

  it("are where the wind comes from", () => {
    // (the parts are where it blows to: to the south is from the north)
    const from = (u: number, v: number) => (directionIndex(u, v) - 1) * 10;
    expect([from(0, -5), from(-5, 0), from(0, 5), from(5, 0), from(5, -5)]).toEqual([
      0, 90, 180, 270, 320,
    ]);
  });
});

describe("nearestCells", () => {
  it("gives each pixel the nearest cell, and none where the model has none", async () => {
    // three cells, one of them just outside. (At 50° north 0.1° are 0.155° of longitude)
    const packed = (values: number[]) => ({
      packed: Uint16Array.from(values),
      base: 0,
      step: 0.01,
    });
    const area = { width: 10, height: 1, bounds: [10, 50, 11, 50.05] as const };
    const table = await nearestCells(
      { ...area, bounds: [...area.bounds] },
      packed([5002, 5002, 5002]),
      packed([1005, 1024, 1103]),
    );
    expect([...table].map((c) => (c === NO_CELL ? "-" : c)).join("")).toBe("0111-----2");
  });
});

describe("the pictures", () => {
  it("have the value of the model's cell at every pixel", { timeout: 60_000 }, async () => {
    const map = new WeatherMap(dir, "test", dwd().fetchImpl);
    const read = (name: string) => readGrib(fixture(name));
    const [t, u, v, lat, lon] = [
      read("T_2M"),
      read("U_10M"),
      read("V_10M"),
      read("CLAT"),
      read("CLON"),
    ];
    const value = (f: GribField, cell: number) => f.base + (f.packed[cell] as number) * f.step;
    const temperature = indicesOf((await map.picture("2026122512-024", "temperature")) as Buffer);
    const wind = indicesOf((await map.picture("2026122512-024", "wind")) as Buffer);
    const direction = indicesOf((await map.picture("2026122512-024", "direction")) as Buffer);
    expect([temperature.width, temperature.height]).toEqual([AREA.width, AREA.height]);
    expect([direction.width, direction.height]).toEqual([300, 294]);
    let inside = 0;
    for (let cell = 0; cell < 8192; cell += 37) {
      const at = [value(lon, cell), value(lat, cell)] as const;
      if (at[0] < -25 || at[0] > 50 || at[1] < 30 || at[1] > 71.7) continue;
      inside++;
      const p = pixelOf(...at);
      // (a pixel is smaller than a cell up there: its nearest cell is this one or its neighbour)
      const expected = temperatureIndex(value(t, cell));
      expect(Math.abs((temperature.indices[p] as number) - expected)).toBeLessThanOrEqual(1);
      const speed = windIndex(value(u, cell), value(v, cell));
      expect(Math.abs((wind.indices[p] as number) - speed)).toBeLessThanOrEqual(1);
      const from = direction.indices[pixelOf(...at, 4)] as number;
      if (from) {
        const off = Math.abs(from - directionIndex(value(u, cell), value(v, cell)));
        expect(Math.min(off, 36 - off)).toBeLessThanOrEqual(2);
      }
    }
    expect(inside).toBeGreaterThan(30);
    // the fixtures have the model's edge only: nothing in the middle of Germany
    expect(temperature.indices[pixelOf(10, 51)]).toBe(0);
  });

  it("are made once, kept on disk, and forgotten with their run", async () => {
    const server = dwd();
    const map = new WeatherMap(dir, "test", server.fetchImpl);
    writeFileSync(join(dir, "2026122418-024-wind.png"), "old");
    await Promise.all([
      map.picture("2026122512-024", "wind"),
      map.picture("2026122512-024", "direction"),
    ]);
    await map.picture("2026122512-024", "wind");
    const files = () => server.asked.filter((p) => p.endsWith("PT024H00M.grib2"));
    expect(files().sort()).toEqual([
      `U_10M/r/${RUN}/s/PT024H00M.grib2`,
      `V_10M/r/${RUN}/s/PT024H00M.grib2`,
    ]);
    expect(readdirSync(dir).filter((f) => f.startsWith("2026122418"))).toEqual([]);
    // after a restart nothing is downloaded for it
    const later = dwd();
    await new WeatherMap(dir, "test", later.fetchImpl).picture("2026122512-024", "wind");
    expect(later.asked.filter((p) => p.endsWith("PT024H00M.grib2"))).toEqual([]);
  });

  it("are made for the hour a slider stopped at before those it passed", async () => {
    const server = dwd();
    // (the downloads wait until all hours are asked for, one after the other)
    const { promise: asked, resolve: release } = later();
    const map = new WeatherMap(dir, "test", (async (url: string) => {
      const answer = server.fetchImpl(url);
      if (url.includes("T_2M") && url.endsWith(".grib2")) await asked;
      return answer;
    }) as typeof fetch);
    await map.hours();
    const make = vi.spyOn(map as unknown as { make: () => Promise<void> }, "make");
    const pictures = [];
    for (const hour of ["027", "030", "033", "036", "039", "042"]) {
      pictures.push(map.picture(`2026122512-${hour}`, "temperature"));
      await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(pictures.length));
    }
    const done = Promise.allSettled(pictures);
    release();
    await done;
    const files = server.asked.flatMap((p) => /T_2M.*PT(\d+)H/.exec(p)?.[1] ?? []);
    expect(files).toEqual(["027", "030", "033", "042", "039", "036"]);
  });

  it("aren't asked for again at once after a failure, nor for hours that don't exist", async () => {
    const server = dwd();
    const map = new WeatherMap(dir, "test", server.fetchImpl);
    await map.hours();
    expect(await map.picture("2026122512-025", "wind")).toBeUndefined();
    expect(await map.picture("2026122512-123", "wind")).toBeUndefined();
    expect(await map.picture("2026122012-024", "wind")).toBeUndefined();
    const before = server.asked.length;
    // the fixtures are of the 24th hour: a file with another one than its name says is refused
    await expect(map.picture("2026122512-027", "temperature")).rejects.toThrow("another field");
    await expect(map.picture("2026122512-027", "temperature")).rejects.toThrow("a moment ago");
    expect(server.asked.slice(before)).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("/v1/weather-map", () => {
  const deps = { userAgent: "test", secret: "s", publicPrefix: "", images: {} as never };

  it("answers with the hours and their pictures, which never change", async () => {
    const weatherMap = new WeatherMap(dir, "test", dwd().fetchImpl);
    const app = createApp({ ...deps, weatherMap });
    const res = await app.request("/v1/weather-map");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const { colors } = (await res.json()) as WeatherMapResponse;
    expect(colors.temperature[3]).toEqual([0, "#c3e4f2"]);
    const png = await app.request("/v1/weather-map/2026122512-024/temperature");
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("cache-control")).toContain("immutable");
    for (const path of ["2026122512-024/rain", "2026122512-024/toString", "2026122512-121/wind"])
      expect((await app.request(`/v1/weather-map/${path}`)).status).toBe(404);
  });

  it("says when it is off, or DWD doesn't answer", async () => {
    expect((await createApp(deps).request("/v1/weather-map")).status).toBe(503);
    const server = dwd();
    server.fail(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp({ ...deps, weatherMap: new WeatherMap(dir, "test", server.fetchImpl) });
    expect((await app.request("/v1/weather-map")).status).toBe(502);
    expect((await app.request("/v1/weather-map/2026122512-024/wind")).status).toBe(503);
  });
});
