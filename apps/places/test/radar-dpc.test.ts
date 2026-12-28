import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decodePng } from "../src/png.ts";
import { NO_VALUE, rainClass } from "../src/radar/composite.ts";
import { DpcRadar, fillDpc } from "../src/radar/dpc.ts";
import { parseDpc } from "../src/radar/dpc-tiff.ts";
import { OperaRadar } from "../src/radar/opera.ts";
import { wgs84ToDpc } from "../src/radar/projections.ts";
import { RadarService } from "../src/radar.ts";
import { createApp } from "../src/server.ts";

const time = Date.UTC(2026, 11, 19, 3, 50);
const file = gunzipSync(readFileSync(new URL("./fixtures/radar/sri.tif.gz", import.meta.url)));
const bucket = "s3-prod-dpc-radar";
const key = "SRI/19-12-2026-03-50.tif";
const url = `https://${bucket}.s3.eu-south-1.amazonaws.com/${key}?signature=example`;

// One pixel around Vatican City, inside column 596 and row 660.
const area = {
  width: 1,
  height: 1,
  bounds: [12.453, 41.902, 12.454, 41.903] as [number, number, number, number],
  hole: { x0: 0, x1: 0, y0: 0, y1: 0 },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(time + 10 * 60_000);
});
afterEach(() => {
  vi.useRealTimers();
});

it("reads SRI at its observation time, including missing and sub-threshold cells", async () => {
  const grid = await parseDpc(file, time);
  const i = 660 * 1200 + 595;
  expect([...grid.slice(i, i + 5)]).toEqual([NO_VALUE, rainClass(6), 0, 0, rainClass(0.125)]);
  expect(grid[i - 1]).toBe(rainClass(59.4));
  await expect(parseDpc(file, time + 300_000)).rejects.toThrow(/time/);
  const changed = Buffer.from(file);
  changed.writeDoubleLE(13, changed.indexOf(Buffer.from(Float64Array.of(12.5, 42).buffer)));
  await expect(parseDpc(changed, time)).rejects.toThrow(/grid/);
  for (const [lon, lat, col, row] of [
    [12.4534, 41.9029, 596.1333, 660.7841],
    [6.9, 45.2, 160.0013, 279.1839],
    [18.49, 40.13, 1110.6961, 840.433],
  ] as const) {
    // PROJ +proj=tmerc +lat_0=42 +lon_0=12.5 +datum=WGS84
    const [x, y] = wgs84ToDpc(lon, lat);
    expect(x).toBeCloseTo(col, 3);
    expect(y).toBeCloseTo(row, 3);
  }
  for (const value of [0, NO_VALUE]) {
    grid[i + 1] = value;
    const pixels = Uint8Array.of(NO_VALUE);
    await fillDpc(area, pixels, grid);
    expect(pixels[0]).toBe(NO_VALUE);
  }
});

it("adds rain only in OPERA gaps and only to a measured image for clients crediting both", {
  timeout: 60_000,
}, async () => {
  const fetchDpc = vi.fn<typeof fetch>(async (input, opts) => {
    if (input === url) return new Response(new Uint8Array(file));
    if (JSON.parse(String(opts?.body)).productDate > time)
      return new Response(null, { status: 404 });
    expect(opts?.method).toBe("POST");
    expect(JSON.parse(String(opts?.body))).toEqual({ productType: "SRI", productDate: time });
    return Response.json({ bucket, key, url });
  });
  const dpc = new DpcRadar("test", fetchDpc);
  const opera = new OperaRadar("test");
  const op = vi.spyOn(opera, "picture").mockImplementation(async () => ({
    pixels: Uint8Array.of(NO_VALUE, 0, rainClass(2)),
    complete: true,
  }));
  const radar = new RadarService(
    "test",
    async () =>
      new Response(
        '<Dimension name="time">2026-12-19T00:00:00Z/2026-12-19T05:50:00Z/PT5M</Dimension>',
      ),
    undefined,
    { radar: opera, dpc, around: () => ({ ...area, width: 3 }) },
  );
  const app = createApp({ radar } as Parameters<typeof createApp>[0]);
  const get = async (id: string, sources = "opera,dpc") => {
    const res = await app.request(`/v1/radar/${id}/around?sources=${sources}`);
    expect(res.status).toBe(200);
    return [...decodePng(new Uint8Array(await res.arrayBuffer())).data];
  };
  const id = "202612190350";
  const grey = [126, 126, 126, 77];
  const rest = [0, 0, 0, 0, 0x99, 0xcc, 0x01, 255];
  expect(await get("202612190400")).toEqual([...grey, ...grey, ...grey]);
  expect(op).not.toHaveBeenCalled();
  expect(await get(id, "opera")).toEqual([...grey, ...rest]);
  expect(fetchDpc).not.toHaveBeenCalled();
  // A busy machine may finish the download after the first image went out.
  await expect.poll(() => get(id), { timeout: 60_000 }).toEqual([0xff, 0xff, 0x01, 255, ...rest]);
  expect(await get(id, "opera")).toEqual([...grey, ...rest]);
  expect((await dpc.picture(time + 5 * 60_000)).complete).toBe(false);
  expect(fetchDpc).toHaveBeenCalledTimes(2);
  // 03:55 is late. The 03:50 grid can stand in for 04:00, but not for 04:05.
  vi.setSystemTime(time + 14 * 60_000);
  const late = await dpc.picture(time + 10 * 60_000);
  expect(late.complete).toBe(false);
  expect(late.grid?.[660 * 1200 + 596]).toBe(rainClass(6));
  expect(fetchDpc).toHaveBeenCalledTimes(3);
  vi.setSystemTime(time + 18 * 60_000);
  expect((await dpc.picture(time + 15 * 60_000)).grid).toBeUndefined();
  expect(fetchDpc).toHaveBeenCalledTimes(4);
  expect(radar.feeds().at(-1)?.status.dataAt).toBe(new Date(time).toISOString());
});

it("refuses a different download host, backs off and skips stale frames", async () => {
  const ask = vi.fn<typeof fetch>(async () =>
    Response.json({ bucket, key, url: url.replace("amazonaws.com", "example.org") }),
  );
  const dpc = new DpcRadar("test", ask);
  expect((await dpc.picture(time - 3 * 3600_000)).grid).toBeUndefined();
  expect(ask).not.toHaveBeenCalled();
  expect((await dpc.picture(time)).grid).toBeUndefined();
  expect((await dpc.picture(time)).complete).toBe(false);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(dpc.onDemand()[0]?.feed.status.lastError).toMatch(/download link/);
});
