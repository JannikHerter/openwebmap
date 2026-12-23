// Swiss and Austrian rain in the radar frames (apps/places/src/radar): MeteoSwiss's radar
// composite and GeoSphere's nowcast, drawn into DWD's images in DWD's colours.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Rgba } from "../src/png.ts";
import {
  AUSTRIA,
  BEYOND,
  buildLookup,
  composite,
  ELSEWHERE,
  type Lookup,
  paintRain,
  rainClass,
  rainClasses,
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
import { wgs84ToAustriaLambert, wgs84ToLv95 } from "../src/radar/projections.ts";

/**
 * Each fixture is parsed once: a file has up to a million cells, 0.05–0.3 s of CPU time in
 * jsfive, and most tests here read the same few. (Nothing writes to a parsed grid.)
 */
const once = vi.hoisted(() => <T>(parse: (file: Uint8Array) => T) => {
  const parsed = new Map<string, T>();
  return (file: Uint8Array): T => {
    const key = Buffer.from(file).toString("latin1");
    const grid = parsed.get(key) ?? parse(file);
    parsed.set(key, grid);
    return grid;
  };
});
vi.mock(import("../src/radar/meteoswiss.ts"), async (original) => {
  const module = await original();
  return { ...module, parseRzc: once(module.parseRzc) };
});
vi.mock(import("../src/radar/geosphere.ts"), async (original) => {
  const module = await original();
  return { ...module, parseNowcast: once(module.parseNowcast) };
});
/** For the tests that parse a file first: on a busy machine that takes seconds. */
const PARSES = { timeout: 60_000 };

// hand-made in the structure of the real files (fixtures/radar/make.py)
const read = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "radar", name)));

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
      // the file's coordinates have 6 decimals (~0.1 m)
      expect(Math.abs(ax - x)).toBeLessThan(1);
      expect(Math.abs(ay - y)).toBeLessThan(1);
      expect(nowcastCell(ax, ay)).toBe(((y - 190000) / 1000) * NOWCAST_COLS + (x - 20000) / 1000);
    }
  });
});

describe("MeteoSwiss radar composite (RZC)", PARSES, () => {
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

describe("GeoSphere nowcast", PARSES, () => {
  it("reads one step of an older run, and all steps of the newest", () => {
    const step = parseNowcast(read("nowcast-step.nc"));
    // 0.50 mm in 15 minutes: 2 mm/h; a file of one step counts in days
    expect([...step.keys()]).toEqual([Date.UTC(2026, 11, 11, 17, 0)]);
    const grid = step.get(Date.UTC(2026, 11, 11, 17, 0))?.rain as Float32Array;
    // the run each step is from, by its leadtime: an analysis, then the run's forecast
    expect(step.get(Date.UTC(2026, 11, 11, 17, 0))?.run).toBe(Date.UTC(2026, 11, 11, 17, 0));
    const cell = nowcastCell(330_000, 300_000);
    expect(grid[cell]).toBeCloseTo(2);
    expect(grid[nowcastCell(20_000, 190_000)]).toBeNaN(); // missing_value
    expect(grid[nowcastCell(600_000, 600_000)]).toBe(0);
    const run = parseNowcast(read("nowcast-run.nc"));
    expect([...run.keys()]).toEqual([
      Date.UTC(2026, 11, 11, 17, 15),
      Date.UTC(2026, 11, 11, 17, 30),
    ]);
    expect(run.get(Date.UTC(2026, 11, 11, 17, 30))?.rain[cell]).toBeCloseTo(4);
    expect([...run.values()].map((s) => s.run)).toEqual([
      Date.UTC(2026, 11, 11, 17, 15),
      Date.UTC(2026, 11, 11, 17, 15),
    ]);
    expect(parseNowcast(read("nowcast-lead.nc")).get(Date.UTC(2026, 11, 11, 17, 0))?.run).toBe(
      Date.UTC(2026, 11, 11, 16, 45),
    );
    expect(grid.length).toBe(NOWCAST_ROWS * NOWCAST_COLS);
    // a run the API doesn't have yet: no steps
    expect(parseNowcast(read("nowcast-empty.nc")).size).toBe(0);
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
    first: 0,
  });

  it("paints DWD's colours, nothing below 0.1 mm/h", () => {
    const out = new Uint8Array(8).fill(9);
    paintRain(out, 0, 0.05);
    paintRain(out, 4, 6);
    expect([...out]).toEqual([0, 0, 0, 0, 0xff, 0xff, 0x01, 255]);
  });

  it("uses MeteoSwiss in Switzerland, GeoSphere in Austria, and either only where DWD has no data elsewhere", () => {
    const LINE = [204, 47, 206, 136]; // DWD's magenta coverage line, antialiased
    const PURPLE = [0xcc, 0x00, 0x98, 255]; // DWD's colour from 75 mm/h
    const img = frame([RAIN, RAIN, RAIN, GREY, RAIN, GREY, LINE, PURPLE]);
    const changed = composite(
      img,
      lookup(
        [SWISS, SWISS, AUSTRIA, ELSEWHERE, ELSEWHERE, ELSEWHERE, ELSEWHERE, ELSEWHERE],
        [0, 1, 0, 0, 0, -1, 0, 0],
        [0, 0, 1, 1, 1, -1, 1, 1],
      ),
      {
        ch: rainClasses(Float32Array.from([0, Number.NaN])),
        at: rainClasses(Float32Array.from([6, 0])),
      },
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
      // DWD's coverage line is no data either; its heavy rain is
      ...[0, 0, 0, 0],
      ...PURPLE,
    ]);
    expect(changed).toBe(5);
  });

  it("draws GeoSphere's forecast into a measured frame only where DWD has no data", () => {
    const img = frame([RAIN, GREY, RAIN]);
    composite(img, lookup([AUSTRIA, AUSTRIA, SWISS], [-1, -1, 0], [0, 0, 0]), {
      ch: rainClasses(Float32Array.from([Number.NaN])),
      at: rainClasses(Float32Array.from([6])),
      atGapsOnly: true,
    });
    expect([...img.data]).toEqual([...RAIN, ...[0xff, 0xff, 0x01, 255], ...RAIN]);
  });

  it("counts a pixel to a country when its centre is inside the outline", () => {
    // 10 × 10 pixels of 1° at the equator (Mercator rows ≈ degrees): centres at x + 0.5
    const l = buildLookup(10, 10, [0, -5, 10, 5], {
      AT: [
        [
          [2, -4],
          [5, -4],
          [5, 4],
          [2, 4],
          [2, -4],
        ],
      ],
    });
    const row = [...l.country.subarray(50, 60)];
    expect(row.map((c) => c % BEYOND)).toEqual([0, 0, AUSTRIA, AUSTRIA, AUSTRIA, 0, 0, 0, 0, 0]);
    // the equator is far outside DWD's grid
    expect(row.every((c) => c >= BEYOND)).toBe(true);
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
    const cell = l.ch[i - l.first] as number;
    expect(Math.abs(cell - rzcCell(e, n))).toBeLessThanOrEqual(RZC_COLS); // ±1 row
    expect(l.at[i - l.first]).toBe(-1); // west of the Austrian grid's 8° E
  });
});

describe("ForeignRadar", PARSES, () => {
  const files = {
    rzc: read("rzc.h5"),
    step: read("nowcast-step.nc"),
    run: read("nowcast-run.nc"),
    lead: read("nowcast-lead.nc"),
  };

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
    expect(a.ch?.[rzcCell(2_600_500, 1_189_500)]).toBe(rainClass(5));
    expect(a.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(2));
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
    expect(a.ch?.[rzcCell(2_600_500, 1_189_500)]).toBe(rainClass(5));
    expect(
      urls.filter((u) => u.includes("meteoschweiz")).map((u) => /rzc(\d{9})/.exec(u)?.[1]),
    ).toEqual(["263451700", "263451655", "263451705"]);
    // a gap is no failure worth a warning
    expect(warn).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("gives a measured frame newer than GeoSphere's newest run its forecast only for DWD's gaps", async () => {
    const { radar } = fake("2026-12-11T17:15+00:00");
    // 17:20: measured by DWD; GeoSphere's analysis of 17:30 isn't out yet, the run of 17:15
    // has a forecast for 17:30
    const m = await radar.layers(Date.UTC(2026, 11, 11, 17, 20), false);
    expect(m.complete).toBe(false);
    expect(m.atGapsOnly).toBe(true);
    expect(m.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(4));
    expect(m.ch).toBeDefined();
    // once it's a forecast frame, the same step counts in full
    const f = await radar.layers(Date.UTC(2026, 11, 11, 17, 30), true);
    expect(f).toMatchObject({ complete: true });
    expect(f.atGapsOnly).toBeUndefined();
  });

  it("asks for the run again when the API's runs moved on since the metadata was read", async () => {
    const urls: string[] = [];
    let newest = "2026-12-11T17:00+00:00";
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata")) return Response.json({ last_forecast_reftime: newest });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      // offset 0 is the run of 17:15 now (its steps from 17:15), offset 1 the run of 17:00
      return new Response(url.includes("forecast_offset=1") ? files.step : files.run);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    await radar.layers(Date.UTC(2026, 11, 11, 17, 15), true);
    newest = "2026-12-11T17:15+00:00";
    // the metadata read a minute ago still says 17:00: "offset 0 from 17:00" has no 17:00
    const a = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(a.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(2));
    expect(urls.filter((u) => u.endsWith("/metadata"))).toHaveLength(2);
    expect(urls.filter((u) => u.includes("forecast_offset=1"))).toHaveLength(1);
  });

  it("reads the metadata once more when the newest run answers without steps", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:30+00:00" });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      return new Response(read("nowcast-empty.nc"));
    }) as unknown as typeof fetch;
    const f = await new ForeignRadar("test", fetchImpl).layers(
      Date.UTC(2026, 11, 11, 17, 30),
      true,
    );
    expect(f.at).toBeUndefined();
    expect(urls.filter((u) => u.endsWith("/metadata"))).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no step for/));
    vi.restoreAllMocks();
  });

  it("keeps a newer run's step when an older run's answer comes later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 40));
    let newest = "2026-12-11T17:15+00:00";
    const fetchImpl = (async (url: string) => {
      if (url.endsWith("/metadata")) return Response.json({ last_forecast_reftime: newest });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      // the run of 17:15 from its analysis, or the run of 17:00 from its own
      return new Response(
        read(url.includes("start=2026-12-11T17%3A00") ? "nowcast-old.nc" : "nowcast-run.nc"),
      );
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    const cell = nowcastCell(330_000, 300_000);
    expect((await radar.layers(Date.UTC(2026, 11, 11, 17, 30), true)).at?.[cell]).toBe(
      rainClass(4),
    );
    // metadata that names the run of 17:00 as the newest (read by a slower server, say): its
    // answer has 17:15 and 17:30 too, of the older run
    newest = "2026-12-11T17:00+00:00";
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 46));
    expect(rainClass(2)).not.toBe(rainClass(4));
    expect((await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false)).at?.[cell]).toBe(
      rainClass(2),
    );
    expect((await radar.layers(Date.UTC(2026, 11, 11, 17, 30), true)).at?.[cell]).toBe(
      rainClass(4),
    );
    vi.useRealTimers();
  });

  it("takes a step that isn't the run's analysis (a run the API skipped) only for DWD's gaps", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = (async (url: string) => {
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:15+00:00" });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      // offset 1 should be the run of 17:00, but its leadtime says 16:45's
      return new Response(url.includes("forecast_offset=0") ? files.run : files.lead);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    const a = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(a.atGapsOnly).toBe(true);
    expect(a.complete).toBe(false);
    expect(a.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(3));
    vi.restoreAllMocks();
  });

  it("gives each source its own deadline, and says when the late one came", async () => {
    let release: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl = (async (url: string) => {
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:15+00:00" });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      await slow; // GeoSphere's first answer for a run: 20–47 s
      return new Response(url.includes("forecast_offset=0") ? files.run : files.step);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    const t = Date.UTC(2026, 11, 11, 17, 0);
    const a = await radar.layers(t, false, Date.now() + 50);
    expect(a.ch?.[rzcCell(2_600_500, 1_189_500)]).toBe(rainClass(5));
    expect(a.at).toBeUndefined();
    expect(a.complete).toBe(false);
    release?.();
    expect(await Promise.all(a.late ?? [])).toEqual([true]);
    // asked again (the frame made again): both from memory, complete
    const b = await radar.layers(t, false, Date.now() + 50);
    expect(b.complete).toBe(true);
    expect(b.late).toBeUndefined();
  });

  it("doesn't take a neighbour's MeteoSwiss file for good when the frame's own failed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 23));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = (async (url: string) => {
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:00+00:00" });
      // 17:00 fails (an error, not a gap), 16:55 is there
      if (url.includes("meteoschweiz"))
        return url.includes("rzc263451700")
          ? new Response("", { status: 503 })
          : new Response(files.rzc);
      return new Response(files.step);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    const a = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(a.ch).toBeDefined();
    expect(a.complete).toBe(false);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("takes a run's offset from the API's list of runs, none for a run it skipped", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      // 17:00 skipped
      if (url.endsWith("/metadata"))
        return Response.json({
          last_forecast_reftime: "2026-12-11T17:15+00:00",
          available_forecast_reftimes: [
            "2026-12-11T17:15+00:00",
            "2026-12-11T16:45+00:00",
            "2026-12-11T16:30+00:00",
          ],
        });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      return new Response(files.step);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    // no analysis for 17:00, and there won't be one: complete without GeoSphere
    const skipped = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(skipped.at).toBeUndefined();
    expect(skipped.complete).toBe(true);
    expect(urls.some((u) => u.includes("forecast_offset"))).toBe(false);
    // 16:45 is the list's second: offset 1, not 2
    await radar.layers(Date.UTC(2026, 11, 11, 16, 45), false);
    expect(urls.some((u) => u.includes("forecast_offset=1&start=2026-12-11T16%3A45"))).toBe(true);
    vi.restoreAllMocks();
  });

  it("doesn't ask for the metadata again when the run's answer holds earlier steps", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { urls, radar } = fake("2026-12-11T17:15+00:00");
    // the run of 17:15 has 17:15 and 17:30, not 17:45: a newer run wouldn't change that
    const f = await radar.layers(Date.UTC(2026, 11, 11, 17, 45), true);
    expect(f).toEqual({ complete: false });
    expect(urls.filter((u) => u.endsWith("/metadata"))).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it("answers an analysis it has without the metadata", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 20));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let metaDown = false;
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata"))
        return metaDown
          ? new Response("", { status: 503 })
          : Response.json({ last_forecast_reftime: "2026-12-11T17:15+00:00" });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      return new Response(url.includes("forecast_offset=0") ? files.run : files.step);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    // 10 minutes on the metadata has expired and its API is down: the analysis never changes
    metaDown = true;
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 30));
    const again = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(again.complete).toBe(true);
    expect(again.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(2));
    expect(urls.filter((u) => u.endsWith("/metadata"))).toHaveLength(1);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("makes a frame again while MeteoSwiss's own file may still come, not once it's overdue", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 3));
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:00+00:00" });
      // 17:00 not published yet, 16:55 there
      if (url.includes("meteoschweiz"))
        return url.includes("rzc263451700")
          ? new Response("", { status: 403 })
          : new Response(files.rzc);
      return new Response(files.step);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    const early = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(early.ch).toBeDefined();
    expect(early.complete).toBe(false);
    // 20 minutes on, 17:00 is still missing: a gap, the neighbour is final
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 23));
    const late = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(late.complete).toBe(true);
    expect(urls.filter((u) => u.includes("rzc263451700"))).toHaveLength(2);
    vi.useRealTimers();
  });

  it("asks GeoSphere again 2 minutes after a failure, and drops all grids on clear()", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 18, 0));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let down = true;
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:15+00:00" });
      if (url.includes("meteoschweiz")) return new Response(files.rzc);
      return down ? new Response("", { status: 503 }) : new Response(files.step);
    }) as unknown as typeof fetch;
    const radar = new ForeignRadar("test", fetchImpl);
    const at = () => urls.filter((u) => u.includes("forecast_offset")).length;
    expect((await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false)).at).toBeUndefined();
    down = false;
    await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(at()).toBe(1);
    vi.setSystemTime(Date.UTC(2026, 11, 11, 18, 2, 1));
    const again = await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(again.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(2));
    expect(at()).toBe(2);
    // from memory now; after clear() asked again
    await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(at()).toBe(2);
    radar.clear();
    await radar.layers(Date.UTC(2026, 11, 11, 17, 0), false);
    expect(at()).toBe(3);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("gives a forecast frame the newest run's step, and no MeteoSwiss", async () => {
    const { urls, radar } = fake("2026-12-11T17:15+00:00");
    const f = await radar.layers(Date.UTC(2026, 11, 11, 17, 30), true);
    expect(f).toMatchObject({ complete: true });
    expect(f.ch).toBeUndefined();
    expect(f.at?.[nowcastCell(330_000, 300_000)]).toBe(rainClass(4));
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
