import { describe, expect, it } from "vitest";
import {
  frameId,
  frameInWindow,
  frameTime,
  parseRadarEnd,
  RadarService,
  radarFrames,
  radarImageUrl,
} from "../src/radar.ts";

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
