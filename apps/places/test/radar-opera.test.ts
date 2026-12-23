// Europe's rain around and between the national products (apps/places/src/radar): EUMETNET
// OPERA's composite, in DWD's frames where nobody else measures and in the image around them.
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePng, encodeIndexedAlphaPng, encodePng } from "../src/png.ts";
import { type Area, aroundArea, DWD_AREA, mercator } from "../src/radar/area.ts";
import {
  BEYOND,
  buildLookup,
  composite,
  ELSEWHERE,
  type ForeignLayers,
  GREY_INDEX,
  type Lookup,
  NO_VALUE,
  RAIN_PALETTE,
  rainClass,
  SWISS,
} from "../src/radar/composite.ts";
import {
  OPERA_COLS,
  OPERA_ROWS,
  OperaRadar,
  operaUrl,
  parseOpera,
  sampleOpera,
  wgs84ToOpera,
} from "../src/radar/opera.ts";
import { parseTiff } from "../src/radar/tiff.ts";
import { RadarService } from "../src/radar.ts";
import { createApp } from "../src/server.ts";

// whole composites and frames, of 4 and 1.4 million cells: seconds on a busy machine
vi.setConfig({ testTimeout: 60_000 });

const NO_DATA = -9_999_000;
const TILE = 512;

/**
 * A composite in the structure of the real files (`tiffinfo` of 2026-12-23's): 1900 × 2200 cells
 * in deflated tiles of 512 × 512, the rate and a quality value as float32 next to each other.
 * `tiles`: what the tiles hold that aren't "no data" everywhere; null: a tile left out.
 */
function operaTiff(
  tiles: Record<number, ((col: number, row: number) => number) | null> = {},
  { cols = OPERA_COLS, lat0 = 55, predictor = 1 } = {},
): Uint8Array {
  const across = Math.ceil(cols / TILE);
  const count = across * Math.ceil(OPERA_ROWS / TILE);
  const packed = (rate: (col: number, row: number) => number, i = 0) => {
    const v = new Float32Array(TILE * TILE * 2);
    const [x0, y0] = [(i % across) * TILE, Math.floor(i / across) * TILE];
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) v[(y * TILE + x) * 2] = rate(x0 + x, y0 + y);
    return deflateSync(Buffer.from(v.buffer), { level: 1 });
  };
  const parts: Buffer[] = [Buffer.alloc(8)];
  let end = 8;
  const add = (b: Buffer) => {
    const at = end;
    parts.push(b);
    end += b.length;
    return at;
  };
  const empty = packed(() => NO_DATA);
  const emptyAt = add(empty);
  const offsets: number[] = [];
  const counts: number[] = [];
  for (let i = 0; i < count; i++) {
    const rate = tiles[i];
    const body = rate ? packed(rate, i) : empty;
    offsets.push(rate === null ? 0 : rate ? add(body) : emptyAt);
    counts.push(rate === null ? 0 : body.length);
  }
  const doubles = (v: number[]) => Buffer.from(Float64Array.from(v).buffer);
  const longs = (v: number[]) => Buffer.from(Uint32Array.from(v).buffer);
  const shorts = (v: number[]) => Buffer.from(Uint16Array.from(v).buffer);
  const none = Buffer.from(`${NO_DATA}\0`, "latin1");
  const tags: Array<[tag: number, type: number, count: number, data: Buffer]> = [
    [256, 4, 1, longs([cols])],
    [257, 4, 1, longs([OPERA_ROWS])],
    [258, 3, 2, shorts([32, 32])],
    [259, 3, 1, shorts([8, 0])],
    [277, 3, 1, shorts([2, 0])],
    [284, 3, 1, shorts([1, 0])],
    [317, 3, 1, shorts([predictor, 0])],
    [322, 3, 1, shorts([TILE, 0])],
    [323, 3, 1, shorts([TILE, 0])],
    [324, 4, count, longs(offsets)],
    [325, 4, count, longs(counts)],
    [339, 3, 2, shorts([3, 3])],
    [33550, 12, 3, doubles([2000, 2000, 0])],
    [33922, 12, 6, doubles([0, 0, 0, 0, 0, 0])],
    [34736, 12, 4, doubles([lat0, 10, 1_950_000, -2_100_000])],
    [42113, 2, none.length, none],
  ];
  const entries = tags.map(([tag, type, n, data]) => {
    const e = Buffer.alloc(12);
    e.writeUInt16LE(tag, 0);
    e.writeUInt16LE(type, 2);
    e.writeUInt32LE(n, 4);
    if (data.length <= 4) data.copy(e, 8);
    else e.writeUInt32LE(add(data), 8);
    return e;
  });
  const head = Buffer.alloc(2);
  head.writeUInt16LE(entries.length, 0);
  const dir = add(Buffer.concat([head, ...entries, Buffer.alloc(4)]));
  const file = Buffer.concat(parts);
  file.write("II", 0, "latin1");
  file.writeUInt16LE(42, 2);
  file.writeUInt32LE(dir, 4);
  return new Uint8Array(file);
}

describe("OPERA's files", () => {
  it("are named by their time", () => {
    expect(operaUrl(Date.UTC(2026, 0, 2, 3, 45))).toBe(
      "https://s3.r1.cloud.eumetsat.int/openradar-24h/2026/01/02/OPERA/COMP/OPERA@20260102T0345@0@RATE.tiff",
    );
  });

  it("tell no data from dry", async () => {
    // tile 5: columns 512–1023, rows 512–1023
    const grid = await parseOpera(
      operaTiff({
        5: (col, row) => (row > 512 ? NO_DATA : col === 512 ? Number.NaN : col === 513 ? 6 : 0.01),
        6: null,
      }),
    );
    const at = (col: number, row: number) => grid[row * OPERA_COLS + col];
    expect(at(512, 512)).toBe(0); // measured, dry
    expect(at(513, 512)).toBe(rainClass(6));
    expect(at(514, 512)).toBe(0); // below DWD's first colour
    expect(at(513, 513)).toBe(NO_VALUE);
    expect(at(1100, 600)).toBe(NO_VALUE); // the tile left out
    expect(at(0, 0)).toBe(NO_VALUE);
  });

  it("are refused when they aren't what we know", async () => {
    await expect(parseOpera(operaTiff({}, { lat0: 54 }))).rejects.toThrow(/unexpected grid/);
    await expect(parseOpera(operaTiff({}, { cols: 1800 }))).rejects.toThrow(/unexpected grid/);
    expect(() => parseTiff(operaTiff({}, { predictor: 3 }))).toThrow(/predictor/);
    expect(() => parseTiff(new Uint8Array(100))).toThrow(/not a little-endian TIFF/);
    const whole = operaTiff();
    expect(() => parseTiff(whole.subarray(0, whole.length - 40))).toThrow();
  });
});

describe("OPERA's projection", () => {
  it("puts the centre and the corners of the composite where OPERA has them", () => {
    const [col, row] = wgs84ToOpera(10, 55);
    expect(col).toBeCloseTo(975, 6);
    expect(row).toBeCloseTo(1050, 6);
    // the corners of the composite, in degrees with four decimals (~5 m)
    for (const [lon, lat, c, r] of [
      [-39.5358, 67.0228, 0, 0],
      [-10.4346, 31.7462, 0, OPERA_ROWS],
    ] as const) {
      const [x, y] = wgs84ToOpera(lon, lat);
      expect(Math.abs(x - c)).toBeLessThan(0.01);
      expect(Math.abs(y - r)).toBeLessThan(0.01);
    }
  });

  it("gives each pixel the cell its centre is in", async () => {
    // every cell another class than its neighbours
    const grid = Uint8Array.from(
      { length: OPERA_COLS * OPERA_ROWS },
      (_, i) => ((i % OPERA_COLS) + 3 * Math.floor(i / OPERA_COLS)) % 7,
    );
    // (as many pixels a degree as the image around DWD's has)
    const area: Area = { width: 175, height: 260, bounds: [-10, 57, -5, 61] };
    const out = await sampleOpera(grid, area);
    let off = 0;
    for (let y = 0; y < area.height; y++)
      for (let x = 0; x < area.width; x++) {
        const north = mercator(61) - ((y + 0.5) / area.height) * (mercator(61) - mercator(57));
        const lat = (2 * Math.atan(Math.exp((north * Math.PI) / 180)) * 180) / Math.PI - 90;
        const [c, r] = wgs84ToOpera(-10 + ((x + 0.5) / area.width) * 5, lat);
        if (out[y * area.width + x] !== grid[Math.floor(r) * OPERA_COLS + Math.floor(c)]) off++;
      }
    // (the projection is straight between points 16 pixels apart, within ~30 m of 2 km cells)
    expect(off / out.length).toBeLessThan(0.02);
    // a place far outside the grid
    const far = await sampleOpera(grid, { width: 4, height: 4, bounds: [100, 10, 110, 20] });
    expect([...far].every((c) => c === NO_VALUE)).toBe(true);
  });
});

describe("OperaRadar", () => {
  const area: Area = { width: 8, height: 8, bounds: [9.9, 54.95, 10.1, 55.05] };
  // the cell of 55° N 10° E is in tile 9 (columns 512–1023, rows 1024–1535)
  const [light, yellow] = [operaTiff({ 9: () => 1 }), operaTiff({ 9: () => 6 })];
  const wet = (rate: 1 | 6) => (rate === 1 ? light : yellow);
  const at = (h: number, m: number) => Date.UTC(2026, 11, 23, h, m);

  function store(files: Record<string, Uint8Array | number>) {
    const asked: string[] = [];
    const radar = new OperaRadar("test", (async (url: string) => {
      const stamp = /T(\d{4})@/.exec(url)?.[1] ?? "";
      asked.push(stamp);
      const file = files[stamp] ?? 404;
      return typeof file === "number"
        ? new Response("", { status: file })
        : new Response(new Uint8Array(file));
    }) as unknown as typeof fetch);
    return { asked, radar };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at(12, 20));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("downloads a composite once, for every image and request", async () => {
    const { asked, radar } = store({ "1200": wet(6), "1145": wet(1) });
    const [a, b] = await Promise.all([
      radar.picture(at(12, 0), area),
      radar.picture(at(12, 0), { ...area, width: 4 }),
    ]);
    expect(a).toEqual({ pixels: new Uint8Array(64).fill(rainClass(6)), complete: true });
    expect(b.pixels).toEqual(new Uint8Array(32).fill(rainClass(6)));
    // another one between: the first is read again from memory
    expect((await radar.picture(at(11, 45), area)).pixels?.[0]).toBe(rainClass(1));
    expect((await radar.picture(at(12, 0), area)).pixels?.[0]).toBe(rainClass(6));
    expect(asked).toEqual(["1200", "1145"]);
    radar.clear();
    await radar.picture(at(12, 0), area);
    expect(asked).toEqual(["1200", "1145", "1200"]);
  });

  it("takes the one before until the frame's own is out, never a newer one", async () => {
    const files: Record<string, Uint8Array | number> = { "1200": wet(6) };
    const { asked, radar } = store(files);
    // 12:15 can't be out at 12:20: not asked for
    const early = await radar.picture(at(12, 20), area);
    expect(early.pixels?.[0]).toBe(rainClass(6));
    expect(early.complete).toBe(false);
    expect(asked).toEqual(["1200"]);
    vi.setSystemTime(at(12, 28));
    await radar.picture(at(12, 20), area);
    expect(asked).toEqual(["1200", "1215"]);
    // missing: not asked for again for two minutes
    vi.setSystemTime(at(12, 29));
    files["1215"] = wet(1);
    expect((await radar.picture(at(12, 20), area)).complete).toBe(false);
    expect(asked).toHaveLength(2);
    vi.setSystemTime(at(12, 31));
    const own = await radar.picture(at(12, 20), area);
    expect(own).toEqual({ pixels: new Uint8Array(64).fill(rainClass(1)), complete: true });
  });

  it("stays with the one before when a composite never came, not when the store is down", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.setSystemTime(at(13, 10));
    const gap = store({ "1145": wet(6) });
    expect((await gap.radar.picture(at(12, 0), area)).complete).toBe(true);
    const down = store({ "1200": 503, "1145": wet(6) });
    const got = await down.radar.picture(at(12, 0), area);
    expect(got.pixels?.[0]).toBe(rainClass(6));
    expect(got.complete).toBe(false);
    // a file that isn't a composite counts as down too
    const broken = store({ "1200": new Uint8Array(500) });
    expect(await broken.radar.picture(at(12, 0), area)).toEqual({ complete: false });
    // older than half an hour: nothing rather than old rain
    const old = store({ "1115": wet(6) });
    expect(await old.radar.picture(at(12, 0), area)).toEqual({ complete: true });
    expect(old.asked).toEqual(["1200", "1145", "1130"]);
  });
});

describe("the image around DWD's", () => {
  const today = { west: 2.5, south: 45.7, east: 17.3, north: 55.2 };
  const steps = (v: number, zoom: number) => (v / 360) * 2 ** zoom * 8192;

  it("reaches as far around the region as it is wide and high, with DWD's area left out", () => {
    const a = aroundArea(today);
    if (!a) throw new Error("no area");
    const [w, s, e, n] = a.bounds;
    expect(w).toBeCloseTo(2.5 - 14.8, 0);
    expect(e).toBeCloseTo(17.3 + 14.8, 0);
    expect(s).toBeCloseTo(45.7 - 9.5, 0);
    expect(n).toBeCloseTo(55.2 + 9.5, 0);
    // the hole is DWD's image to within 20 m, and the outer edges are where MapLibre draws them
    const [dw, ds, de, dn] = DWD_AREA.bounds;
    const lon = (x: number) => w + (x / a.width) * (e - w);
    const y = (row: number) => mercator(n) - (row / a.height) * (mercator(n) - mercator(s));
    const step = 360 / 2 ** 4 / 8192;
    for (const [edge, dwd] of [
      [lon(a.hole.x0), dw],
      [lon(a.hole.x1), de],
      [y(a.hole.y0), mercator(dn)],
      [y(a.hole.y1), mercator(ds)],
    ] as const)
      expect(Math.abs(edge - Math.round(dwd / step) * step)).toBeLessThan(20 / 111_320);
    for (const v of [w, e, mercator(s), mercator(n)])
      expect(steps(v, 2)).toBeCloseTo(Math.round(steps(v, 2)), 5);
  });

  it("ends where OPERA does, and isn't too big for a phone", () => {
    const a = aroundArea({ west: -25, south: 34, east: 40, north: 72 });
    expect(a?.bounds.map((v) => Math.round(v))).toEqual([-30, 32, 45, 73]);
    expect(Math.max(a?.width ?? 0, a?.height ?? 0)).toBeLessThanOrEqual(2048);
  });

  it("isn't there for a region with everything around it in DWD's", () => {
    expect(aroundArea({ west: 5.7, south: 49.4, east: 6.6, north: 50.2 })).toBeUndefined();
  });
});

describe("OPERA in DWD's frame", () => {
  const GREY = [126, 126, 126, 77];
  const CLEAR = [0, 0, 0, 0];
  const RAIN = [0x33, 0xff, 0xff, 255];
  const YELLOW = [0xff, 0xff, 0x01, 255];
  const lookup = (country: number[], ch: number[]): Lookup => ({
    width: country.length,
    height: 1,
    country: Uint8Array.from(country),
    ch: Int32Array.from(ch),
    at: new Int32Array(ch.length).fill(-1),
    first: 0,
  });
  const draw = (pixels: number[][], l: Lookup, layers: ForeignLayers) => {
    const img = { width: pixels.length, height: 1, data: Uint8Array.from(pixels.flat()) };
    composite(img, l, layers);
    return Array.from({ length: pixels.length }, (_, i) => [...img.data.slice(i * 4, i * 4 + 4)]);
  };

  it("fills only what nobody else measures", () => {
    const l = lookup(
      [ELSEWHERE, ELSEWHERE, ELSEWHERE, SWISS, ELSEWHERE, BEYOND, BEYOND, BEYOND],
      [-1, -1, -1, 0, 0, -1, -1, -1],
    );
    const dwd = [RAIN, CLEAR, GREY, RAIN, GREY, CLEAR, CLEAR, CLEAR];
    const six = rainClass(6);
    const ch = Uint8Array.from([0]);
    const pixels = Uint8Array.from([six, six, six, six, six, six, 0, NO_VALUE]);
    expect(draw(dwd, l, { ch, opera: { pixels } })).toEqual([
      RAIN, // DWD's rain
      CLEAR, // DWD's dry
      YELLOW, // DWD's grey: OPERA's
      CLEAR, // Switzerland: MeteoSwiss's
      CLEAR, // DWD's grey, MeteoSwiss sees it: dry
      YELLOW, // beyond DWD's grid, OPERA's: rain,
      CLEAR, // dry,
      GREY, // and no radar at all: not dry
    ]);
    // a forecast, or no composite: grey, also beyond DWD's grid
    expect(draw(dwd, l, { opera: {} })).toEqual([RAIN, CLEAR, GREY, RAIN, GREY, GREY, GREY, GREY]);
    // for a client that doesn't credit OPERA the frame stays as it was
    expect(draw(dwd, l, {})).toEqual(dwd);
  });

  it("knows where DWD's grid ends", () => {
    const { country, width } = buildLookup(DWD_AREA.width, DWD_AREA.height, DWD_AREA.bounds, {});
    const [w, s, e, n] = DWD_AREA.bounds;
    const at = (lon: number, lat: number) => {
      const x = Math.floor(((lon - w) / (e - w)) * width);
      const down = (mercator(n) - mercator(lat)) / (mercator(n) - mercator(s));
      return country[Math.floor(down * DWD_AREA.height) * width + x];
    };
    expect(at(10, 51)).toBe(ELSEWHERE);
    expect(at(4.5, 52)).toBe(ELSEWHERE);
    // the grid's corners, in polar stereographic, are inside the image
    expect(at(1.6, 55.9)).toBe(BEYOND);
    expect(at(1.6, 46)).toBe(BEYOND);
  });

  it("writes a palette PNG with DWD's colours and its half-transparent grey", async () => {
    const body = await encodeIndexedAlphaPng(
      3,
      1,
      RAIN_PALETTE,
      Uint8Array.from([0, rainClass(6), GREY_INDEX]),
    );
    expect([...decodePng(body).data]).toEqual([...CLEAR, ...YELLOW, ...GREY]);
  });
});

describe("the radar with OPERA", () => {
  const now = Date.UTC(2026, 11, 23, 12, 20);
  const around = aroundArea({ west: 2.5, south: 45.7, east: 17.3, north: 55.2 });
  const grey = { ...DWD_AREA, data: new Uint8Array(DWD_AREA.width * DWD_AREA.height * 4) };
  for (let i = 0; i < grey.data.length; i += 4) grey.data.set([126, 126, 126, 77], i);
  const dwd = encodePng(grey);
  // rain everywhere but in the first row of tiles (Iceland to the North Cape)
  const file = operaTiff(
    Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 4, () => 6])),
  );

  function service(opera = true, place = () => around) {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      if (url.includes("GetCapabilities"))
        return new Response(
          `<Dimension name="time">2026-12-20T00:00:00.000Z/${new Date(now + 2 * 3600_000).toISOString()}/PT5M</Dimension>`,
        );
      if (url.includes("GetMap"))
        return new Response(new Uint8Array(dwd), { headers: { "content-type": "image/png" } });
      return url.includes("T1200@") ? new Response(file) : new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const radar = new RadarService(
      "test",
      fetchImpl,
      undefined,
      opera ? { radar: new OperaRadar("test", fetchImpl), around: place } : undefined,
    );
    const app = createApp({ radar } as unknown as Parameters<typeof createApp>[0]);
    const get = async (path: string) => {
      const res = await app.request(`/v1/radar/${path}`);
      const cache = res.headers.get("cache-control");
      return { status: res.status, cache, body: Buffer.from(await res.arrayBuffer()) };
    };
    /** The answer once every product is drawn in: on a busy machine the first is without. */
    const whole = async (path: string) => {
      await expect.poll(async () => (await get(path)).cache, { timeout: 50_000 }).toMatch(/=300$/);
      return get(path);
    };
    return { asked, get, whole };
  }
  /** The colour in the middle of an image, in its upper left corner, and halfway down the left. */
  const look = (body: Buffer) => {
    const { width, height, data } = decodePng(body);
    const at = (x: number, y: number) => {
      const o = (Math.floor(y) * width + Math.floor(x)) * 4;
      return [...data.slice(o, o + 4)];
    };
    const [middle, corner, left] = [at(width / 2, height / 2), at(0, 0), at(0, height / 2)];
    return { middle, corner, left, width, height };
  };
  const YELLOW = [0xff, 0xff, 0x01, 255];
  const GREY = [126, 126, 126, 77];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws it into a frame for clients that credit it, and says where the rest is", async () => {
    const { asked, get, whole } = service();
    const list = JSON.parse((await get("frames")).body.toString());
    expect(list.bounds).toEqual(DWD_AREA.bounds);
    expect(list.around).toEqual({ bounds: around?.bounds });

    const old = await get("202612231200/image?sources=meteoswiss,geosphere");
    expect(old.body.equals(dwd)).toBe(true);
    const drawn = await whole("202612231200/image?sources=meteoswiss,geosphere,opera");
    expect(look(drawn.body).middle).toEqual(YELLOW);

    const wide = await whole("202612231200/around");
    // DWD's part is left out (its own image is there), the rain off Ireland isn't, and where no
    // radar measures it is grey
    expect(look(wide.body)).toEqual({
      middle: [0, 0, 0, 0],
      corner: GREY,
      left: YELLOW,
      width: around?.width,
      height: around?.height,
    });
    expect(asked.filter((u) => u.includes("T1200@"))).toHaveLength(1);
    // 12:15's composite isn't out yet: 12:00's stands in, and is asked for again soon
    expect((await get("202612231220/around")).cache).toBe("public, max-age=15");
  });

  it("has no forecast: grey, the same image around every frame", async () => {
    const { asked, get } = service();
    const wide = await get("forecast/around");
    expect(look(wide.body)).toMatchObject({ middle: [0, 0, 0, 0], corner: GREY, left: GREY });
    expect(wide.cache).toBe("public, max-age=300");
    expect((await get("202612231300/around")).body.equals(wide.body)).toBe(true);
    const frame = await get("202612231300/image?sources=meteoswiss,geosphere,opera");
    // DWD's grid ends inside the image: grey too, not dry
    expect(look(frame.body)).toMatchObject({ middle: GREY, corner: GREY });
    expect(asked.some((u) => u.includes("OPERA@"))).toBe(false);
  });

  it("follows a region that grows while it runs, with no image of the old size", async () => {
    let place = around;
    const { get, whole } = service(true, () => place);
    await get("frames");
    expect(look((await whole("202612231200/around")).body).width).toBe(around?.width);
    place = aroundArea({ west: -9.4, south: 35.9, east: 30, north: 60 });
    expect(place?.bounds).not.toEqual(around?.bounds);
    // (the frame list is asked for again after its minute)
    vi.setSystemTime(now + 5 * 60_000);
    await expect
      .poll(async () => JSON.parse((await get("frames")).body.toString()).around, {
        timeout: 50_000,
      })
      .toEqual({ bounds: place?.bounds });
    const size = { width: place?.width, height: place?.height };
    expect(look((await whole("202612231200/around")).body)).toMatchObject(size);
    expect(look((await get("forecast/around")).body)).toMatchObject(size);
  });

  it("can be switched off", async () => {
    const { get } = service(false);
    expect(JSON.parse((await get("frames")).body.toString()).around).toBeUndefined();
    expect((await get("202612231200/around")).status).toBe(404);
    expect((await get("forecast/around")).status).toBe(404);
    const frame = await get("202612231200/image?sources=meteoswiss,geosphere,opera");
    expect(frame.body.equals(dwd)).toBe(true);
  });
});
