import { BUILT_IN_REGION } from "@openwebmap/shared/served-region";
import { afterEach, expect, it, vi } from "vitest";
import { AirGradient, completeHour } from "../src/air/airgradient.ts";
import { setRegion } from "../src/region.ts";
import { createApp } from "../src/server.ts";

const end = Date.parse("2026-12-28T14:00:00Z");
const now = end + 10 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const hour = 3600_000;

// Synthetic observations in the outdoor Map API format. The hourly value need not
// equal the mean of the four quarters, as in the multi-day sample in weather.md.
const current = {
  locationId: 42,
  locationName: "Example",
  longitude: 44.5,
  latitude: 40.2,
  sensorType: "Small Sensor",
  dataSource: "AirGradient",
  measuredAt: iso(now),
  pm25: 88,
};
const detail = {
  ...current,
  ownerId: 54321,
  ownerName: "Volunteer",
  url: null,
  provider: "AirGradient",
  timezone: "Asia/Dubai",
  licenses: ["CC BY-SA 4.0"],
  licenseDetails: [
    { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
  ],
};
const hours = Array.from({ length: 24 }, (_, i) => ({
  timebucket: iso(end - (24 - i) * hour),
  value: 12.8,
}));
const quarters = Array.from({ length: 96 }, (_, i) => ({
  timebucket: iso(end - ((96 - i) * hour) / 4),
  value: 11 + (i % 4),
}));
afterEach(() => setRegion(BUILT_IN_REGION));

it("requires a complete closed hour with four distinct, plausible quarters and a reporting history", () => {
  const value = (data: typeof quarters) => completeHour({ data: hours }, { data }, end);
  expect(value(quarters.slice(24))).toBe(12.8); // exactly 18 hours
  expect(value(quarters.slice(25))).toBeUndefined();
  expect(value(quarters.slice(0, -1))).toBeUndefined();
  const last = { timebucket: iso(end - hour / 4), value: 14 };
  for (const bad of [
    { ...last, value: -1 },
    { ...last, value: 1001 },
    { ...last, timebucket: iso(end) },
    { ...last, timebucket: last.timebucket.slice(0, -1) },
    { ...last, timebucket: iso(end - hour / 2) },
  ])
    expect(value([...quarters.slice(0, -1), bad])).toBeUndefined();
  expect(value([...quarters, last])).toBeUndefined();
  expect(completeHour({ data: hours.slice(0, -1) }, { data: quarters }, end)).toBeUndefined();
  expect(
    completeHour({ data: hours.map((h) => ({ ...h, value: 31 })) }, { data: quarters }, end),
  ).toBeUndefined();
});

it("checks membership and licence anew and only exposes attributed points to opted-in maps", async () => {
  let clock = now;
  let metadata: unknown = detail;
  const request = vi.fn<typeof fetch>(async (url) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.endsWith("/area")) {
      expect(searchParams.get("dataSources")).toBe("AirGradient");
      return Response.json({
        data: [
          current,
          { ...current, locationId: 1, dataSource: "SensorCommunity" },
          { ...current, locationId: 2, latitude: 41.29, longitude: 43.5 }, // Georgia
          { ...current, locationId: 3, measuredAt: iso(now + 1) },
          { ...current, locationId: 4, measuredAt: iso(now - hour) },
          { ...current, locationId: 5, pm25: null },
          { ...current, locationId: 6, sensorType: "Reference" },
        ],
      });
    }
    if (pathname.endsWith("/locations/42")) return Response.json(metadata);
    expect(pathname).toMatch(/\/locations\/42\/measures\/history$/);
    expect(searchParams.get("measure")).toBe("pm25");
    expect(searchParams.get("start")).toBe(iso(end - 24 * hour));
    expect(searchParams.get("end")).toBe(iso(end));
    return Response.json({ data: searchParams.get("bucketSize") === "1h" ? hours : quarters });
  });
  const sensors = new AirGradient("test", request, () => clock);
  await Promise.all([sensors.refresh(), sensors.refresh()]);
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "",
    images: {} as never,
    sensors,
  });
  const get = async (path: string) => (await app.request(`/v1/air${path}`)).json();
  expect(await get("/stations?eea=1&national=1")).toEqual({ stations: [] });
  expect(await get("?lat=40.2&lon=44.5&eea=1&national=1&sensors=1")).toEqual({});
  expect(await get("/stations?sensors=1")).toEqual({
    stations: [],
    databaseLicense: "CC BY-SA 4.0",
    sensors: [
      {
        id: "airgradient:42",
        monitorId: 42,
        name: "Example",
        lon: 44.5,
        lat: 40.2,
        source: "AirGradient",
        contributor: "Volunteer",
        license: "CC BY-SA 4.0",
        provisional: true,
        measuredAt: iso(end),
        components: [{ code: "PM2.5", value: 12.8, unit: "µg/m³" }],
      },
    ],
  });
  expect(sensors.feeds()[0]?.status).toMatchObject({ itemCount: 1, dataAt: iso(end) });
  expect(request).toHaveBeenCalledTimes(4);
  clock = end + 2 * hour + 6 * 60_000; // next poll started at :04 and is still in flight
  expect(sensors.recent()).toHaveLength(1);
  clock = end + 2 * hour + 10 * 60_000 + 1;
  expect(sensors.recent()).toEqual([]);
  clock = now;
  for (const change of [
    { licenses: [] },
    { licenseDetails: [] },
    { licenseDetails: [{ name: "CC BY-SA 4.0", url: "https://example.org" }] },
    { provider: "Other" },
    { locationId: 43 },
    { longitude: 44.6 },
    { url: "https://example.org" },
  ]) {
    metadata = { ...detail, ...change };
    request.mockClear();
    await sensors.refresh();
    expect(sensors.recent()).toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
  }
  setRegion({ ...BUILT_IN_REGION, countries: ["de"] });
  request.mockClear();
  await sensors.refresh();
  expect(request).not.toHaveBeenCalled();
  expect(sensors.feeds()).toEqual([]);
});

it("bounds discovery and stops on rate limiting without serving the old snapshot", async () => {
  let failSecond = false;
  const request = vi.fn<typeof fetch>(async (url) => {
    if (failSecond && String(url).endsWith("/locations/2"))
      return new Response("", { status: 429 });
    const path = new URL(String(url));
    if (path.pathname.endsWith("/area"))
      return Response.json({
        data: Array.from({ length: 100 }, (_, i) => ({ ...current, locationId: i + 1 })),
      });
    if (path.pathname.endsWith("/history"))
      return Response.json({
        data: path.searchParams.get("bucketSize") === "1h" ? hours : quarters,
      });
    return Response.json({
      ...detail,
      locationId: Number(path.pathname.split("/").at(-1)),
      ownerName: null,
    });
  });
  const sensors = new AirGradient("test", request, () => now);
  await sensors.refresh();
  expect(sensors.recent()).toHaveLength(8);
  expect(request).toHaveBeenCalledTimes(25);
  failSecond = true;
  await expect(sensors.refresh()).rejects.toThrow("HTTP 429");
  expect(sensors.recent().map((s) => s.monitorId)).toEqual([1]);
  expect(request).toHaveBeenCalledTimes(30);
  request.mockResolvedValueOnce(new Response("", { status: 429 }));
  await expect(sensors.refresh()).rejects.toThrow("HTTP 429");
  expect(request).toHaveBeenCalledTimes(31);
  expect(sensors.recent()).toEqual([]);
  expect(sensors.feeds()[0]?.status.lastError).toContain("429");
});
