import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { decodePng, encodePng } from "../src/png.ts";
import { rainClass } from "../src/radar/composite.ts";
import { ForeignRadar } from "../src/radar/foreign.ts";
import { RZC_COLS, RZC_ROWS } from "../src/radar/meteoswiss.ts";
import {
  frameId,
  frameInWindow,
  frameTime,
  parseRadarEnd,
  RadarService,
  radarFrames,
  radarImageUrl,
} from "../src/radar.ts";
import { createApp } from "../src/server.ts";

const CAPS = `<Layer queryable="1"><Name>Niederschlagsradar</Name>
<Dimension name="time" default="current" units="ISO8601">2026-11-21T00:00:00.000Z/2026-11-24T17:15:00.000Z/PT5M</Dimension></Layer>`;

describe("radar frames", () => {
  it("reads the end of the time dimension", () => {
    expect(parseRadarEnd(CAPS)).toBe(Date.parse("2026-11-24T17:15:00.000Z"));
    expect(parseRadarEnd("<Layer/>")).toBeUndefined();
  });

  it("covers the last hour and the two-hour forecast on fixed quarter hours", () => {
    const r = radarFrames(Date.parse("2026-11-24T17:15:00.000Z"));
    expect(r.now).toBe("202611241515");
    expect(r.frames[0]?.time).toBe("2026-11-24T14:15:00.000Z");
    expect(r.frames.at(-1)?.time).toBe("2026-11-24T17:15:00.000Z");
    expect(r.frames).toHaveLength(13);
  });

  it("keeps frame ids when the product moves on by 5 minutes", () => {
    const a = radarFrames(Date.parse("2026-11-24T17:15:00.000Z"));
    const b = radarFrames(Date.parse("2026-11-24T17:20:00.000Z"));
    const ids = (r: typeof a) => r.frames.filter((f) => f.id !== r.now).map((f) => f.id);
    expect(ids(b).filter((id) => ids(a).includes(id)).length).toBeGreaterThanOrEqual(11);
    // the latest measurement is always there
    expect(b.now).toBe("202611241520");
    expect(b.frames.some((f) => f.id === "202611241520" && !f.forecast)).toBe(true);
  });

  it("accepts any 5-minute time in the window, nothing else", () => {
    const end = Date.parse("2026-11-24T17:20:00.000Z");
    expect(frameInWindow("202611241515", end)).toEqual({
      time: "2026-11-24T15:15:00.000Z",
      forecast: false,
    });
    expect(frameInWindow("202611241605", end)?.forecast).toBe(true);
    expect(frameInWindow("202611241517", end)).toBeUndefined();
    expect(frameInWindow("202611231500", end)).toBeUndefined();
    expect(frameInWindow("202611241730", end)).toBeUndefined();
  });

  it("frame ids round-trip", () => {
    expect(frameId("2026-11-24T15:05:00.000Z")).toBe("202611241505");
    expect(frameTime("202611241505")).toBe("2026-11-24T15:05:00.000Z");
  });

  it("asks DWD for one transparent PNG of the whole radar area at that time", () => {
    const url = new URL(radarImageUrl("2026-11-24T15:00:00.000Z"));
    expect(url.searchParams.get("TIME")).toBe("2026-11-24T15:00:00.000Z");
    expect(url.searchParams.get("CRS")).toBe("EPSG:3857");
    expect(url.searchParams.get("TRANSPARENT")).toBe("true");
    const [w, s, e, n] = (url.searchParams.get("BBOX") ?? "").split(",").map(Number);
    // the image keeps the area's aspect ratio, so the map doesn't stretch it
    const ratio = Number(url.searchParams.get("HEIGHT")) / Number(url.searchParams.get("WIDTH"));
    expect(ratio).toBeCloseTo(((n as number) - (s as number)) / ((e as number) - (w as number)), 2);
  });
});

describe("RadarService", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const end = new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 16);
  /** A frame with every product. */
  const whole = { status: "ok", partial: false };
  const fake = () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url.includes("GetCapabilities"))
        return new Response(CAPS.replace("2026-11-24T17:15", end), { status: 200 });
      return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
    }) as typeof fetch;
    return { calls, service: new RadarService("test", fetchImpl) };
  };

  it("only serves frames of the product's window and caches them", async () => {
    const { calls, service } = fake();
    const { now } = await service.frames();
    expect((await service.image(now)).status).toBe("ok");
    expect((await service.image(now)).status).toBe("ok");
    expect(calls.filter((u) => u.includes("GetMap"))).toHaveLength(1);
    expect((await service.image("199901010000")).status).toBe("unknown-frame");
  });

  it("draws the national products into DWD's image, and serves DWD's as it is when that fails", async () => {
    // DWD's frame: 60 × 40, all "no data" grey
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    let dwd: Buffer = encodePng(grey);
    const fetchImpl = (async (url: string) =>
      url.includes("GetCapabilities")
        ? new Response(CAPS.replace("2026-11-24T17:15", end))
        : new Response(new Uint8Array(dwd), {
            headers: { "content-type": "image/png" },
          })) as unknown as typeof fetch;
    const rain = new Uint8Array(RZC_ROWS * RZC_COLS).fill(rainClass(6));
    const foreign = {
      radar: { layers: async () => ({ complete: true, ch: rain }) } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    const { frames } = await service.frames();
    const [first, second] = frames.filter((f) => !f.forecast);
    // a client that doesn't credit MeteoSwiss and GeoSphere: DWD's frame as it is
    expect(await service.image(first?.id ?? "")).toEqual({
      status: "ok",
      body: dwd,
      partial: false,
    });
    const out = await service.image(first?.id ?? "", true, true);
    if (out.status !== "ok") throw new Error(out.status);
    const img = decodePng(out.body);
    // DWD's 5–7.5 mm/h yellow wherever MeteoSwiss's grid reaches (outside the countries: DWD has no data)
    let yellow = 0;
    for (let i = 0; i < img.data.length; i += 4)
      if (img.data[i] === 0xff && img.data[i + 1] === 0xff && img.data[i + 2] === 0x01) yellow++;
    expect(yellow).toBeGreaterThan(0);
    expect(yellow).toBeLessThan(60 * 40);
    // not a PNG it can read: DWD's body unchanged
    vi.spyOn(console, "warn").mockImplementation(() => {});
    dwd = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const raw = await service.image(second?.id ?? "", true, true);
    expect(raw).toEqual({ status: "ok", body: dwd, partial: true });
    vi.restoreAllMocks();
  });

  it("doesn't let a slow national source hold up DWD's frame, and draws it in once it's there", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return url.includes("GetCapabilities")
        ? new Response(CAPS.replace("2026-11-24T17:15", end))
        : new Response(new Uint8Array(dwd), { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const rain = new Uint8Array(RZC_ROWS * RZC_COLS).fill(rainClass(6));
    let arrive: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    let asked = 0;
    const foreign = {
      radar: {
        layers: async () => {
          asked++;
          await slow;
          return { complete: true, ch: rain };
        },
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    const { now } = await service.frames();
    const pending = service.image(now, true, true);
    // (layers() not answering by the deadline at all: the safety net, half a second later)
    await vi.advanceTimersByTimeAsync(6_500);
    // DWD's frame alone
    expect(await pending).toEqual({ status: "ok", body: dwd, partial: true });
    // MeteoSwiss answers: the frame is made again (DWD's image from memory) and kept
    arrive?.();
    await expect.poll(() => asked).toBe(2);
    const yellow = async () => {
      const out = await service.image(now, true, true);
      if (out.status !== "ok") return 0;
      const img = decodePng(out.body);
      let n = 0;
      for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 2] === 0x01) n++;
      return n;
    };
    await expect.poll(yellow).toBeGreaterThan(0);
    expect(calls.filter((u) => u.includes("GetMap"))).toHaveLength(1);
    vi.useRealTimers();
  });

  it("keeps a forecast frame with the national products when a re-make misses the deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    const fetchImpl = (async (url: string) =>
      url.includes("GetCapabilities")
        ? new Response(CAPS.replace("2026-11-24T17:15", end))
        : new Response(new Uint8Array(dwd), {
            headers: { "content-type": "image/png" },
          })) as unknown as typeof fetch;
    const rain = new Uint8Array(RZC_ROWS * RZC_COLS).fill(rainClass(6));
    let arrive: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    let asked = 0;
    const foreign = {
      radar: {
        layers: async () => {
          if (asked++ > 0) await slow;
          return { complete: true, ch: rain };
        },
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    const { frames } = await service.frames();
    const id = frames.find((f) => f.forecast)?.id ?? "";
    const yellow = async () => {
      const out = await service.image(id, true, true);
      if (out.status !== "ok") return -1;
      const img = decodePng(out.body);
      let n = 0;
      for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 2] === 0x01) n++;
      return n;
    };
    const before = await yellow();
    expect(before).toBeGreaterThan(0);
    // 5 minutes on: made again, MeteoSwiss too slow, DWD's frame alone doesn't replace it
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    expect(await yellow()).toBe(before);
    await vi.advanceTimersByTimeAsync(6_500);
    expect(asked).toBe(2);
    // and not tried again for a minute (answered as not complete: clients ask again soon)
    expect(await service.image(id, true, true)).toMatchObject({ partial: true });
    expect(await yellow()).toBe(before);
    expect(await yellow()).toBe(before);
    expect(asked).toBe(2);
    arrive?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(await yellow()).toBe(before);
    vi.useRealTimers();
  });

  it("doesn't make a frame again when the late national products brought nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let arrive: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    let asked = 0;
    const foreign = {
      radar: {
        layers: async () => {
          asked++;
          await slow;
          return { complete: false };
        },
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const fetchImpl = (async (url: string) =>
      url.includes("GetCapabilities")
        ? new Response(CAPS.replace("2026-11-24T17:15", end))
        : new Response(png, {
            headers: { "content-type": "image/png" },
          })) as unknown as typeof fetch;
    const service = new RadarService("test", fetchImpl, foreign);
    const { now } = await service.frames();
    const pending = service.image(now, true, true);
    // (layers() not answering by the deadline at all: the safety net, half a second later)
    await vi.advanceTimersByTimeAsync(6_500);
    expect(await pending).toMatchObject({ status: "ok", partial: true });
    arrive?.();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(1);
    vi.useRealTimers();
  });

  it("draws in the product that came in time, and makes the frame again when the late one comes", {
    timeout: 60_000,
  }, async ({ onTestFinished }) => {
    // Drawing the first PNG shouldn't use up the products' deadline.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    const fetchImpl = (async (url: string) =>
      url.includes("GetCapabilities")
        ? new Response(CAPS.replace("2026-11-24T17:15", end))
        : new Response(new Uint8Array(dwd), {
            headers: { "content-type": "image/png" },
          })) as unknown as typeof fetch;
    const rain = new Uint8Array(RZC_ROWS * RZC_COLS).fill(rainClass(6));
    let arrive: ((b: boolean) => void) | undefined;
    const late = new Promise<boolean>((resolve) => {
      arrive = resolve;
    });
    const deadlines: Array<number | undefined> = [];
    const foreign = {
      radar: {
        layers: async (_t: number, _f: boolean, deadline?: number) => {
          deadlines.push(deadline);
          // MeteoSwiss in time, GeoSphere late the first time
          return deadlines.length === 1
            ? { complete: false, ch: rain, late: [late] }
            : { complete: true, ch: rain };
        },
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    const { now } = await service.frames();
    const first = await service.image(now, true, true);
    if (first.status !== "ok") throw new Error(first.status);
    expect(first.partial).toBe(true);
    expect(first.body).not.toEqual(dwd); // MeteoSwiss drawn in already
    expect(deadlines[0]).toBeGreaterThan(Date.now());
    arrive?.(true);
    await expect.poll(() => deadlines.length).toBe(2);
    // The old frame is served until zlib finishes the second PNG on a worker thread.
    await expect
      .poll(() => service.image(now, true, true), { timeout: 50_000 })
      .toMatchObject(whole);
  });

  // (unpacks two radar grids: seconds on a busy machine)
  it("draws in a product that came after the deadline but before DWD's image", {
    timeout: 60_000,
  }, async () => {
    // the real ForeignRadar on the fixtures: GeoSphere answers after 8 s, DWD after 10 s
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 17, 20));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fixture = (name: string) =>
      new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "radar", name)));
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    const later = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const fetchImpl = (async (url: string) => {
      if (url.includes("GetCapabilities"))
        return new Response(CAPS.replace("2026-11-24T17:15", "2026-12-11T19:20"));
      if (url.endsWith("/metadata"))
        return Response.json({ last_forecast_reftime: "2026-12-11T17:15+00:00" });
      if (url.includes("meteoschweiz")) return new Response(fixture("rzc.h5"));
      if (url.includes("geosphere")) {
        await later(8_000);
        return new Response(fixture("nowcast-step.nc"));
      }
      await later(10_000);
      return new Response(new Uint8Array(dwd), { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const service = new RadarService("test", fetchImpl, {
      radar: new ForeignRadar("test", fetchImpl),
      outlines: {},
    });
    await service.frames();
    const pending = service.image("202612111700", true, true);
    await vi.advanceTimersByTimeAsync(10_500);
    // both there by DWD's image: complete at once
    expect(await pending).toMatchObject({ status: "ok", partial: false });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("makes a frame again after the render that was running when a late product came", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    let dwdCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.includes("GetCapabilities"))
        return new Response(CAPS.replace("2026-11-24T17:15", end));
      // the re-make's DWD image takes 30 s
      if (++dwdCalls === 2) await new Promise((r) => setTimeout(r, 30_000));
      return new Response(new Uint8Array(dwd), { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const rain = new Uint8Array(RZC_ROWS * RZC_COLS).fill(rainClass(6));
    // GeoSphere comes 5 min 20 s on, while the 5-minute re-make waits for DWD
    const late = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 320_000));
    // and MeteoSwiss a little later: joins the same queued re-make
    const late2 = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 325_000));
    let calls = 0;
    const foreign = {
      radar: {
        layers: async () => {
          calls++;
          if (calls === 1) return { complete: false, ch: rain, late: [late, late2] };
          if (calls === 2) return { complete: false, ch: rain }; // the re-make, started before
          return { complete: true, ch: rain };
        },
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    // a forecast frame: its re-make downloads DWD's image again
    const { frames } = await service.frames();
    const now = frames.find((f) => f.forecast)?.id ?? "";
    expect(await service.image(now, true, true)).toMatchObject({ partial: true });
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
    await service.image(now, true, true); // starts the re-make (the old frame answered)
    await vi.advanceTimersByTimeAsync(40_000);
    // not joined to the running re-make (which had no GeoSphere): one more after it, not two
    // (drawing a frame takes real time: zlib's threads)
    await expect.poll(async () => await service.image(now, true, true)).toMatchObject(whole);
    expect(calls).toBe(3);
    vi.useRealTimers();
  });

  it("doesn't make a frame again for a late product a frame made since then has", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    const fetchImpl = (async (url: string) => {
      if (url.includes("GetCapabilities"))
        return new Response(CAPS.replace("2026-11-24T17:15", end));
      return new Response(new Uint8Array(dwd), { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const rain = new Uint8Array(RZC_ROWS * RZC_COLS).fill(rainClass(6));
    // MeteoSwiss comes after 7 s, GeoSphere after 16 s: the frame made for MeteoSwiss's waits
    // for GeoSphere too, and each of the two makes hears of it
    const ch = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 7_000));
    const at = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 16_000));
    let calls = 0;
    const foreign = {
      radar: {
        layers: async () => {
          calls++;
          if (calls === 1) return { complete: false, late: [ch, at] };
          if (calls === 2) return { complete: false, ch: rain, late: [at] };
          return { complete: true, ch: rain };
        },
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    const { frames } = await service.frames();
    const id = frames.find((f) => f.forecast)?.id ?? "";
    expect(await service.image(id, true, true)).toMatchObject({ partial: true });
    await vi.advanceTimersByTimeAsync(8_000);
    await expect.poll(() => calls).toBe(2);
    await vi.advanceTimersByTimeAsync(12_000);
    // the first make, one for MeteoSwiss, one for GeoSphere: not a second one for it
    await expect.poll(async () => await service.image(id, true, true)).toMatchObject(whole);
    expect(calls).toBe(3);
    vi.useRealTimers();
  });

  it("draws the national products in only for a client that credits them", async () => {
    const asked: boolean[] = [];
    const radar = {
      image: async (_id: string, _used: boolean, foreign: boolean) => {
        asked.push(foreign);
        return { status: "ok", body: Buffer.from([1]) };
      },
    };
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      radar,
    } as never);
    for (const q of ["", "?sources=meteoswiss", "?sources=meteoswiss,geosphere"])
      expect((await app.request(`/v1/radar/202612111500/image${q}`)).status).toBe(200);
    expect(asked).toEqual([false, false, true]);
  });

  it("lets clients keep a frame for 5 minutes, one without all national products for 15 s", async () => {
    let partial = false;
    const radar = { image: async () => ({ status: "ok", body: Buffer.from([1]), partial }) };
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      radar,
    } as never);
    const url = "/v1/radar/202612111500/image?sources=meteoswiss,geosphere";
    expect((await app.request(url)).headers.get("cache-control")).toBe("public, max-age=300");
    partial = true;
    expect((await app.request(url)).headers.get("cache-control")).toBe("public, max-age=15");
  });

  it("makes an incomplete frame again after 5 minutes, keeps a complete one, and trims when unused", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const grey = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) };
    for (let i = 0; i < 60 * 40; i++) grey.data.set([126, 126, 126, 77], i * 4);
    const dwd = encodePng(grey);
    const fetchImpl = (async (url: string) =>
      url.includes("GetCapabilities")
        ? new Response(CAPS.replace("2026-11-24T17:15", end))
        : new Response(new Uint8Array(dwd), {
            headers: { "content-type": "image/png" },
          })) as unknown as typeof fetch;
    const asked: number[] = [];
    let cleared = 0;
    const foreign = {
      radar: {
        layers: async (t: number) => {
          asked.push(t);
          return { complete: asked.filter((a) => a === t).length > 1 };
        },
        clear: () => cleared++,
      } as unknown as ForeignRadar,
      outlines: {},
    };
    const service = new RadarService("test", fetchImpl, foreign);
    const { frames } = await service.frames();
    const id = frames.filter((f) => !f.forecast)[0]?.id ?? "";
    await service.image(id, true, true);
    await service.image(id, true, true);
    expect(asked).toHaveLength(1);
    // 5 minutes on: incomplete, made again (the old one served meanwhile), now complete
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    await service.image(id, true, true);
    await expect.poll(() => asked.length).toBe(2);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    await service.image(id, true, true);
    expect(asked).toHaveLength(2);
    // used a minute ago: kept; unused for over 10 minutes: dropped
    service.trim();
    expect(cleared).toBe(0);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    service.trim();
    expect(cleared).toBe(1);
    vi.useRealTimers();
  });

  it("downloads a frame someone asks for before the frames fetched ahead", async () => {
    // DWD answers each image only when the test lets it (a slow DWD)
    const held: Array<{ time: string; answer: () => void }> = [];
    const fetchImpl = (async (url: string) => {
      if (url.includes("GetCapabilities"))
        return new Response(CAPS.replace("2026-11-24T17:15", end), { status: 200 });
      const time = new URL(url).searchParams.get("TIME") ?? "";
      await new Promise<void>((answer) => held.push({ time, answer }));
      return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
    }) as typeof fetch;
    const service = new RadarService("test", fetchImpl);
    const { frames } = await service.frames();
    service.warm();
    // the frame list queued every frame; two are downloaded at once, the last forecasts first
    await expect.poll(() => held.length).toBe(2);
    const times = () => held.map((h) => h.time);
    const [first, second] = frames;
    if (!first || !second) throw new Error("no frames");
    expect(times()).not.toContain(first.time);
    // the oldest frame, queued last, is asked for: downloaded now, not after the others
    const asked = service.image(first.id);
    await expect.poll(times).toContain(first.time);
    expect(held).toHaveLength(3);
    // a second one asked meanwhile is next, before the frames fetched ahead
    const asked2 = service.image(second.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(times()).not.toContain(second.time);
    held[0]?.answer();
    await expect.poll(times).toContain(second.time);
    expect(held).toHaveLength(4);
    held.find((h) => h.time === first.time)?.answer();
    expect((await asked).status).toBe("ok");
    held.find((h) => h.time === second.time)?.answer();
    expect((await asked2).status).toBe("ok");
    // the rest are still fetched ahead
    await expect
      .poll(() => {
        for (const h of held) h.answer();
        return new Set(times()).size;
      })
      .toBe(frames.length);
  });

  it("fetches all frames ahead while the radar is in use", async () => {
    const { calls, service } = fake();
    const { frames } = await service.frames();
    service.warm();
    await expect.poll(() => calls.filter((u) => u.includes("GetMap")).length).toBe(frames.length);
    const before = calls.length;
    for (const f of frames) expect((await service.image(f.id)).status).toBe("ok");
    expect(calls.length).toBe(before);
  });
});
