import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { FeedsResponse } from "@openwebmap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AirQualityStore } from "../src/air/uba.ts";
import { ChargingStore, FEEDS } from "../src/charging/store.ts";
import { askIdle, feedOf, statusOf } from "../src/feeds.ts";
import { type FeedStation, FUEL_FEEDS, type FuelFeed } from "../src/fuel/feeds.ts";
import { PackedStations } from "../src/fuel/packed.ts";
import { FuelStore } from "../src/fuel/store.ts";
import { ParkingStore } from "../src/parking.ts";
import { ImageCache } from "../src/proxy.ts";
import { ForeignRadar } from "../src/radar/foreign.ts";
import { OperaRadar } from "../src/radar/opera.ts";
import { RadarService } from "../src/radar.ts";
import { createApp } from "../src/server.ts";
import { WarningStore } from "../src/weather/dwd.ts";
import { MeteoAlarm } from "../src/weather/meteoalarm.ts";
import { MetnoForecasts } from "../src/weather/metno.ts";
import { ForecastService } from "../src/weather/mosmix.ts";

const HOUR = 3600_000;
const NOW = Date.parse("2026-12-24T12:00:00Z");
const answers = (answer: (url: string) => Response) =>
  (async (url: string) => answer(String(url))) as unknown as typeof fetch;
const down = answers(() => new Response("", { status: 503 }));

afterEach(() => {
  vi.useRealTimers();
});

describe("the feeds' status", () => {
  it("is what /v1/sources answers, for the readers that are on", async () => {
    const air = new AirQualityStore("test");
    const app = createApp({
      images: new ImageCache(tmpdir(), 0, "test"),
      userAgent: "test",
      secret: "s",
      publicPrefix: "",
      feeds: () => statusOf([air]),
    });
    const { sources } = (await (await app.request("/v1/sources")).json()) as FeedsResponse;
    expect(sources).toMatchObject([
      { id: "uba", country: "DE", provides: ["air-quality"], itemCount: 0 },
    ]);
  });

  it("dates a charging feed by its copy on disk and the newest time in the data", () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-feeds-"));
    try {
      const chargy = FEEDS.find((f) => f.source === "chargy") as (typeof FEEDS)[number];
      const feed = {
        ...chargy,
        parse: () => [
          { id: "chargy:1", lngLat: [6, 49], connectors: [], updated: "2026-12-20T10:00:00Z" },
          { id: "chargy:2", lngLat: [6, 49], connectors: [] },
        ],
      } as unknown as (typeof FEEDS)[number];
      writeFileSync(join(dir, "charging-chargy.bin"), "x");
      const store = new ChargingStore("test", undefined, dir);
      expect(store.loadCached(feed)).toBe(true);
      const [cached] = statusOf([store]);
      expect(cached).toMatchObject({
        id: "chargy",
        itemCount: 2,
        dataAt: "2026-12-20T10:00:00.000Z",
      });
      expect(cached?.lastSuccessAt).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("has the newest report of the car parks, and an error for a list without any", async () => {
    const list = (items: unknown[]) =>
      answers((url) =>
        url.endsWith("/sources")
          ? Response.json({ items: [{ id: 7, uid: "a", attribution_license: "CC0" }] })
          : Response.json({ items }),
      );
    const site = (id: number, at: string) => ({
      id,
      lat: 48 + id,
      lon: 9,
      has_realtime_data: true,
      realtime_free_capacity: 4,
      realtime_data_updated_at: at,
      source_id: 7,
    });
    const full = new ParkingStore(
      "test",
      list([site(1, "2026-12-20T10:00:00Z"), site(2, "2026-12-21T10:00:00Z")]),
    );
    await full.refreshGermany();
    expect(statusOf([full])[0]).toMatchObject({
      id: "mobidata-bw",
      itemCount: 2,
      dataAt: "2026-12-21T10:00:00.000Z",
    });
    const empty = new ParkingStore("test", list([]));
    await empty.refreshGermany();
    expect(statusOf([empty])[0]).toMatchObject({ lastError: "no car parks with live counts" });
    expect(statusOf([empty])[0]).not.toHaveProperty("lastSuccessAt");
  });

  it("dates a country's fuel prices by the newest one, not by one from the future", async () => {
    const station = (id: string, wall: string): FeedStation => ({
      id,
      name: id,
      lngLat: [9, 45],
      prices: { diesel: 1.7 },
      times: { diesel: Date.parse(`${wall}Z`) },
    });
    const feed = {
      id: "it",
      country: "it",
      timeZone: "Europe/Rome",
      everyMs: HOUR,
      urls: ["https://example.org/it"],
      read: () => [
        station("a", "2026-12-23T08:00:00"),
        station("b", "2026-12-22T08:00:00"),
        station("c", "2027-06-01T08:00:00"),
      ],
    } as unknown as FuelFeed;
    expect(new Date(new PackedStations(feed, feed.read([])).newest(NOW)).toISOString()).toBe(
      "2026-12-23T07:00:00.000Z",
    );
    const store = new FuelStore("test", down, () => ["it"], [feed]);
    // there before it was asked, else the monitor takes it for switched off after a restart
    expect(statusOf([store]).map((s) => s.id)).toContain("fuel-it");
    await store.refreshFeeds(() => {});
    const it = statusOf([store]).find((s) => s.id === "fuel-it");
    expect(it?.lastError).toContain("HTTP 503");
  });

  it("knows the publisher of every country's fuel prices", () => {
    const store = new FuelStore("test", down, () => FUEL_FEEDS.map((f) => f.country));
    for (const status of statusOf([store])) expect(status.publisher, status.id).toBeTruthy();
  });
});

describe("the warnings' status", () => {
  it("counts an unchanged KNMI list as news: a new file comes only with new warnings", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const store = new WarningStore(
      "test",
      answers((url) =>
        url.includes("/files?")
          ? Response.json({ files: [{ filename: "a.json" }] })
          : url.endsWith("/url")
            ? Response.json({ temporaryDownloadUrl: "https://example.org/a.json" })
            : Response.json({ warnings: [] }),
      ),
    );
    const at = () => statusOf([store]).find((s) => s.id === "warnings-nl")?.lastSuccessAt;
    await store.refreshKnmi();
    vi.setSystemTime(NOW + HOUR);
    await store.refreshKnmi();
    expect(at()).toBe("2026-12-24T13:00:00.000Z");
  });

  it("keeps KNMI's last answer over a restart, as old as it is", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const dir = mkdtempSync(join(tmpdir(), "owm-knmi-"));
    const copy = join(dir, "knmi.json.gz");
    const ring = ["4 52", "5 52", "5 53", "4 52"].map((p) => p.split(" ").map(Number));
    const warning = {
      phenomenon: "wind",
      operational_status: "Actual",
      warning_type: "warning",
      onset: new Date(NOW - HOUR).toISOString(),
      expires: new Date(NOW + 9 * HOUR).toISOString(),
      parts: [
        { part_uuid: "a", severity: "Severe", area: { type: "Polygon", coordinates: [ring] } },
      ],
    };
    let up = true;
    let name = "a.json";
    let live: unknown = { warnings: [warning] };
    const impl = answers((url) => {
      if (!up) return new Response("", { status: 429 });
      if (url.includes("/files?")) return Response.json({ files: [{ filename: name }] });
      return url.endsWith("/url")
        ? Response.json({ temporaryDownloadUrl: "https://example.org/a.json" })
        : Response.json(live);
    });
    const start = () => new WarningStore("test", impl, [], undefined, copy);
    const seen = (store: WarningStore) => {
      const { warnings, gaps, checked } = store.onMap(["nl"], ["knmi"]);
      return {
        ids: warnings.map((w) => w.id),
        gap: gaps.find((g) => g.country === "nl")?.why,
        checked: checked.knmi,
      };
    };
    try {
      const before = start();
      before.loadKnmi(); // (nothing there yet)
      expect(seen(before)).toEqual({ ids: [], gap: "old" });
      await before.refreshKnmi();
      vi.setSystemTime(NOW + HOUR);
      await before.refreshKnmi(); // (an unchanged list: only the time is new)
      up = false;
      vi.setSystemTime(NOW + HOUR + 20 * 60_000);
      const after = start();
      after.loadKnmi();
      await expect(after.refreshKnmi()).rejects.toThrow("429");
      const at = new Date(NOW + HOUR).toISOString();
      expect(seen(after)).toEqual({ ids: ["knmi:a"], gap: undefined, checked: at });
      expect(statusOf([after]).find((s) => s.id === "warnings-nl")?.lastSuccessAt).toBe(at);
      expect(readdirSync(dir)).toEqual(["knmi.json.gz"]);
      // too old: said so, though its warnings are still drawn
      vi.setSystemTime(NOW + 2 * HOUR);
      expect(seen(after)).toEqual({ ids: ["knmi:a"], gap: "old" });

      // a copy cut off, or from a clock ahead of ours, counts as none
      const late = start();
      late.loadKnmi(NOW);
      writeFileSync(copy, readFileSync(copy).subarray(0, 50));
      const cut = start();
      cut.loadKnmi();
      const stores = [late, cut];
      // (nor does a fresh one without a list of warnings, which would look like a day without any)
      const { parts, warning_type, ...rest } = warning;
      const wrong = [
        {},
        { warnings: ["error"] },
        { warnings: [null] },
        { warnings: [warning, { ...rest, parts }] },
        { warnings: [{ ...rest, warning_type }] },
        { warnings: [{ ...warning, parts: ["a"] }] },
        // where it is for isn't said
        { warnings: [warning, { ...warning, parts: [{ severity: "Severe" }] }] },
        ...[
          { type: "Polygon" },
          { type: "Polygon", coordinates: [[]] },
          { type: "MultiPolygon", coordinates: [[ring], [[[4, 52], [5]]]] },
        ].map((area) => ({ warnings: [{ ...warning, parts: [{ severity: "Severe", area }] }] })),
      ];
      const now = Date.now();
      const kept = (answer: unknown) => {
        const file = { file: "a.json", checked: now, answer };
        writeFileSync(copy, gzipSync(JSON.stringify(file)));
        const store = start();
        store.loadKnmi();
        return store;
      };
      stores.push(...wrong.map(kept));
      for (const store of stores) {
        expect(seen(store)).toEqual({ ids: [], gap: "old" });
        const status = statusOf([store]).find((s) => s.id === "warnings-nl");
        expect(status?.lastSuccessAt ?? null).toBeNull();
      }
      // (the same copy with a warning is taken)
      const good = kept({ warnings: [warning] });
      expect(seen(good)).toMatchObject({ ids: ["knmi:a"], gap: undefined });
      // a live answer like that leaves the last warnings and their time
      up = true;
      name = "b.json";
      vi.setSystemTime(now + 60_000);
      for (const answer of wrong) {
        live = answer;
        await expect(good.refreshKnmi()).rejects.toThrow("KNMI warnings");
        expect(seen(good)).toEqual({
          ids: ["knmi:a"],
          gap: undefined,
          checked: new Date(now).toISOString(),
        });
      }
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("has a line per MeteoAlarm country, which a file that can't be read doesn't stop", async () => {
    const entry = (name: string) =>
      `<entry><polygon/><expires>2099-01-01T00:00:00Z</expires><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-x/${name}"/></entry>`;
    const alarm = (files: string[], good: string[]) =>
      new MeteoAlarm(
        ["ch", "li"],
        "test",
        answers((url) => {
          if (url.includes("/feeds/"))
            return new Response(`<feed>${files.map(entry).join("")}</feed>`);
          return good.some((g) => url.endsWith(g))
            ? new Response(`<alert><identifier>${url}</identifier></alert>`)
            : new Response("", { status: 404 });
        }),
      );
    const one = alarm(["a", "b", "c"], ["a", "b"]);
    await one.poll();
    const [ch, ...others] = statusOf([one]);
    expect(others).toEqual([]);
    expect(ch).toMatchObject({ id: "warnings-ch", publisher: "MeteoSwiss", maxAgeS: 7200 });
    expect(ch?.lastSuccessAt).toBeDefined();
    expect(ch?.lastError).toContain("1 of 3 files not read");

    const most = alarm(["a", "b", "c"], ["a"]);
    await most.poll();
    expect(statusOf([most])[0]).not.toHaveProperty("lastSuccessAt");
  });
});

describe("askIdle", () => {
  it("asks a feed only when nobody has for an hour, and keeps going after a failure", async () => {
    const [idle, used] = [feedOf("radar-ch"), feedOf("radar-de")];
    idle.ok(1, { at: NOW - 2 * HOUR });
    used.ok(1, { at: NOW - HOUR / 2 });
    const asked: string[] = [];
    const entry = (feed: typeof idle, fails = false) => ({
      feed,
      ask: async () => {
        asked.push(feed.status.id);
        if (fails) throw new Error("HTTP 500");
      },
    });
    const never = feedOf("radar-eu");
    await askIdle([entry(idle, true), entry(used), entry(never)], NOW);
    expect(asked).toEqual(["radar-ch", "radar-eu"]);
    expect(idle.status.lastError).toBe("HTTP 500");
  });

  it("reaches every radar product and forecast, each with its own error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const radar = new RadarService(
      "test",
      down,
      { radar: new ForeignRadar("test", down), outlines: {} },
      { radar: new OperaRadar("test", down), around: () => undefined },
    );
    const forecast = new ForecastService("test", down, undefined, new MetnoForecasts("test", down));
    await askIdle([...radar.onDemand(), ...forecast.onDemand()]);
    warn.mockRestore();
    const status = statusOf([radar, forecast]);
    expect(status.map((s) => s.id)).toEqual([
      "radar-de",
      "radar-ch",
      "radar-at",
      "radar-eu",
      "forecast-dwd",
      "forecast-metno",
    ]);
    for (const s of status) expect(s.lastError, s.id).toBeDefined();
  });
});
