// Swiss and Austrian rain in the radar frames (apps/places/src/radar): MeteoSwiss's radar
// composite and GeoSphere's nowcast, drawn into DWD's images in DWD's colours.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  AUSTRIA,
  buildLookup,
  composite,
  ELSEWHERE,
  type Lookup,
  paintRain,
  SWISS,
} from "../src/radar/composite.ts";
import { ForeignRadar } from "../src/radar/foreign.ts";
import {
  NOWCAST_COLS,
  NOWCAST_ROWS,
  nowcastCell,
  nowcastUrl,
  parseNowcast,
  parseNowcastRef,
} from "../src/radar/geosphere.ts";
import { parseRzc, RZC_COLS, rzcCell, rzcUrl } from "../src/radar/meteoswiss.ts";
import { decodePng, encodePng, type Rgba } from "../src/radar/png.ts";
import { wgs84ToAustriaLambert, wgs84ToLv95 } from "../src/radar/projections.ts";

// hand-made in the structure of the real files (fixtures/radar/make.py)
const read = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "radar", name)));

describe("PNG", () => {
  it("decodes what it encodes", () => {
    const img: Rgba = { width: 3, height: 2, data: new Uint8Array(24).map((_, i) => i * 10) };
    expect(decodePng(encodePng(img))).toEqual(img);
  });

  it("decodes RGB and palette images, and rows with a filter", () => {
    const png = (type: number, raw: number[], extra: Buffer[] = []) => {
      const chunk = (kind: string, body: Buffer) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(body.length);
        head.write(kind, 4, "ascii");
        return Buffer.concat([head, body, Buffer.alloc(4)]); // the decoder doesn't check CRCs
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(2, 0);
      ihdr.writeUInt32BE(1, 4);
      ihdr.set([8, type, 0, 0, 0], 8);
      return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", ihdr),
        ...extra,
        chunk("IDAT", deflateSync(Buffer.from(raw))),
        chunk("IEND", Buffer.alloc(0)),
      ]);
    };
    // RGB, filter 1 (Sub): the second pixel is the first plus (1, 2, 3)
    expect([...decodePng(png(2, [1, 10, 20, 30, 1, 2, 3])).data]).toEqual([
      10, 20, 30, 255, 11, 22, 33, 255,
    ]);
    // a palette with transparency for its first colour
    const plte = Buffer.concat([
      Buffer.from([0, 0, 0, 6]),
      Buffer.from("PLTE"),
      Buffer.from([1, 2, 3, 4, 5, 6]),
      Buffer.alloc(4),
    ]);
    const trns = Buffer.concat([
      Buffer.from([0, 0, 0, 1]),
      Buffer.from("tRNS"),
      Buffer.from([0]),
      Buffer.alloc(4),
    ]);
    expect([...decodePng(png(3, [0, 0, 1], [plte, trns])).data]).toEqual([
      1, 2, 3, 0, 4, 5, 6, 255,
    ]);
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow(/not a PNG/);
  });
});

describe("projections", () => {
  it("converts swisstopo's worked example to LV95", () => {
    // "Approximate formulas …" (swisstopo): 46°02'38.87" N, 8°43'49.79" E → E 2,699,999.76,
    // N 1,099,999.97 (the formulas are good to about a metre)
    const [e, n] = wgs84ToLv95(8 + 43 / 60 + 49.79 / 3600, 46 + 2 / 60 + 38.87 / 3600);
    expect(Math.abs(e - 2_699_999.76)).toBeLessThan(1);
    expect(Math.abs(n - 1_099_999.97)).toBeLessThan(1);
  });

  it("matches the cell centres of GeoSphere's nowcast grid in Austria Lambert", () => {
    // [lon, lat] of a cell from the file's own lat/lon arrays, [x, y] its centre (2026-12-11)
    for (const [lon, lat, x, y] of [
      [8.468643, 45.502884, 20000, 190000],
      [12.933948, 47.543766, 370000, 405000],
      [17.74227, 49.396671, 720000, 620000],
      [15.162918, 46.674908, 540000, 310000],
      [9.55993, 48.247894, 120000, 490000],
    ] as const) {
      const [ax, ay] = wgs84ToAustriaLambert(lon, lat);
      // a cell is 1 km: well inside it
      expect(Math.abs(ax - x)).toBeLessThan(150);
      expect(Math.abs(ay - y)).toBeLessThan(150);
      expect(nowcastCell(ax, ay)).toBe(((y - 190000) / 1000) * NOWCAST_COLS + (x - 20000) / 1000);
    }
  });
});

describe("MeteoSwiss radar composite (RZC)", () => {
  it("names the file of a time", () => {
    // as data.geo.admin.ch names them: year, day of the year, hour and minute
    expect(rzcUrl(Date.UTC(2026, 11, 11, 17, 0))).toBe(
      "https://data.geo.admin.ch/ch.meteoschweiz.ogd-radar-precip/20261211-ch/rzc263451700vl.001.h5",
    );
    expect(rzcUrl(Date.UTC(2027, 0, 2, 3, 5))).toMatch(/20270102-ch\/rzc270020305vl\.001\.h5$/);
  });

  it("reads the rain rate per cell, none where nothing was measured", () => {
    const grid = parseRzc(read("rzc.h5"));
    const bern = rzcCell(2_600_500, 1_189_500);
    expect(bern).toBe(290 * RZC_COLS + 345);
    expect(grid[bern]).toBe(5);
    expect(grid[rzcCell(2_300_000, 1_300_000)]).toBe(0);
    expect(grid[0]).toBeNaN();
    expect(rzcCell(2_000_000, 1_200_000)).toBe(-1);
  });
});

describe("GeoSphere nowcast", () => {
  it("reads one step of an older run, and all steps of the newest", () => {
    const step = parseNowcast(read("nowcast-step.nc"));
    // 0.50 mm in 15 minutes: 2 mm/h; a file of one step counts in days
    expect([...step.keys()]).toEqual([Date.UTC(2026, 11, 11, 17, 0)]);
    const grid = step.get(Date.UTC(2026, 11, 11, 17, 0)) as Float32Array;
    const cell = nowcastCell(330_000, 300_000);
    expect(grid[cell]).toBeCloseTo(2);
    expect(grid[nowcastCell(20_000, 190_000)]).toBeNaN(); // missing_value
    expect(grid[nowcastCell(600_000, 600_000)]).toBe(0);
    const run = parseNowcast(read("nowcast-run.nc"));
    expect([...run.keys()]).toEqual([
      Date.UTC(2026, 11, 11, 17, 15),
      Date.UTC(2026, 11, 11, 17, 30),
    ]);
    expect(run.get(Date.UTC(2026, 11, 11, 17, 30))?.[cell]).toBeCloseTo(4);
    expect(grid.length).toBe(NOWCAST_ROWS * NOWCAST_COLS);
  });

  it("asks for a run or one step of it", () => {
    // without a start the API leaves out the steps already past: always a range
    const run = new URL(
      nowcastUrl(0, Date.UTC(2026, 11, 11, 17, 15), Date.UTC(2026, 11, 11, 20, 15)),
    );
    expect(run.searchParams.get("forecast_offset")).toBe("0");
    expect(run.searchParams.get("start")).toBe("2026-12-11T17:15");
    expect(run.searchParams.get("end")).toBe("2026-12-11T20:15");
    const url = new URL(nowcastUrl(2, Date.UTC(2026, 11, 11, 17, 0)));
    expect(url.searchParams.get("start")).toBe("2026-12-11T17:00");
    expect(url.searchParams.get("end")).toBe("2026-12-11T17:00");
    expect(url.searchParams.get("forecast_offset")).toBe("2");
    expect(parseNowcastRef({ last_forecast_reftime: "2026-12-11T17:00+00:00" })).toBe(
      Date.UTC(2026, 11, 11, 17, 0),
    );
    expect(parseNowcastRef({})).toBeUndefined();
  });
});

describe("composite", () => {
  const GREY = [126, 126, 126, 77];
  const RAIN = [0x33, 0xff, 0xff, 255]; // DWD's colour from 0.1 mm/h
  const frame = (pixels: number[][]): Rgba => ({
    width: pixels.length,
    height: 1,
    data: Uint8Array.from(pixels.flat()),
  });
  const lookup = (country: number[], ch: number[], at: number[]): Lookup => ({
    width: country.length,
    height: 1,
    country: Uint8Array.from(country),
    ch: Int32Array.from(ch),
    at: Int32Array.from(at),
  });

  it("paints DWD's colours, nothing below 0.1 mm/h", () => {
    const out = new Uint8Array(8).fill(9);
    paintRain(out, 0, 0.05);
    paintRain(out, 4, 6);
    expect([...out]).toEqual([0, 0, 0, 0, 0xff, 0xff, 0x01, 255]);
  });

  it("uses MeteoSwiss in Switzerland, GeoSphere in Austria, and either only where DWD has no data elsewhere", () => {
    const img = frame([RAIN, RAIN, RAIN, GREY, RAIN, GREY]);
    const changed = composite(
      img,
      lookup(
        [SWISS, SWISS, AUSTRIA, ELSEWHERE, ELSEWHERE, ELSEWHERE],
        [0, 1, 0, 0, 0, -1],
        [0, 0, 1, 1, 1, -1],
      ),
      { ch: Float32Array.from([0, Number.NaN]), at: Float32Array.from([6, 0]) },
    );
    expect([...img.data]).toEqual([
      // Switzerland: MeteoSwiss's 0 mm/h (dry, transparent) over DWD's rain
      ...[0, 0, 0, 0],
      // Switzerland where MeteoSwiss has no value: GeoSphere's 6 mm/h
      ...[0xff, 0xff, 0x01, 255],
      // Austria: GeoSphere's 0
      ...[0, 0, 0, 0],
      // elsewhere, DWD grey: MeteoSwiss's 0
      ...[0, 0, 0, 0],
      // elsewhere with DWD data: DWD's
      ...RAIN,
      // outside both grids: as it was
      ...GREY,
    ]);
    expect(changed).toBe(4);
  });

  it("finds a Bern pixel's cells and country", () => {
    // a 40 × 40 image over Switzerland, its outline a box around Bern
    const l = buildLookup(40, 40, [7, 46.5, 8, 47.3], {
      CH: [
        [
          [7.2, 46.8],
          [7.7, 46.8],
          [7.7, 47.1],
          [7.2, 47.1],
          [7.2, 46.8],
        ],
      ],
    });
    // the pixel nearest 7.44° E, 46.95° N
    const x = Math.floor((7.44 - 7) / (1 / 40));
    const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    const y = Math.floor(((merc(47.3) - merc(46.95)) / (merc(47.3) - merc(46.5))) * 40);
    const i = y * 40 + x;
    expect(l.country[i]).toBe(SWISS);
    expect(l.country[0]).toBe(ELSEWHERE);
    const [e, n] = wgs84ToLv95(7 + (x + 0.5) / 40, 46.95);
    expect(Math.abs((l.ch[i] as number) - rzcCell(e, n))).toBeLessThanOrEqual(RZC_COLS); // ±1 row
    expect(l.at[i]).toBe(-1); // west of the Austrian grid's 8° E
  });
});

describe("ForeignRadar", () => {
  const files = { rzc: read("rzc.h5"), step: read("nowcast-step.nc"), run: read("nowcast-run.nc") };

  function fake(newest: string, fail: { rzc?: boolean; geo?: boolean } = {}) {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata")) return Response.json({ last_forecast_reftime: newest });
      if (url.includes("meteoschweiz"))
        return fail.rzc ? new Response("", { status: 503 }) : new Response(files.rzc);
      if (fail.geo) return new Response("", { status: 503 });
      return new Response(url.includes("forecast_offset=0") ? files.run : files.step);
    }) as unknown as typeof fetch;
    return { urls, radar: new ForeignRadar("test", fetchImpl) };
  }

  it("gives a measured frame both layers, each file once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { urls, radar } = fake("2026-12-11T17:15+00:00");
    // 17:00: a past frame, the analysis of the run of 17:00 (offset 1, one step)
    const a = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(a.complete).toBe(true);
    expect(a.ch?.[rzcCell(2_600_500, 1_189_500)]).toBe(5);
    expect(a.at?.[nowcastCell(330_000, 300_000)]).toBeCloseTo(2);
    expect(
      urls.filter((u) =>
        u.includes("forecast_offset=1&start=2026-12-11T17%3A00&end=2026-12-11T17%3A00"),
      ),
    ).toHaveLength(1);
    // the same frame again: from memory
    const n = urls.length;
    await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(urls.length).toBe(n);
    vi.restoreAllMocks();
  });

  it("takes MeteoSwiss's file 5 minutes before or after when the frame's is missing", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:15+00:00" });
      // the composite has gaps: 17:00 and 16:55 missing (403 from the storage), 17:05 there
      if (url.includes("meteoschweiz"))
        return /rzc26345(1700|1655)/.test(url)
          ? new Response("", { status: 403 })
          : new Response(files.rzc);
      return new Response(files.step);
    }) as unknown as typeof fetch;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await new ForeignRadar("test", fetchImpl).layers(
      Date.UTC(2026, 11, 11, 17, 0),
      false,
    );
    expect(a.complete).toBe(true);
    expect(a.ch?.[rzcCell(2_600_500, 1_189_500)]).toBe(5);
    expect(
      urls.filter((u) => u.includes("meteoschweiz")).map((u) => /rzc(\d{9})/.exec(u)?.[1]),
    ).toEqual(["263451700", "263451655", "263451705"]);
    // a gap is no failure worth a warning
    expect(warn).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("gives a forecast frame the newest run's step, and no MeteoSwiss", async () => {
    const { urls, radar } = fake("2026-12-11T17:15+00:00");
    const f = await radar.layers(Date.UTC(2026, 11, 11, 17, 30), true);
    expect(f).toMatchObject({ complete: true });
    expect(f.ch).toBeUndefined();
    expect(f.at?.[nowcastCell(330_000, 300_000)]).toBeCloseTo(4);
    expect(urls.some((u) => u.includes("meteoschweiz"))).toBe(false);
    expect(
      urls.filter((u) =>
        u.includes("forecast_offset=0&start=2026-12-11T17%3A15&end=2026-12-11T20%3A15"),
      ),
    ).toHaveLength(1);
  });

  it("is complete without GeoSphere for a frame older than its runs, incomplete after a failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // 17:00 needs the run of 17:00, six before the newest (18:30): the API keeps five before it
    const old = await fake("2026-12-11T18:30+00:00").radar.layers(
      Date.UTC(2026, 11, 11, 17, 0),
      false,
    );
    expect(old.complete).toBe(true);
    expect(old.at).toBeUndefined();
    const { urls, radar } = fake("2026-12-11T17:15+00:00", { rzc: true, geo: true });
    const down = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(down).toEqual({ complete: false });
    // not asked again within two minutes
    const n = urls.length;
    await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(urls.length).toBe(n);
    vi.restoreAllMocks();
  });
});
