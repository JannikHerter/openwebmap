import { describe, expect, it } from "vitest";
import { DUBLIN_RACKS, withinServiceHours } from "../src/gbfs/bikes.ts";
import { GbfsPoller, validateFeedList } from "../src/gbfs/poller.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import type { MotisItinerary } from "../src/motis.ts";
import { sharingPublishers } from "../src/sharing-credits.ts";

const time = Date.parse("2026-12-27T09:00:00Z");
const base = "https://operator.example/";
const point = { lat: 53.35, lon: -6.25 };
const circle = { ...point, radiusM: 2000 };
const type = { vehicle_type_id: "A", form_factor: "bicycle", propulsion_type: "electric_assist" };
const station = { station_id: "1", name: "One", ...point };
const status = {
  station_id: "1",
  last_reported: time / 1000,
  is_installed: true,
  is_renting: true,
  is_returning: true,
  num_docks_available: 2,
  num_vehicles_available: 1,
  vehicle_types_available: [{ vehicle_type_id: "A", count: 1 }],
};
const bike = {
  vehicle_id: "1",
  vehicle_type_id: "A",
  ...point,
  current_range_meters: 1200,
  is_reserved: false,
  is_disabled: false,
};
const config = {
  id: "bikes",
  name: "Operator",
  systemId: "2066",
  url: `${base}gbfs`,
  credit: { name: "Operator", licence: "CC0", url: base },
};
const deny = { ride_start_allowed: false, ride_end_allowed: false, ride_through_allowed: true };
const allow = {
  ...deny,
  ride_start_allowed: true,
  ride_end_allowed: true,
  vehicle_type_ids: ["A"],
};
function zone(size: number, rule: unknown = allow, x = point.lon) {
  const y = point.lat;
  return {
    properties: { rules: [rule] },
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [x - size, y - size],
            [x - size, y + size],
            [x + size, y + size],
            [x + size, y - size],
            [x - size, y - size],
          ],
        ],
      ],
    },
  };
}
const stand = {
  properties: {
    stand_type: "Sheffield Stand",
    stands_known: "Y",
    no_stands: "2",
    location: "Square",
  },
  geometry: { type: "Point", coordinates: [point.lon, point.lat] },
};

function setup(dublin = false) {
  let clock = time;
  const feeds = validateFeedList([
    { ...config, ...(dublin ? { dublinRacks: true, every: 300 } : { docks: true }) },
  ]);
  const now = () => clock;
  const store = new GbfsStore({ now });
  const data: Record<string, unknown> = {
    system_information: { system_id: config.systemId, name: "City" },
    station_information: { stations: dublin ? [] : [station] },
    station_status: { stations: dublin ? [] : [status] },
    vehicle_types: { vehicle_types: [type, { ...type, vehicle_type_id: "B" }] },
    vehicle_status: { vehicles: [bike] },
  };
  if (dublin)
    data.geofencing_zones = {
      global_rules: [deny],
      geofencing_zones: { type: "FeatureCollection", features: [zone(0.02), zone(0.0001)] },
    };
  const calls: string[] = [];
  const fetch = async (input: string | Request | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === DUBLIN_RACKS)
      return Response.json({
        features: [
          stand,
          stand,
          { ...stand, geometry: { type: "Point", coordinates: [point.lon + 0.005, point.lat] } },
          {
            ...stand,
            properties: { ...stand.properties, review: "Y" },
            geometry: { type: "Point", coordinates: [point.lon + 0.00001, point.lat] },
          },
        ],
      });
    const name = url.slice(base.length);
    const payload =
      name === "gbfs"
        ? { feeds: Object.keys(data).map((name) => ({ name, url: base + name })) }
        : data[name];
    if (payload instanceof Response) return payload;
    return Response.json({
      version: "3.0",
      last_updated: new Date(clock).toISOString(),
      data: payload,
    });
  };
  const poller = new GbfsPoller({ feeds, store, now, fetch, userAgent: "test" });
  const read = async (seconds = 0) => {
    clock += seconds * 1000;
    await poller.pollDue();
    const view = await store.near([circle]);
    return {
      pickups: view.pickupsNear(point.lat, point.lon, circle.radiusM),
      returns: (id = "A") =>
        view.returnStationsNear("bikes", id, point.lat, point.lon, circle.radiusM),
      free: view.canEndRide("bikes", "A", point.lat, point.lon),
    };
  };
  return { read, data, calls, feeds };
}

describe("bike systems checked against the publisher", () => {
  it("takes station status once, requires matching counts, an open dock and a recent station report", async () => {
    const { read, data, calls } = setup();
    const first = await read();
    expect(first.pickups).toMatchObject([{ kind: "station", rental: { systemName: "Operator" } }]);
    expect(first.returns()).toHaveLength(1);
    expect(calls).not.toContain(`${base}vehicle_status`);
    data.station_status = {
      stations: [{ ...status, num_vehicles_available: 3, num_docks_available: 0 }],
    };
    const full = await read(60);
    expect(full.pickups).toEqual([]);
    expect(full.returns()).toEqual([]);
    data.station_status = { stations: [status] };
    const freshFile = await read(900);
    expect(freshFile.pickups).toEqual([]);
    expect(freshFile.returns()).toEqual([]);
    expect(first.returns()).toEqual([]);
  });
  it("keeps verified rules on a transport error but never revives rejected ones", async () => {
    const { read, data } = setup();
    expect((await read()).pickups).toHaveLength(1);
    data.system_information = new Response(null, { status: 503 });
    expect((await read(60)).pickups).toHaveLength(1);
    data.system_information = { system_id: "another" };
    expect((await read(60)).pickups).toEqual([]);
    data.system_information = new Response(null, { status: 503 });
    expect((await read(120)).pickups).toEqual([]);
  });
  it.each([
    { system_id: "another" },
    { license_id: "Other" },
    { license_url: "https://example.org" },
  ])("stops serving cached bikes after a change to %o", async (changed) => {
    const { read, data } = setup();
    expect((await read()).pickups).toHaveLength(1);
    data.system_information = { system_id: config.systemId, ...changed };
    expect((await read(60)).pickups).toEqual([]);
  });
  it("requires a parking pin and a public stand even inside a broad permitted zone", async () => {
    const { read, data, feeds, calls } = setup(true);
    data.vehicle_status = {
      vehicles: [
        bike,
        bike,
        { ...bike, vehicle_id: "2", is_disabled: true },
        { ...bike, vehicle_id: "3", is_reserved: true },
        { ...bike, vehicle_id: "4", current_range_meters: 0 },
        { ...bike, vehicle_id: "5", vehicle_type_id: "B" },
        { ...bike, vehicle_id: "6", lat: point.lat + 0.1 },
      ],
    };
    const first = await read();
    expect(first.pickups).toMatchObject([
      { kind: "vehicle", returnConstraint: "ANY_STATION", maxRangeMeters: 1200 },
    ]);
    expect(first.returns()).toMatchObject([{ name: "Square" }]);
    expect(first.returns("B")).toEqual([]);
    expect(first.free).toBe(false);
    expect(sharingPublishers(feeds, [])).toContainEqual(
      expect.objectContaining({
        licence: "CC BY 4.0",
        url: expect.stringContaining("dublin-public-cycle"),
      }),
    );
    await read(299);
    expect(calls.filter((u) => u === `${base}vehicle_status`)).toHaveLength(1);
    data.geofencing_zones = {
      global_rules: [deny],
      geofencing_zones: {
        type: "FeatureCollection",
        features: [zone(0.02), zone(0.0001), zone(0.0002, deny)],
      },
    };
    expect((await read(60)).returns()).toEqual([]);
    expect(calls.filter((u) => u === `${base}vehicle_status`)).toHaveLength(2);
    expect(calls.filter((u) => u === DUBLIN_RACKS)).toHaveLength(1);
    delete data.geofencing_zones;
    expect((await read(300)).pickups).toEqual([]);
  });
  it("checks actual local leg times including a service that closes after midnight", () => {
    const feeds = validateFeedList([
      { ...config, docks: true, opensAt: 6, closesAt: 0, timeZone: "Europe/Rome" },
      { ...config, id: "late", docks: true, opensAt: 7, closesAt: 1, timeZone: "Europe/Madrid" },
    ]);
    const open = withinServiceHours(feeds);
    const ride = (providerId: string, from: string, to: string) =>
      open({
        legs: [{ rental: { providerId }, startTime: from, endTime: to }],
      } as unknown as MotisItinerary);
    expect(ride("bikes", "2026-12-27T04:59Z", "2026-12-27T05:10Z")).toBe(false);
    expect(ride("bikes", "2026-06-27T04:00Z", "2026-06-27T04:10Z")).toBe(true);
    expect(ride("bikes", "2026-12-27T22:50Z", "2026-12-27T23:00Z")).toBe(false);
    expect(ride("late", "2026-12-27T22:50Z", "2026-12-27T23:05Z")).toBe(true);
    expect(ride("late", "2026-12-27T23:50Z", "2026-12-28T00:00Z")).toBe(false);
  });
});
