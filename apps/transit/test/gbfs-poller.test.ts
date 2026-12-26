import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  type FeedMemory,
  GbfsPoller,
  type HeaderValue,
  leftOut,
  loadFeedList,
  validateFeedList,
} from "../src/gbfs/poller.ts";
import { sharingMap } from "../src/gbfs/sharing.ts";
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

/** What a plan at the place sees. */
const pickups = async (store: GbfsStore, lat: number, lon: number, radiusM: number) => {
  await store.freshen([{ lat, lon, radiusM }]);
  return (await store.near([{ lat, lon, radiusM }])).pickupsNear(lat, lon, radiusM);
};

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
    expect((await pickups(store, 51.3446, 12.3796, 300)).length).toBeGreaterThan(0);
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
    expect(later.filter((u) => u.endsWith("callabike/station_information"))).toHaveLength(1); // ttl 1 day
  });

  it("never asks for a file before its ttl is over, however long that is", async () => {
    const { clock, server, poller } = setup([FEEDS[0] as FeedConfig]);
    await poller.pollDue();
    const asked = () => server.calls.filter((c) => c.url.endsWith("/station_information")).length;
    clock.advance(86_300); // ttl 86400
    await poller.pollDue();
    expect(asked()).toBe(1);
    clock.advance(200);
    await poller.pollDue();
    expect(asked()).toBe(2);
  });

  it("looks at a feed nobody plans near only every idleIntervalS", async () => {
    const [, nextbike, esel] = FEEDS as [FeedConfig, FeedConfig, FeedConfig];
    const { clock, server, store, poller } = setup([nextbike, esel], {
      idleIntervalS: 21_600,
      hotS: 1200,
      staticIntervalS: 3600,
      tickMs: 1,
    });
    store.pollOnDemand((ids) => poller.want(ids), 1200);
    const since = (n: number) => server.calls.slice(n).map((c) => c.url.split("/").slice(-1)[0]);
    poller.start();
    onTestFinished(() => poller.stop());
    await vi.waitFor(() => expect(store.status().every((s) => s.lastUpdate)).toBe(true));
    expect(store.status().map((s) => s.idle)).toEqual([true, true]);
    await poller.want([]);
    let n = server.calls.length;

    // an hour later somebody plans in Leipzig: its two live files first, and the plan has them
    clock.advance(3700);
    expect((await pickups(store, 51.3446, 12.3796, 300)).length).toBe(0); // (frozen fixture)
    expect(since(n).slice(0, 2)).toEqual(["station_status.json", "free_bike_status.json"]);
    expect(server.calls.slice(n).every((c) => c.url.includes("nextbike"))).toBe(true);
    expect(store.status().map((s) => s.idle)).toEqual([undefined, true]);

    // the next minutes: only what changes, at its ttl
    await vi.waitFor(() => expect(since(n)).toContain("station_information.json"));
    await poller.pollDue();
    n = server.calls.length;
    clock.advance(61);
    await poller.pollDue();
    expect(since(n)).toEqual(["station_status.json", "free_bike_status.json"]);

    // nobody asks any more
    clock.advance(1200);
    n = server.calls.length;
    await poller.pollDue();
    expect(since(n)).toEqual([]);
    expect(store.status().map((s) => s.idle)).toEqual([true, true]);
    clock.advance(21_600);
    await poller.pollDue();
    expect(new Set(since(n))).toContain("vehicle_status.json");
  });

  it("a station card and repeated pans wake only the local feed, once per ttl", async () => {
    const { clock, server, store, poller } = setup(FEEDS, {
      idleIntervalS: 21_600,
      hotS: 1200,
      staticIntervalS: 3600,
      tickMs: 1,
    });
    store.pollOnDemand((ids) => poller.want(ids), 1200);
    poller.start();
    onTestFinished(() => poller.stop());
    await vi.waitFor(() => expect(store.status().every((s) => s.lastUpdate)).toBe(true));
    await poller.want([]);
    const n = server.calls.length;
    clock.advance(1000);
    const credits = new Map(FEEDS.map((f) => [f.id, { name: f.id, licence: "CC0" }]));
    const station = JSON.parse(fixtureText("nextbikele", "station_information")).data.stations[0];
    const view = (q: string) =>
      sharingMap(
        store,
        credits,
        { lat: station.lat, lon: station.lon, radiusM: q ? 50 : 800 },
        new URLSearchParams(q),
        new AbortController().signal,
      );
    await view(`card=bike&brand=nextbike&ref=${station.station_id}`);
    const calls = () => server.calls.slice(n).map((c) => c.url.split("/").pop());
    expect(calls()).toEqual(["station_status.json", "free_bike_status.json"]);
    clock.advance(59);
    await Promise.all([view(""), view(""), view("")]);
    await poller.pollDue();
    expect(calls()).toHaveLength(2);
    clock.advance(1);
    await poller.pollDue();
    expect(calls()).toEqual([
      "station_status.json",
      "free_bike_status.json",
      "station_status.json",
      "free_bike_status.json",
    ]);
  });

  it("lets time pass between two requests to one host, not for a feed somebody waits for", async () => {
    const at: number[] = [];
    const url = (n: number) => `https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_${n}/gbfs.json`;
    const { server, poller } = setup(
      [1, 2, 3].map((n) => ({ id: `nextbike${n}`, url: url(n) })),
      { hostGapMs: 40, now: Date.now },
    );
    const inner = server.fetch;
    const opts = (poller as unknown as { opts: { fetch: typeof fetch } }).opts;
    opts.fetch = (...a) => {
      at.push(Date.now());
      return inner(...a);
    };
    const start = Date.now();
    await poller.pollDue();
    // (three times the seven files, but the two that systems may share only once)
    expect(at.length).toBe(17);
    // (from the start, not from the first request: on a busy machine that one may be late, and
    // the others keep their turns. A timer is never more than its rounding early)
    expect((at.at(-1) as number) - start).toBeGreaterThanOrEqual(16 * 40 - 5);
  });

  it("sends a feed's header with every request, and to nobody else", async () => {
    const list = [
      { ...(FEEDS[2] as FeedConfig), header: "X-Client" },
      { ...(FEEDS[1] as FeedConfig) },
    ];
    // without a value the feed is off: it isn't asked at all
    expect(validateFeedList(list).map((f) => f.id)).toEqual(["nextbikele"]);
    const origin = new URL((FEEDS[2] as FeedConfig).url).origin;
    const unusable: Array<Record<string, HeaderValue>> = [
      { "X-Client": { origin, value: "" } },
      { "X-Other": { origin, value: "a" } },
      // meant for another publisher
      { "X-Client": { origin: "https://other.example", value: "a" } },
      // (fetch would quote it in its error)
      { "X-Client": { origin, value: "a@example.org\nb" } },
    ];
    for (const headers of unusable)
      expect(validateFeedList(list, headers).map((f) => f.id)).toEqual(["nextbikele"]);
    const { server, poller } = setup(
      validateFeedList(list, { "X-Client": { origin, value: "somebody-app" } }),
    );
    await poller.pollDue();
    const sent = (host: string) =>
      new Set(server.calls.filter((c) => c.url.includes(host)).map((c) => c.headers["X-Client"]));
    expect(sent("esel.ac")).toEqual(new Set(["somebody-app"]));
    expect(sent("nextbike.net")).toEqual(new Set([undefined]));
  });

  it("doesn't take a feed's header to another server of its domain", async () => {
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      asked.push(url);
      if (url.endsWith("/moved"))
        return new Response(null, {
          status: 302,
          headers: { location: "https://b.example.org/moved" },
        });
      const feeds = [
        { name: "system_information", url: "https://b.example.org/info" },
        { name: "vehicle_types", url: "https://example.org:8443/types" },
        { name: "station_information", url: "https://example.org/moved" },
      ];
      return Response.json({ last_updated: 0, ttl: 60, version: "2.3", data: { en: { feeds } } });
    }) as typeof globalThis.fetch;
    const store = new GbfsStore();
    const feed = { id: "a", url: "https://example.org/gbfs", headers: { Authorization: "me" } };
    await new GbfsPoller({ feeds: [feed], store, userAgent: "test", fetch }).pollDue();
    expect(asked).toEqual(["https://example.org/gbfs", "https://example.org/moved"]);
    expect(store.status()[0]?.error).toContain("on another server");
  });

  it("asks once for a file that several systems list, however many they are", async () => {
    const feeds = ["a", "b", "c"].map((id) => ({
      id,
      url: `https://gbfs.example.org/${id}/gbfs.json`,
    }));
    let types = 0;
    let known = 0;
    let version = 1;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const [, id = "", file] = new URL(url).pathname.split("/");
      const json = (data: unknown, ttl: number, headers = {}) =>
        new Response(JSON.stringify({ last_updated: 0, ttl, version: "2.3", data }), { headers });
      if (id === "all.json") {
        types++;
        const etag = `"${version}"`;
        if (new Headers(init?.headers).get("If-None-Match") === etag) {
          known++;
          return new Response(null, { status: 304 });
        }
        const vehicle_types = Array.from({ length: version }, (_, i) => ({
          vehicle_type_id: `t${i}`,
          form_factor: "bicycle",
          propulsion_type: "human",
        }));
        return json({ vehicle_types }, 300, { etag });
      }
      if (file === "gbfs.json") {
        const files = [
          { name: "vehicle_types", url: "https://gbfs.example.org/all.json" },
          { name: "station_status", url: `https://gbfs.example.org/${id}/station_status.json` },
        ];
        return json({ en: { feeds: files } }, 60);
      }
      return json({ stations: [] }, 60);
    }) as typeof globalThis.fetch;
    const { clock, store, poller } = setup(feeds, { fetch });
    await poller.pollDue();
    expect(types).toBe(1);
    expect(store.status().map((s) => s.error)).toEqual([undefined, undefined, undefined]);
    for (let i = 0; i < 4; i++) {
      clock.advance(61);
      await poller.pollDue();
    }
    expect(types).toBe(1);
    // the ttl is over: one asks for all, whether or not it has changed
    clock.advance(61);
    await poller.pollDue();
    expect([types, known]).toEqual([2, 1]);
    version = 2;
    clock.advance(301);
    await poller.pollDue();
    expect([types, known]).toEqual([3, 1]);
    clock.advance(301);
    await poller.pollDue();
    expect([types, known]).toEqual([4, 2]);
    expect(store.status().map((s) => s.error)).toEqual([undefined, undefined, undefined]);
  });

  it("looks for a live file's new address when the old one is gone", async () => {
    const { clock, server, poller } = setup([FEEDS[1] as FeedConfig], { staticIntervalS: 3600 });
    await poller.pollDue();
    server.overrides.set("nextbikele/station_status", () => new Response(null, { status: 404 }));
    clock.advance(61);
    const n = server.calls.length;
    await poller.pollDue();
    expect(server.calls.slice(n).filter((c) => c.url.endsWith("/gbfs.json"))).toHaveLength(1);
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
    // still "not modified" 15 min after last_updated: a frozen feed, vehicles dropped
    expect(store.status()[0]?.vehicles).toBe(0);
    expect(store.status()[0]?.stations).toBe(4);
  });

  it("takes a file with the same bytes as a 304, and tells the store about a file that is gone", async () => {
    const { clock, server, store, poller } = setup([FEEDS[1] as FeedConfig]);
    const update = vi.spyOn(store, "update");
    await poller.pollDue();
    clock.advance(61);
    await poller.pollDue();
    // no ETag matched, the server sent everything again: only the times are news
    expect(Object.keys(update.mock.calls[0]?.[1].parts ?? {})).toHaveLength(6);
    expect(update.mock.calls[1]?.[1].parts).toEqual({});
    expect(store.status()[0]).toMatchObject({ vehicles: 12, stations: 4 });
    const gbfs = JSON.parse(fixtureText("nextbikele", "gbfs"));
    const lang = Object.values(gbfs.data)[0] as { feeds: Array<{ name: string }> };
    lang.feeds = lang.feeds.filter((f) => f.name !== "free_bike_status");
    server.overrides.set("nextbikele/gbfs", () => new Response(JSON.stringify(gbfs)));
    clock.advance(3600);
    await poller.pollDue();
    expect(store.status()[0]).toMatchObject({ vehicles: 0, stations: 4 });
  });

  it("asks many feeds at once, but one publisher for only a few", async () => {
    const feeds = Array.from({ length: 40 }, (_, i) => ({
      id: `f${i}`,
      url: `https://${i < 20 ? "big" : `p${i}`}.example/${i}/gbfs.json`,
    }));
    const open = new Map<string, number>();
    const most = new Map<string, number>();
    const count = (key: string, n: number) => {
      open.set(key, (open.get(key) ?? 0) + n);
      most.set(key, Math.max(most.get(key) ?? 0, open.get(key) ?? 0));
    };
    const poller = new GbfsPoller({
      feeds,
      store: new GbfsStore(),
      userAgent: "OpenWebMap-test",
      concurrency: 10,
      fetch: (async (url: string) => {
        const { host } = new URL(url);
        for (const key of [host, "all"]) count(key, 1);
        await Promise.resolve();
        for (const key of [host, "all"]) count(key, -1);
        return new Response("", { status: 404 });
      }) as typeof globalThis.fetch,
    });
    await poller.pollDue();
    expect(most.get("big.example")).toBe(4);
    expect(most.get("all")).toBe(10);
  });

  it("a publisher that hangs doesn't hold up the others", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const feeds = Array.from({ length: 110 }, (_, i) => ({
      id: `f${i}`,
      url: `https://${i < 100 ? "hangs" : `p${i}`}.example/${i}/gbfs.json`,
    }));
    const asked: string[] = [];
    let hangs = false;
    const poller = new GbfsPoller({
      feeds,
      store: new GbfsStore(),
      userAgent: "OpenWebMap-test",
      fetch: (async (url: string) => {
        if (hangs && url.includes("hangs")) return new Promise(() => {});
        asked.push(url);
        return new Response("", { status: 404 });
      }) as typeof globalThis.fetch,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(new Set(asked).size).toBe(110);
    asked.length = 0;
    hangs = true;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(new Set(asked).size).toBe(10);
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
    // JSON.parse messages quote the body; we don't pass them on
    expect(err).toContain("station_status: invalid JSON");
    expect(err).not.toContain("nope");
  });

  it("keeps validators only of files that parsed: a broken 200 is not answered with 304 later", async () => {
    const { clock, server, store, poller } = setup([FEEDS[1] as FeedConfig]);
    await poller.pollDue();
    const seen: Array<string | undefined> = [];
    let body = "{broken";
    server.overrides.set("nextbikele/station_status", (c) => {
      seen.push(c.headers["If-None-Match"]);
      // a server that answers 304 to its own ETag
      if (c.headers["If-None-Match"] === '"v2"') return new Response(null, { status: 304 });
      return new Response(body, { headers: { etag: '"v2"' } });
    });
    clock.advance(61);
    await poller.pollDue();
    expect(store.status()[0]?.error).toBe("station_status: invalid JSON");
    clock.advance(61);
    await poller.pollDue();
    // still the ETag of the last good response, so the server sends the broken body again
    expect(seen).toEqual(['"nextbikele-station_status"', '"nextbikele-station_status"']);
    expect(store.status()[0]?.error).toBe("station_status: invalid JSON");
    body = fixtureText("nextbikele", "station_status");
    clock.advance(120);
    await poller.pollDue();
    expect(store.status()[0]?.error).toBeUndefined();
    clock.advance(61);
    await poller.pollDue();
    expect(seen.at(-1)).toBe('"v2"');
    expect(store.status()[0]?.error).toBeUndefined();
  });

  it("fetches file URLs only on the feed's domain (no internal hosts, IPs)", async () => {
    const { server, store, poller } = setup([FEEDS[2] as FeedConfig]);
    server.overrides.set(
      "esel/gbfs",
      () =>
        new Response(
          JSON.stringify({
            last_updated: 1795765885,
            data: {
              feeds: [
                { name: "system_information", url: "http://169.254.169.254/latest/meta-data" },
                { name: "vehicle_types", url: "https://valhalla:8002/route" },
                { name: "station_status", url: "https://esel.ac.evil.example/x" },
                { name: "vehicle_status", url: "https://esel.ac/gbfs/vehicle_status.json" },
              ],
            },
          }),
        ),
    );
    await poller.pollDue();
    const urls = server.calls.map((c) => c.url);
    expect(urls).toEqual([
      "https://di.esel.ac/gbfs/gbfs.json",
      "https://esel.ac/gbfs/vehicle_status.json",
    ]);
    const st = store.status()[0];
    expect(st?.vehicles).toBe(5);
    expect(st?.error).toBe(
      "gbfs: file URLs not allowed: system_information (http not allowed), " +
        "vehicle_types (host not allowed), station_status (host outside esel.ac)",
    );
  });

  it("a discovery with only disallowed file URLs is an error", async () => {
    const { server, store, poller } = setup([FEEDS[2] as FeedConfig]);
    server.overrides.set(
      "esel/gbfs",
      () =>
        new Response(
          JSON.stringify({
            data: { feeds: [{ name: "vehicle_status", url: "https://127.0.0.1/x" }] },
          }),
        ),
    );
    await poller.pollDue();
    expect(server.calls).toHaveLength(1);
    expect(store.status()[0]?.error).toBe(
      "gbfs: no allowed file URLs: vehicle_status (IP address not allowed)",
    );
  });

  it("follows redirects by hand, only to allowed URLs", async () => {
    const { server, store } = setup([FEEDS[2] as FeedConfig]);
    const redirect = (location: string) =>
      new Response(null, { status: 302, headers: { location } });
    server.overrides.set("esel/vehicle_status", (c) =>
      c.url.includes("cdn.esel.ac")
        ? new Response(fixtureText("esel", "vehicle_status"))
        : redirect("https://cdn.esel.ac/v2/vehicle_status.json"),
    );
    server.overrides.set("esel/system_information", () => redirect("https://localhost/x"));
    server.overrides.set("esel/geofencing_zones", () => redirect("geofencing_zones.json"));
    server.overrides.set("esel/vehicle_types", () => redirect("http://esel.ac/vehicle_types"));
    const fetch = server.fetch;
    const redirects: Array<RequestInit["redirect"]> = [];
    const poller = new GbfsPoller({
      feeds: [FEEDS[2] as FeedConfig],
      store,
      userAgent: "OpenWebMap-test",
      fetch: ((url: string, init?: RequestInit) => {
        redirects.push(init?.redirect);
        return fetch(url, init);
      }) as typeof globalThis.fetch,
    });
    await poller.pollDue();
    expect(redirects.every((r) => r === "manual")).toBe(true);
    const st = store.status()[0];
    expect(st?.vehicles).toBe(5);
    expect(st?.error).toBe(
      "system_information: redirect not followed: host not allowed; " +
        "vehicle_types: redirect not followed: http not allowed; " +
        "geofencing_zones: too many redirects",
    );
    // a relative Location resolves against the current URL (here: a loop)
    expect(server.calls.filter((c) => c.url.endsWith("geofencing_zones.json"))).toHaveLength(6);
  });

  it("logs a persistent error once, and when it is gone", async () => {
    const lines: string[] = [];
    const { clock, server, poller } = setup([FEEDS[0] as FeedConfig], {
      log: (m) => lines.push(m),
    });
    await poller.pollDue();
    server.overrides.set("callabike/station_status", () => new Response("x", { status: 503 }));
    for (let i = 0; i < 4; i++) {
      clock.advance(1000);
      await poller.pollDue();
    }
    server.overrides.delete("callabike/station_status");
    clock.advance(1000);
    await poller.pollDue();
    expect(lines).toEqual([
      "[gbfs] callabike: station_status: HTTP 503",
      "[gbfs] callabike: ok again",
    ]);
  });

  it("a failing discovery is an error without data", async () => {
    const { server, store, poller } = setup([FEEDS[2] as FeedConfig]);
    server.overrides.set("esel/gbfs", () => new Response("", { status: 404 }));
    await poller.pollDue();
    expect(store.status()).toEqual([
      { feedId: "esel", vehicles: 0, stations: 0, zones: 0, error: "gbfs: HTTP 404" },
    ]);
  });

  it("asks for a status in full once the store may have deleted it, not for the static files", async () => {
    const { clock, server, store, poller } = setup([FEEDS[1] as FeedConfig]);
    // without last_updated only the fetch tells how old it is
    const noTime = JSON.parse(fixtureText("nextbikele", "free_bike_status"));
    delete noTime.last_updated;
    let down = false;
    server.overrides.set("nextbikele/free_bike_status", (c) => {
      if (down) return new Response("", { status: 503 });
      if (c.headers["If-None-Match"]) return new Response(null, { status: 304 });
      return new Response(JSON.stringify(noTime), { headers: { etag: '"same"' } });
    });
    await poller.pollDue();
    down = true;
    for (let s = 0; s < 960; s += 60) {
      clock.advance(60);
      store.dropOld();
      await poller.pollDue();
    }
    expect(store.status()[0]).toMatchObject({ vehicles: 0, stale: true });
    down = false;
    clock.advance(900);
    const before = server.calls.length;
    await poller.pollDue();
    expect(store.status()[0]?.vehicles).toBe(12);
    const conditional = (file: string) =>
      server.calls
        .slice(before)
        .filter((c) => c.url.endsWith(`/${file}.json`))
        .map((c) => "If-None-Match" in c.headers);
    expect(conditional("free_bike_status")).toEqual([false]);
    // and from then on as before
    clock.advance(61);
    await poller.pollDue();
    expect(conditional("free_bike_status")).toEqual([false, true]);
    expect(store.status()[0]?.vehicles).toBe(12);
  });

  it("tells the store which rules a feed has, also one it can't read or mustn't fetch", async () => {
    const { clock, server, store, poller } = setup([FEEDS[1] as FeedConfig]);
    server.overrides.set("nextbikele/geofencing_zones", () => new Response("", { status: 500 }));
    await poller.pollDue();
    expect(store.status()[0]).toMatchObject({ vehicles: 12, incomplete: true });
    expect(await pickups(store, 51.3446, 12.3796, 300)).toEqual([]);
    server.overrides.clear();
    clock.advance(61);
    await poller.pollDue();
    expect(store.status()[0]?.incomplete).toBeUndefined();
    expect((await pickups(store, 51.3446, 12.3796, 300)).length).toBeGreaterThan(0);

    const gbfs = JSON.parse(fixtureText("nextbikele", "gbfs"));
    const lang = Object.values(gbfs.data)[0] as { feeds: Array<{ name: string; url: string }> };
    for (const f of lang.feeds)
      if (f.name === "geofencing_zones") f.url = "https://elsewhere.example/geofencing_zones.json";
    const other = setup([FEEDS[1] as FeedConfig]);
    other.server.overrides.set("nextbikele/gbfs", () => new Response(JSON.stringify(gbfs)));
    await other.poller.pollDue();
    expect(other.store.status()[0]?.incomplete).toBe(true);
  });

  it("the next poller asks nobody sooner than the last one would have, and leaves a feed out", async () => {
    const memory = new Map<string, FeedMemory>();
    const [, nextbike, esel] = FEEDS as [FeedConfig, FeedConfig, FeedConfig];
    const feeds = [nextbike, esel];
    const a = setup(feeds, { remember: (id, m) => memory.set(id, structuredClone(m)) });
    await a.poller.pollDue();
    memory.set(esel.id, leftOut(esel, memory.get(esel.id), a.clock.now() + 3_600_000));
    const { clock, server, store } = a;
    const n = server.calls.length;
    const b = new GbfsPoller({
      feeds,
      store,
      userAgent: "OpenWebMap-test",
      fetch: server.fetch,
      now: clock.now,
      memory,
    });
    await b.pollDue();
    expect(server.calls.length).toBe(n);
    clock.advance(61);
    await b.pollDue();
    expect(server.calls.length).toBeGreaterThan(n);
    expect(server.calls.slice(n).every((c) => c.url.includes("nextbike"))).toBe(true);
    // it still knows the validators, and what the store has
    expect(server.calls.at(-1)?.headers["If-None-Match"]).toBeDefined();
    expect(store.status().map((s) => s.incomplete)).toEqual([undefined, undefined]);
    // a feed that was never read can be left out as well
    const fresh = leftOut(esel, undefined, clock.now() + 60_000);
    const c = setup([esel], { memory: new Map([[esel.id, fresh]]) });
    await c.poller.pollDue();
    expect(c.server.calls).toEqual([]);
  });

  it("asks for live files as often as the publisher says, where their ttl says something else", async () => {
    const feed = { ...(FEEDS[0] as FeedConfig), everyS: 60 };
    const { clock, server, poller } = setup([feed]);
    await poller.pollDue();
    const n = server.calls.length;
    clock.advance(61);
    await poller.pollDue();
    const again = server.calls.slice(n).map((c) => c.url.split("/").pop());
    expect(again).toEqual(["station_status", "vehicle_status"]); // (ttl 240)
  });

  it("start/stop", { timeout: 60_000 }, async () => {
    const { store, poller } = setup([FEEDS[2] as FeedConfig], { tickMs: 10 });
    poller.start();
    await vi.waitFor(() => expect(store.status()[0]?.vehicles).toBe(5), { timeout: 30_000 });
    await poller.stop();
  });
});

describe("loadFeedList", () => {
  it("validates ids and urls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gbfs-list-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const p = join(dir, "feeds.json");
    writeFileSync(p, JSON.stringify([{ id: "teilautoschwäbischhall", url: "https://a.b/gbfs" }]));
    expect(await loadFeedList(p)).toEqual([
      { id: "teilautoschwäbischhall", url: "https://a.b/gbfs" },
    ]);
    const credit = { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" };
    expect(
      validateFeedList([
        { id: "a", url: "https://a.b/", country: "pl", credit },
        { id: "b", url: "https://a.b/", credit: { name: "x", url: "javascript:1" } },
        { id: "c", url: "https://a.b/", credit: 7 },
      ]),
    ).toEqual([
      { id: "a", url: "https://a.b/", country: "pl", credit },
      { id: "b", url: "https://a.b/", credit: { name: "x", licence: "" } },
      { id: "c", url: "https://a.b/" },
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
