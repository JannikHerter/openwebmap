import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GbfsPoller, loadFeedList, validateFeedList } from "../src/gbfs/poller.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import type { FeedConfig } from "../src/gbfs/types.ts";
import { fixtureText } from "./gbfs-fixtures.ts";

const FEEDS: FeedConfig[] = [
  { id: "callabike", url: "https://api.mobidata-bw.de/sharing/gbfs/v3/callabike/gbfs" },
  { id: "nextbikele", url: "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json" },
  { id: "esel", url: "https://di.esel.ac/gbfs/gbfs.json" },
];

interface Call {
  url: string;
  headers: Record<string, string>;
}

/** Serves the fixtures: the feed from the configured host, the file from the last segment. */
function fakeServer() {
  const calls: Call[] = [];
  const overrides = new Map<string, (c: Call) => Response>();
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = { url, headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(call);
    const name = (url.split("/").pop() ?? "").replace(/\.json$/, "");
    const feed = url.includes("callabike")
      ? "callabike"
      : url.includes("nextbike")
        ? "nextbikele"
        : "esel";
    const o = overrides.get(`${feed}/${name}`);
    if (o) return o(call);
    try {
      return new Response(fixtureText(feed, name), {
        headers: { "content-type": "application/json", etag: `"${feed}-${name}"` },
      });
    } catch {
      return new Response("not found", { status: 404 });
    }
  }) as typeof globalThis.fetch;
  return { calls, overrides, fetch };
}

function setup(feeds = FEEDS, extra: Partial<ConstructorParameters<typeof GbfsPoller>[0]> = {}) {
  let now = Date.UTC(2026, 10, 27, 8, 0, 0);
  const clock = { now: () => now, advance: (s: number) => (now += s * 1000) };
  const server = fakeServer();
  const store = new GbfsStore({ now: clock.now });
  const poller = new GbfsPoller({
    feeds,
    store,
    userAgent: "OpenWebMap-test",
    fetch: server.fetch,
    now: clock.now,
    ...extra,
  });
  return { clock, server, store, poller };
}

describe("GbfsPoller", () => {
  it("fetches discovery and the files we use, with our User-Agent", async () => {
    const { server, store, poller } = setup();
    await poller.pollDue();
    const st = store.status();
    expect(st.map((s) => [s.feedId, s.vehicles, s.stations, s.error])).toEqual([
      ["callabike", 9, 5, undefined],
      ["nextbikele", 12, 4, undefined],
      ["esel", 5, 0, undefined],
    ]);
    const nb = server.calls
      .filter((c) => c.url.includes("nextbike"))
      .map((c) => c.url.split("/").pop());
    expect(nb).toEqual([
      "gbfs.json",
      "system_information.json",
      "vehicle_types.json",
      "station_information.json",
      "station_status.json",
      "free_bike_status.json",
      "geofencing_zones.json",
    ]);
    // 3.x: vehicle_status, no free_bike_status; no pricing plans
    const cab = server.calls
      .filter((c) => c.url.includes("callabike"))
      .map((c) => c.url.split("/").pop());
    expect(cab).toContain("vehicle_status");
    expect(cab).not.toContain("system_pricing_plans");
    expect(server.calls.every((c) => c.headers["User-Agent"] === "OpenWebMap-test")).toBe(true);
    expect(store.pickupsNear(51.3446, 12.3796, 300).length).toBeGreaterThan(0);
  });

  it("honours ttl, but not more often than minIntervalS", async () => {
    const { clock, server, poller } = setup();
    await poller.pollDue();
    const n0 = server.calls.length;
    clock.advance(30);
    await poller.pollDue();
    expect(server.calls.length).toBe(n0); // esel has ttl 0, nextbike 60: nothing before 60 s
    clock.advance(31);
    await poller.pollDue();
    const again = server.calls.slice(n0).map((c) => c.url);
    // nextbike (ttl 60) and esel (ttl 0 → 60 s) again; callabike status has ttl 240
    expect(again.some((u) => u.includes("nextbike_le/de/station_status"))).toBe(true);
    expect(again.some((u) => u.includes("esel.ac/gbfs/vehicle_status"))).toBe(true);
    expect(again.some((u) => u.includes("callabike"))).toBe(false);
    clock.advance(180);
    await poller.pollDue();
    const later = server.calls.map((c) => c.url);
    expect(later.filter((u) => u.endsWith("callabike/station_status"))).toHaveLength(2);
    expect(later.filter((u) => u.endsWith("callabike/station_information"))).toHaveLength(1); // ttl 1 day → max 1 h
  });

  it("sends If-None-Match, keeps data on 304 and refreshes its age", async () => {
    const { clock, server, store, poller } = setup([FEEDS[1] as FeedConfig]);
    await poller.pollDue();
    server.overrides.set("nextbikele/free_bike_status", (c) => {
      expect(c.headers["If-None-Match"]).toBe('"nextbikele-free_bike_status"');
      return new Response(null, { status: 304 });
    });
    clock.advance(61);
    await poller.pollDue();
    // the 304 kept the vehicles (last_updated 07:51:25, now 08:01:01)
    expect(store.status()[0]?.vehicles).toBe(12);
    expect(store.status()[0]?.error).toBeUndefined();
    for (let i = 0; i < 7; i++) {
      clock.advance(61);
      await poller.pollDue();
    }
    // still "not modified" 15 min after last_updated + ttl: a frozen feed, vehicles dropped
    expect(store.status()[0]?.vehicles).toBe(0);
    expect(store.status()[0]?.stations).toBe(4);
  });

  it("keeps the last good data when a file fails, reports the error, backs off", async () => {
    const { clock, server, store, poller } = setup([FEEDS[0] as FeedConfig]);
    await poller.pollDue();
    server.overrides.set("callabike/station_status", () => new Response("x", { status: 503 }));
    clock.advance(241);
    await poller.pollDue();
    const st = store.status()[0];
    expect(st?.error).toBe("station_status: HTTP 503");
    expect(st?.stations).toBe(5);
    const fails = () =>
      server.calls.filter((c) => c.url.endsWith("callabike/station_status")).length;
    expect(fails()).toBe(2);
    clock.advance(30);
    await poller.pollDue();
    expect(fails()).toBe(2); // first failure: retry after 60 s
    clock.advance(31);
    await poller.pollDue();
    expect(fails()).toBe(3);
    clock.advance(61);
    await poller.pollDue();
    expect(fails()).toBe(3); // second failure: 120 s
    clock.advance(60);
    await poller.pollDue();
    expect(fails()).toBe(4);
    server.overrides.delete("callabike/station_status");
    clock.advance(241);
    await poller.pollDue();
    expect(store.status()[0]?.error).toBeUndefined();
  });

  it("rejects oversized responses and invalid JSON", async () => {
    const { server, store, poller } = setup([FEEDS[1] as FeedConfig], { maxBytes: 20_000 });
    server.overrides.set("nextbikele/station_status", () => new Response("{nope"));
    await poller.pollDue();
    const err = store.status()[0]?.error ?? "";
    expect(err).toContain("geofencing_zones: response larger than 20000 bytes");
    expect(err).toContain("station_status:");
  });

  it("a failing discovery is an error without data", async () => {
    const { server, store, poller } = setup([FEEDS[2] as FeedConfig]);
    server.overrides.set("esel/gbfs", () => new Response("", { status: 404 }));
    await poller.pollDue();
    expect(store.status()).toEqual([
      { feedId: "esel", vehicles: 0, stations: 0, zones: 0, error: "gbfs: HTTP 404" },
    ]);
  });

  it("saves a snapshot that GbfsStore.fromSnapshot serves", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gbfs-save-"));
    const { store, poller } = setup(FEEDS, { saveDir: dir });
    await poller.pollDue();
    await poller.saveManifest();
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    expect(Object.keys(manifest.feeds[1].files)).toContain("free_bike_status");
    const snap = await GbfsStore.fromSnapshot(dir);
    expect(snap.status()).toEqual(store.status());
    expect(snap.pickupsNear(51.3446, 12.3796, 300)).toEqual(
      store.pickupsNear(51.3446, 12.3796, 300),
    );
  });

  it("start/stop", async () => {
    const { store, poller } = setup([FEEDS[2] as FeedConfig], { tickMs: 10 });
    poller.start();
    await new Promise((r) => setTimeout(r, 50));
    await poller.stop();
    expect(store.status()[0]?.vehicles).toBe(5);
  });
});

describe("loadFeedList", () => {
  it("validates ids and urls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gbfs-list-"));
    const p = join(dir, "feeds.json");
    writeFileSync(p, JSON.stringify([{ id: "teilautoschwäbischhall", url: "https://a.b/gbfs" }]));
    expect(await loadFeedList(p)).toEqual([
      { id: "teilautoschwäbischhall", url: "https://a.b/gbfs" },
    ]);
    expect(() => validateFeedList({})).toThrow(/array/);
    expect(() => validateFeedList([{ id: "../x", url: "https://a.b" }])).toThrow(/id/);
    expect(() => validateFeedList([{ id: "a", url: "ftp://a.b" }])).toThrow(/http/);
    expect(() =>
      validateFeedList([
        { id: "a", url: "https://a.b" },
        { id: "a", url: "https://a.c" },
      ]),
    ).toThrow(/duplicate/);
  });
});
