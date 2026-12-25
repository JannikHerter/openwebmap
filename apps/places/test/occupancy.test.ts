import { expect, it } from "vitest";
import { type OccupancyPublisher, OccupancyStore } from "../src/occupancy/store.ts";
import { zurichPools } from "../src/occupancy/zurich.ts";
import { createApp } from "../src/server.ts";

// Sportamt Stadt Zürich, crowd-monitor.csv (CC0), 2026-12-20. Dates/counts varied below.
const header = "retrievaltime,name,currentfill,occupancy_icons,uid";
const row = "2026-12-20 10:32:28.512365+01:00,Hallenbad City,88,●●○○,SSD-4";
const now = Date.parse("2026-12-20T09:40Z");
const WEEK = 7 * 86400_000;
const CITY = "w10696509";

it("reads Zürich's levels and timestamps and excludes outdoor, mismatched and bad rows", () => {
  const csv = [
    header,
    row,
    "2026-12-20 10:32:17.462232+01:00,Freibad Heuried,65,●○○○,fb012",
    row.replace("SSD-4", "SSD-7"),
  ].join("\r\n");
  const at = Date.parse("2026-12-20T09:32:28.512Z");
  expect(zurichPools.parse(csv)).toEqual([
    { id: "SSD-4", at, count: 88, level: { value: 2, of: 4 } },
  ]);
  expect(zurichPools.parse(csv.replace("88", ""))).toEqual([]);
  expect(zurichPools.parse(csv.replace("●●○○", "●○●○"))).toEqual([]);
  expect(zurichPools.parse(csv.replace("uid", "id"))).toEqual([]);
});

it("takes only fresh readings", () => {
  const store = new OccupancyStore([zurichPools]);
  const csv = `${header}\n${row}`;
  expect(() => store.ingest(zurichPools, csv, now - 600_000)).toThrow("no fresh readings");
  expect(() => store.ingest(zurichPools, csv, now + 30 * 60_000)).toThrow("no fresh readings");
  expect(store.snapshot(now)).toEqual({ venues: {} });
});

it("serves live readings first, then hourly counts independent of card views, even after expiry", async () => {
  const store = new OccupancyStore([zurichPools]);
  const first = row.replace("12-20", "12-06");
  const next = row.replace("12-20", "12-13").replace("88", "188");
  for (const [sample, time] of [
    [first, now - 2 * WEEK],
    [next, now - WEEK],
  ] as const) {
    store.ingest(zurichPools, `${header}\n${sample}`, time);
    const recorded = store.history.serialize();
    const restarted = new OccupancyStore([zurichPools]);
    restarted.history.load(recorded);
    restarted.ingest(zurichPools, `${header}\n${sample}`, time);
    expect(restarted.history.serialize()).toBe(recorded);
    expect(restarted.snapshot(time)).toEqual(store.snapshot(time));
    expect(store.snapshot(time).venues[CITY]?.typical).toBeUndefined();
  }
  store.ingest(zurichPools, `${header}\n${row}`, now);
  const city = store.snapshot(now).venues[CITY];
  expect(city).toMatchObject({
    source: "Sportamt Stadt Zürich (CC0)",
    timeZone: "Europe/Zurich",
    live: { count: 88, level: { value: 2, of: 4 }, until: "2026-12-20T10:02:28.512Z" },
  });
  expect(city?.typical?.week[6]?.[10]).toBe(142);
  expect(store.snapshot(now + 30 * 60_000).venues[CITY]).toEqual({ ...city, live: undefined });
  const before = store.history.serialize();
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {} as never,
    occupancy: store,
  });
  const response = await app.request("/v1/occupancy");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    venues: { [CITY]: { typical: { id: "zurich:SSD-4" } } },
  });
  expect(store.history.serialize()).toBe(before);
});

it("adds a publisher with its own credit, clock and no scale beside the others", () => {
  const library: OccupancyPublisher = {
    id: "library",
    feed: "zurich",
    source: "University (CC BY 4.0)",
    timeZone: "Europe/London",
    url: "https://example.org/seats",
    intervalMs: 5 * 60_000,
    venues: new Map([["SSD-4", "n123"]]), // the same feed id as another publisher's
    parse: (body) => JSON.parse(body),
  };
  const store = new OccupancyStore([zurichPools, library]);
  store.ingest(zurichPools, `${header}\n${row}`, now);
  for (const weeks of [2, 1, 0]) {
    const at = now - weeks * WEEK;
    store.ingest(
      library,
      JSON.stringify([
        { id: "SSD-4", at, count: 7 },
        { id: "x", at, count: 1 },
      ]),
      at,
    );
  }
  const { venues } = store.snapshot(now);
  expect(Object.keys(venues)).toEqual([CITY, "n123"]);
  expect(venues[CITY]?.live?.count).toBe(88);
  const { n123 } = venues;
  expect(n123).toMatchObject({ source: library.source, timeZone: library.timeZone });
  expect(n123?.live).toEqual({
    count: 7,
    updated: new Date(now).toISOString(),
    until: new Date(now + 10 * 60_000).toISOString(),
  });
  // 09:40 UTC is 9 o'clock in London, 10 in the region
  expect(n123?.typical?.week[6]?.slice(9, 11)).toEqual([7, null]);
});
