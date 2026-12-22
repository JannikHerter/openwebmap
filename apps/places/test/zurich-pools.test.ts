import { expect, it } from "vitest";
import { createApp } from "../src/server.ts";
import { poolReadings, ZurichPools } from "../src/zurich-pools.ts";

// Sportamt Stadt Zürich, crowd-monitor.csv (CC0), 2026-12-20. Dates/counts varied below.
const header = "retrievaltime,name,currentfill,occupancy_icons,uid";
const row = "2026-12-20 10:32:28.512365+01:00,Hallenbad City,88,●●○○,SSD-4";
const now = Date.parse("2026-12-20T09:40Z");

it("keeps the city's levels and timestamps and excludes outdoor, mismatched and bad readings", () => {
  const csv = [
    header,
    row,
    "2026-12-20 10:32:17.462232+01:00,Freibad Heuried,65,●○○○,fb012",
    row.replace("SSD-4", "SSD-7"),
  ].join("\r\n");
  expect([...poolReadings(csv, now)]).toEqual([
    ["SSD-4", { count: 88, level: 2, updated: "2026-12-20T09:32:28.512Z" }],
  ]);
  expect(poolReadings(csv, now - 600_000).size).toBe(0);
  expect(poolReadings(csv, now + 30 * 60_000).size).toBe(0);
  expect(poolReadings(csv.replace("88", ""), now).size).toBe(0);
  expect(poolReadings(csv.replace("●●○○", "●○●○"), now).size).toBe(0);
});

it("serves live readings first, then hourly counts independent of card views, even after expiry", async () => {
  const pools = new ZurichPools();
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {} as never,
    pools,
  });
  const first = row.replace("12-20", "12-06");
  const next = row.replace("12-20", "12-13").replace("88", "188");
  const week = 7 * 86400_000;
  for (const [sample, time] of [
    [first, now - 2 * week],
    [next, now - week],
  ] as const) {
    pools.ingest(`${header}\n${sample}`, time);
    const recorded = pools.history.serialize();
    const restarted = new ZurichPools();
    restarted.history.load(recorded);
    restarted.ingest(`${header}\n${sample}`, time);
    expect(restarted.history.serialize()).toBe(recorded);
    expect(restarted.snapshot(time)).toEqual(pools.snapshot(time));
    expect(pools.snapshot(time)["SSD-4"]?.typical).toBeUndefined();
  }
  pools.ingest(`${header}\n${row}`, now);
  const city = pools.snapshot(now)["SSD-4"];
  expect(city?.live?.count).toBe(88);
  expect(city?.typical?.week[6]?.[10]).toBe(142);
  expect(pools.snapshot(now + 30 * 60_000)["SSD-4"]).toEqual({ typical: city?.typical });
  const before = pools.history.serialize();
  const response = await app.request("/v1/zurich-pools");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ "SSD-4": { typical: { id: "SSD-4" } } });
  expect(pools.history.serialize()).toBe(before);
});
