import { describe, expect, it } from "vitest";
import {
  areaOf,
  areaTouches,
  type PackedPart,
  type Part,
  packFeed,
  unpack,
} from "../src/gbfs/packed.ts";
import { pollInWorker } from "../src/gbfs/polling.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import type { ParsedFeed, VehicleStatus } from "../src/gbfs/types.ts";
import { FIXTURE_FEEDS, parsedFixture } from "./gbfs-fixtures.ts";

const NOW = Date.UTC(2026, 10, 27, 8, 0, 0);

/** A system with `n` vehicles in a small grid at the place. */
function system(lat: number, lon: number, n = 1, extra: ParsedFeed = {}): ParsedFeed {
  const vehicles = Array.from({ length: n }, (_, i): VehicleStatus => {
    const at = { lat: lat + (i % 50) * 1e-5, lon: lon + Math.floor(i / 50) * 1e-5 };
    return { id: `v${i}`, ...at, vehicleTypeId: "", isReserved: false, isDisabled: false };
  });
  return { vehicleStatus: vehicles, vehicleStatusAt: NOW, ...extra };
}

describe("packed feeds", () => {
  it("unpack to what was parsed, long lists in order", async () => {
    const feeds = [...FIXTURE_FEEDS.map((f) => parsedFixture(f, NOW)), system(50, 8, 2500)];
    for (const feed of feeds) {
      const { parts, times } = packFeed(feed);
      const back: Record<string, unknown> = { ...times };
      for (const [part, p] of Object.entries(parts))
        if (p) back[part] = await unpack(part as Part, p, pause);
      // all but the vehicles' ids, which nothing asks for
      const vehicleStatus = feed.vehicleStatus?.map(({ id: _, ...v }) => v);
      expect(back).toEqual({ ...feed, vehicleStatus });
    }
  });

  it("an area is its occupied cells, not its box", () => {
    const area = areaOf([{ lat: 48, lon: 8 }, { lat: 54, lon: 14 }, {}]);
    expect(areaTouches(area, [7.9, 47.9, 8, 48])).toBe(true);
    expect(areaTouches(area, [7, 40, 20, 53.99])).toBe(true);
    expect(areaTouches(area, [10, 50, 12, 52])).toBe(false); // inside the box
    expect(areaTouches(area, [8.1, 47, 13.9, 60])).toBe(false);
    expect(areaTouches(area, [-360, 53, 380, 90])).toBe(true); // a circle around the pole
    expect(areaTouches(areaOf([]), [-180, -90, 180, 90])).toBe(false);
  });
});

const pause = async () => {};

describe("GbfsStore.near", () => {
  const cars: ParsedFeed = {
    vehicleTypes: [{ id: "c", name: "", formFactor: "CAR", propulsionType: "COMBUSTION" }],
  };
  const all = { lat: 50, lon: 8, radiusM: 50_000 };
  const feedsAt = async (store: GbfsStore, circle: Parameters<GbfsStore["near"]>[0][number]) =>
    (await store.near([circle]))
      .pickupsNear(circle.lat, circle.lon, circle.radiusM)
      .map((p) => p.feedId);

  it("has the systems near the places, those further away only with cars", async () => {
    const store = new GbfsStore({ now: () => NOW });
    store.update("bikes", packFeed(system(50, 8)));
    store.update("far", packFeed(system(50.3, 8)));
    const car = system(50.3, 8, 1, cars);
    for (const v of car.vehicleStatus ?? []) v.vehicleTypeId = "c";
    store.update("cars", packFeed(car));
    expect(await feedsAt(store, { ...all, radiusM: 1000 })).toEqual(["bikes"]);
    expect(await feedsAt(store, all)).toEqual(["bikes", "far", "cars"]);
    expect(await feedsAt(store, { ...all, cars: true })).toEqual(["cars"]);
  });

  it("a view stays as it was; the next one has what the poll brought", async () => {
    const store = new GbfsStore({ now: () => NOW });
    store.update("a", packFeed({ ...system(50, 8, 3), lastUpdated: 1 }));
    const count = async () => (await feedsAt(store, all)).length;
    const before = await store.near([all]);
    expect(await count()).toBe(3);
    // other files only, twice at once: the vehicles stay
    store.update("a", { parts: {}, times: { vehicleStatusAt: NOW - 3_600_000 } });
    store.update("a", { parts: {}, times: { vehicleStatusAt: NOW } });
    expect(await count()).toBe(3);
    store.update("a", packFeed(system(50, 8, 5)));
    expect(await count()).toBe(5);
    store.update("a", { parts: { vehicleStatus: null }, times: {} });
    expect(await count()).toBe(0);
    expect(before.pickupsNear(50, 8, 50_000)).toHaveLength(3);
  });

  // Packing 34 MB of feeds can take over 5 s on a busy machine.
  it("keeps two large cities built in turns, and never builds one nobody asks for", {
    timeout: 60_000,
  }, async () => {
    const store = new GbfsStore({ now: () => NOW });
    const info = {
      systemId: "s",
      name: "",
      shortName: "",
      operator: "",
      purchaseUrl: "",
      rentalApps: {},
    };
    // (files as large as Oslo's five systems and a larger Berlin's have together)
    const cities = { oslo: [60, 5, 2.8e6], berlin: [52, 2, 5e6], rome: [42, 2, 5e6] } as const;
    /** The systems whose vehicles were unpacked, once for each time. */
    const unpacked: string[] = [];
    for (const [city, [lat, n, size]] of Object.entries(cities)) {
      const systemInformation = { ...info, url: "x".repeat(size) };
      for (let i = 0; i < n; i++) {
        const feed = packFeed(system(lat, 10, 1, { systemInformation }));
        const vehicles = feed.parts.vehicleStatus as PackedPart;
        const { chunks } = vehicles;
        const get = () => {
          unpacked.push(`${city}${i}`);
          return chunks;
        };
        Object.defineProperty(vehicles, "chunks", { get });
        store.update(`${city}${i}`, feed);
      }
    }
    for (let round = 0; round < 3; round++) {
      expect(await feedsAt(store, { lat: 60, lon: 10, radiusM: 1000 })).toHaveLength(5);
      expect(await feedsAt(store, { lat: 52, lon: 10, radiusM: 1000 })).toHaveLength(2);
    }
    const once = ["berlin0", "berlin1", "oslo0", "oslo1", "oslo2", "oslo3", "oslo4"];
    expect(unpacked.sort()).toEqual(once);
  });

  it("answers the same with room for hardly any built system", async () => {
    const [roomy, tight] = [{}, { maxBuiltBytes: 1 }].map((o) => {
      const store = new GbfsStore({ now: () => NOW, ...o });
      for (const f of FIXTURE_FEEDS) store.update(f, packFeed(parsedFixture(f, NOW)));
      return store;
    }) as [GbfsStore, GbfsStore];
    const circle = { lat: 50, lon: 9, radiusM: 700_000 };
    const pickups = async (s: GbfsStore) =>
      (await s.near([circle])).pickupsNear(circle.lat, circle.lon, circle.radiusM);
    const first = await pickups(roomy);
    expect(new Set(first.map((p) => p.feedId)).size).toBe(FIXTURE_FEEDS.length);
    for (const s of [tight, roomy, tight]) expect(await pickups(s)).toEqual(first);
  });
});

describe("pollInWorker", () => {
  it("brings the feeds' state to the store", { timeout: 60_000 }, async () => {
    const store = new GbfsStore();
    // (nothing listens on port 1)
    const feeds = [{ id: "a", url: "http://127.0.0.1:1/gbfs.json" }];
    const worker = pollInWorker({ feeds, userAgent: "test", store, log: () => {} });
    try {
      await expect.poll(() => store.status()[0]?.error, { timeout: 50_000 }).toMatch(/^gbfs: /);
    } finally {
      await worker.stop();
    }
  });
});
