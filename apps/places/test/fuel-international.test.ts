import type { FuelResponse } from "@openwebmap/shared";
import { afterEach, expect, it, vi } from "vitest";
import { FUEL_FEEDS, type FuelFeed } from "../src/fuel/feeds.ts";
import { PackedStations } from "../src/fuel/packed.ts";
import { FuelStore } from "../src/fuel/store.ts";
import { createApp } from "../src/server.ts";

// Hand-written in the four station feeds' formats. All times are instants.
const now = Date.parse("2026-07-12T10:00:00Z");
const current = "2026-07-12T09:30:00Z";
const old = "2026-06-01T10:00:00Z";
const hour = 3600_000;
const feed = (id: string) => FUEL_FEEDS.find((f) => f.id === id) as FuelFeed;
function packed(id: string, ...files: unknown[]) {
  const f = feed(id);
  return new PackedStations(
    f,
    f.read(
      files.map((file) => Buffer.from(JSON.stringify(file))),
      now,
    ),
  );
}
const all = (stations: PackedStations, at = now) => stations.inBbox(-180, -90, 180, 90, at);
afterEach(() => void vi.useRealTimers());

const price = (fuel_type: string, price: number, price_change_effective_timestamp = current) => ({
  fuel_type,
  price,
  price_change_effective_timestamp,
  price_last_updated: current,
});
const gb = {
  node_id: "a".repeat(64),
  name: "Garage",
  brand: "Petrol",
  lat: 54.6,
  lon: -5.93,
  isActive: true,
  is_temporarily_closed: false,
  is_permanently_closed: false,
  no_recent_fuel: false,
  prices: [
    price("E10", 134.9),
    price("E5", 154.9, old),
    price("B7_STANDARD", 163.9),
    price("B7_PREMIUM", 180),
  ],
};
const meta = { total: 1, lastUpdated: { stations: current, prices: current } };

it("checks both UK syncs and the current station, converts pence and dates prices by effect", () => {
  const read = (row: object) => all(packed("gb", { stations: [{ ...gb, ...row }], meta }));
  expect(read({})).toMatchObject([{ currency: "GBP", updated: "2026-07-12T10:30+01:00" }]);
  expect(read({})[0]?.prices).toEqual({ e10: 1.349, diesel: 1.639 });
  for (const change of [
    { is_temporarily_closed: true },
    { is_permanently_closed: true },
    { isActive: false },
    { no_recent_fuel: true },
    { brand: "Costco" },
    { lon: -6.26, lat: 53.35 },
    { prices: [price("E10", 15.8), price("E5", 158, "2026-07-12T11:00:00Z")] },
  ])
    expect(read(change)).toEqual([]);
  for (const key of ["stations", "prices"])
    expect(
      packed("gb", {
        stations: [gb],
        meta: { ...meta, lastUpdated: { ...meta.lastUpdated, [key]: old } },
      }).count,
    ).toBe(0);
});

it("only sends pounds to clients that understand currencies and credits, and expires a stalled UK feed", async () => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  const store = new FuelStore(
    "test",
    (async () => Response.json({ stations: [gb], meta })) as unknown as typeof fetch,
    () => ["gb"],
    [feed("gb")],
  );
  await store.refreshFeeds(() => {});
  const app = createApp({
    images: {} as never,
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    fuel: store,
  } as never);
  const ask = async (query: string) =>
    (await (await app.request(`/v1/fuel?bbox=-6,54.5,-5.9,54.7${query}`)).json()) as FuelResponse;
  for (const query of ["", "&credits=1", "&currencies=1"])
    expect((await ask(query)).stations).toEqual([]);
  const query = "&credits=1&currencies=1";
  expect(await ask(query)).toMatchObject({
    stations: [{ currency: "GBP", prices: { e10: 1.349 } }],
    sources: { gb: { name: expect.stringContaining("OGL 3.0") } },
  });
  vi.setSystemTime(now + 6 * hour);
  expect((await ask(query)).stations).toEqual([]);
});

it("uses Romanian source times per litre, including mixed EV sites, and expires products independently", () => {
  const fuel = {
    price: 10.19,
    unit: "lei/L",
    updated_at: current,
    source_updated_at: "2026-07-12T12:05:04+03:00",
  };
  const row = {
    id: 127,
    name: "Stația",
    lat: 46.16699,
    lng: 20.73536,
    is_ev: true,
    prices: {
      DIESEL_STANDARD: fuel,
      GASOLINE_STANDARD: { ...fuel, price: 8.94, source_updated_at: "2026-07-11T12:00:00Z" },
      LPG: { ...fuel, price: 4, source_updated_at: old },
      DIESEL_PREMIUM: fuel,
      AC: { ...fuel, unit: "lei/kWh" },
    },
  };
  const read = (data: unknown[]) =>
    packed("ro", { data, count: data.length, returned: data.length, generated_at: current });
  const stations = read([row]);
  expect(all(stations)[0]?.prices).toEqual({ diesel: 10.19, petrol: 8.94 });
  expect(all(stations, now + 3 * hour)[0]?.prices).toEqual({ diesel: 10.19 });
  expect(all(stations, now + 24 * hour)).toEqual([]);
  expect(stations.freshCount(now + 3 * hour)).toBe(1);
  expect(stations.freshCount(now + 24 * hour)).toBe(0);
  expect(read([row, { ...row, id: 128 }]).count).toBe(0);
  expect(read([{ ...row, prices: { DIESEL_STANDARD: { ...fuel, unit: "lei/kWh" } } }]).count).toBe(
    0,
  );
});

it("dates Cyprus by fuel snapshot, excludes flags, missing points, stale fuels and heating oil", () => {
  const s = {
    id: "013kua6",
    brand: "EKO",
    lat: 35.035846,
    lng: 33.977612,
    flags: [],
    prices: { "unleaded-95": 1.466, "unleaded-98": 1.535, diesel: 1.769, "heating-oil": 1.16 },
  };
  const fuel = { lastUpdated: current, stale: false };
  const cy = packed("cy", {
    licence: "CC BY-SA 4.0",
    currency: "EUR",
    unit: "litre",
    stations: [s, { ...s, id: "missing", lat: null }, { ...s, id: "flag", flags: ["implausible"] }],
    fuels: {
      "unleaded-95": fuel,
      "unleaded-98": { ...fuel, stale: true },
      diesel: { ...fuel, lastUpdated: "2026-07-12T09:32:00Z" },
      "heating-oil": fuel,
    },
  });
  expect(all(cy)).toMatchObject([
    {
      currency: "EUR",
      updated: "2026-07-12T12:32+03:00",
      times: { petrol: "2026-07-12T12:30+03:00" },
    },
  ]);
  expect(all(cy)[0]?.prices).toEqual({ petrol: 1.466, diesel: 1.769 });
  expect(all(cy, now + 36 * hour)).toEqual([]);
});

it("pins the Iceland snapshot to its automated price revision and preserves ISK above 65.535", () => {
  const sha = "a".repeat(40);
  const revision = [
    { sha, commit: { message: "auto.prices.update.min.2026-07-12", committer: { date: current } } },
  ];
  const url = feed("is").urls[1];
  expect(typeof url === "function" && url([Buffer.from(JSON.stringify(revision))])).toContain(
    `/${sha}/vaktin/gas.min.json`,
  );
  const s = {
    key: "ao_000",
    name: "Baldursnes",
    company: "Atlantsolía",
    geo: { lat: 65.69913, lon: -18.135231 },
    bensin95: 232.1,
    diesel: 300.9,
    diesel_discount: 290.9,
  };
  const stations = packed("is", revision, {
    stations: [s, { ...s, key: "co_000", company: "Costco Iceland" }],
  });
  expect(all(stations)).toMatchObject([
    {
      currency: "ISK",
      prices: { petrol: 232.1, diesel: 300.9 },
      updated: "2026-07-12T09:30+00:00",
    },
  ]);
  expect(all(stations, now + 72 * hour)).toEqual([]);
  expect(feed("is").source.notice).toContain("Copyright (c) 2016 gasvaktin");
});

it("a start just before Cyprus publishes still picks up the next two daily editions", async () => {
  const day = 24 * hour;
  const start = now - 5 * hour;
  const edition = start + hour;
  vi.useFakeTimers({ now: start, toFake: ["Date"] });
  let calls = 0;
  const cy = {
    ...feed("cy"),
    read: () => [
      {
        id: "a",
        name: "A",
        lngLat: [33, 35] as [number, number],
        prices: { diesel: 1.75 },
        times: { diesel: edition + (calls - 2) * day },
      },
    ],
  };
  const store = new FuelStore(
    "test",
    (async () => {
      calls++;
      return new Response();
    }) as unknown as typeof fetch,
    () => ["cy"],
    [cy],
  );
  for (const time of [start, edition + 2 * hour, edition + 18 * hour, edition + day + 2 * hour]) {
    vi.setSystemTime(time);
    await store.refreshFeeds(() => {});
    expect(store.inBbox(32, 34, 34, 36, true, true).stations).toHaveLength(1);
  }
  expect(calls).toBe(3);
});
