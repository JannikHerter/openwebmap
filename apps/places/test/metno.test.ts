import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server.ts";
import { MetnoForecasts, metnoQuery, parseMetno, skyOfSymbol } from "../src/weather/metno.ts";
import { daysOf } from "../src/weather/mosmix.ts";

// a real answer (complete, 40.3° N 1.1° W, 900 m, 2026-12-23), without the values we don't read
const fixture = readFileSync(join(import.meta.dirname, "fixtures", "metno-teruel.json"), "utf8");
const parsed = () => parseMetno(JSON.parse(fixture));

describe("MET Norway's forecast", () => {
  it("has the temperature at an hour, and the rain and sky of the hour before it", () => {
    const { issued, hours } = parsed();
    expect(issued).toBe("2026-12-23T11:19:01Z");
    // 12:00 is the first step: nothing is known of the hour before it
    expect(hours[0]).toEqual({
      time: "2026-12-23T13:00:00.000Z",
      tempC: 6.8,
      precipMm: 0,
      sky: "cloudy",
      windKph: 21,
    });
    expect(hours[1]).toMatchObject({ time: "2026-12-23T14:00:00.000Z", sky: "partly" });
  });

  it("has every hour until the end, also where MET Norway has one value in six", () => {
    const { hours } = parsed();
    const start = Date.parse(hours[0]?.time ?? "");
    expect(hours.map((h) => (Date.parse(h.time) - start) / 3_600_000)).toEqual(
      hours.map((_, i) => i),
    );
    expect(hours.at(-1)?.time).toBe("2027-01-02T00:00:00.000Z");
    // 1 January, 12 to 18 h: 9.0 → 8.1°, between 8.1 and 9.0°
    const six = hours.filter((h) => h.time > "2027-01-01T12:01" && h.time < "2027-01-01T18:01");
    expect(six.map((h) => h.tempC)).toEqual([8.9, 8.1, 9, 8.4, 8.3, 8.1]);
    expect(new Set(six.map((h) => h.sky))).toEqual(new Set(["cloudy"]));
    // 18 to 24 h: 0.3 mm in all
    const evening = hours.filter((h) => h.time > "2027-01-01T18:01");
    expect(evening.map((h) => h.precipMm)).toEqual(Array(6).fill(0.05));
    // a week of whole days
    expect(daysOf(hours, "Europe/Oslo")).toHaveLength(7);
  });

  it("names the sky from MET Norway's symbols", () => {
    expect(
      [
        "clearsky_night",
        "fair_day",
        "partlycloudy_polartwilight",
        "cloudy",
        "fog",
        "lightrain",
        "heavyrainshowers_day",
        "lightsleetshowers_day",
        "snowshowers_night",
        "lightssnowshowersandthunder_day",
      ].map(skyOfSymbol),
    ).toEqual([
      "clear",
      "clear",
      "partly",
      "cloudy",
      "fog",
      "rain",
      "showers",
      "sleet",
      "snow",
      "thunder",
    ]);
  });

  it("asks for a point of a coarse grid, never for the place", () => {
    expect(metnoQuery(-1.10691, 40.34412, 913)).toBe("lat=40.3&lon=-1.1&altitude=900");
    expect(metnoQuery(-0.04, 40.26, -3)).toBe("lat=40.3&lon=0&altitude=0");
    expect(metnoQuery(28.6383, 44.1733)).toBe("lat=44.2&lon=28.6");
  });
});

describe("asking MET Norway", () => {
  const START = Date.parse("2026-12-23T12:30:00Z");
  const MIN = 60_000;
  let requests: Array<{ url: string; headers: Record<string, string> }>;
  let answer: () => Response;
  const service = () =>
    new MetnoForecasts("test/1.0 (+https://example.org)", (async (
      url: string,
      init: RequestInit,
    ) => {
      requests.push({ url, headers: init.headers as Record<string, string> });
      return answer();
    }) as typeof fetch);
  const modified = "Wed, 23 Dec 2026 12:30:00 GMT";
  const fresh = (status = 200) =>
    new Response(status === 304 ? null : fixture, {
      status,
      headers: {
        expires: new Date(Date.now() + 30 * MIN).toUTCString(),
        "last-modified": modified,
      },
    });

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    requests = [];
    answer = fresh;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("once for everyone near, not again before Expires, then only for something newer", async () => {
    const metno = service();
    const [a, b] = await Promise.all([metno.at(-1.107, 40.344, 913), metno.at(-1.08, 40.31, 880)]);
    expect(a?.hours[0]?.tempC).toBe(6.8);
    expect(b).toEqual(a);
    vi.setSystemTime(START + 29 * MIN);
    await metno.at(-1.107, 40.344, 913);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toMatch(/\/complete\?lat=40\.3&lon=-1\.1&altitude=900$/);
    expect(requests[0]?.headers).toEqual({ "user-agent": "test/1.0 (+https://example.org)" });

    vi.setSystemTime(START + 31 * MIN);
    answer = () => fresh(304);
    expect(await metno.at(-1.107, 40.344, 913)).toEqual(a);
    expect(requests[1]?.headers["if-modified-since"]).toBe(modified);
    // the 304 brought a new Expires
    vi.setSystemTime(START + 60 * MIN);
    await metno.at(-1.107, 40.344, 913);
    expect(requests).toHaveLength(2);
  });

  it("keeps the last forecast while MET Norway fails, for a day, and asks rarely", async () => {
    const metno = service();
    const before = await metno.at(-1.1, 40.3, 900);
    answer = () => new Response("", { status: 500 });
    vi.setSystemTime(START + 40 * MIN);
    expect(await metno.at(-1.1, 40.3, 900)).toEqual(before);
    vi.setSystemTime(START + 50 * MIN);
    expect(await metno.at(-1.1, 40.3, 900)).toEqual(before);
    expect(requests).toHaveLength(2);
    vi.setSystemTime(START + 25 * 60 * MIN);
    expect(await metno.at(-1.1, 40.3, 900)).toBeUndefined();
  });

  it("leaves MET Norway alone once it refuses us", async () => {
    const metno = service();
    answer = () => new Response("", { status: 429 });
    expect(await metno.at(-1.1, 40.3, 900)).toBeUndefined();
    answer = fresh;
    expect(await metno.at(5, 50, 100)).toBeUndefined();
    expect(requests).toHaveLength(1);
    vi.setSystemTime(START + 16 * MIN);
    expect(await metno.at(5, 50, 100)).toBeDefined();
    expect(requests).toHaveLength(2);
  });

  it("asks at most five times a second, and refuses rather than queue for long", async () => {
    const metno = service();
    const all = Array.from({ length: 60 }, (_, i) => metno.at(i / 10, 50, 0));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests.length).toBeLessThanOrEqual(5);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests.length).toBeLessThanOrEqual(15);
    await vi.advanceTimersByTimeAsync(10_000);
    const answers = await Promise.all(all);
    expect(requests.length).toBeLessThanOrEqual(36);
    expect(answers.filter(Boolean)).toHaveLength(requests.length);
  });
});

it("goes only to a client that names MET Norway, or an old app prints DWD's name under it", async () => {
  const credits: unknown[] = [];
  const app = createApp({
    userAgent: "test",
    fetchJson: async () => ({}),
    images: {},
    forecast: {
      at: async (_lon: number, _lat: number, { credit }: { credit: string[] }) => {
        credits.push(credit);
        return undefined;
      },
    },
  } as never);
  expect((await app.request("/v1/forecast?lat=40.3&lon=-1.1")).status).toBe(404);
  await app.request("/v1/forecast?lat=40.3&lon=-1.1&sources=dwd,metno");
  expect(credits).toEqual([["dwd"], ["dwd", "metno"]]);
});
