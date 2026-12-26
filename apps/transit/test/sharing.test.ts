import type { SharingMap } from "@openwebmap/shared/sharing";
import { expect, it, vi } from "vitest";
import { packFeed } from "../src/gbfs/packed.ts";
import { applyFile, parseStationStatus } from "../src/gbfs/parse.ts";
import { restrictions } from "../src/gbfs/sharing.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import type { ParsedFeed } from "../src/gbfs/types.ts";
import { createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla } from "./fakes.ts";
import { fixtureSystem } from "./gbfs-fixtures.ts";

const station = { id: "farm", name: "Market", shortName: "12", lat: 50, lon: 8, isVirtual: false };
const credit = { name: "City", licence: "CC BY 4.0" };
const feed = {
  systemInformation: {
    name: "City Bikes",
    operator: "Wheels GmbH",
    shortName: "",
    systemId: "",
    rentalApps: {},
    url: "",
    purchaseUrl: "",
  },
  stationInformation: [station],
  stationStatus: parseStationStatus(
    {
      data: { stations: [{ station_id: "farm", num_bikes_available: 0, num_docks_available: 12 }] },
    },
    true,
  ).data,
  stationStatusAt: Date.now(),
} satisfies ParsedFeed;
function setup(extra: ParsedFeed = {}, publisher = credit) {
  const store = new GbfsStore();
  const asked: string[] = [];
  store.pollOnDemand(async (ids) => {
    asked.push(...ids);
  }, 1200);
  const credits = new Map<string, typeof credit>();
  for (const [id, data] of Object.entries({
    city: { ...feed, ...extra },
    limebw: feed,
    hoppkonstanz: feed,
    far: { ...feed, stationInformation: [{ ...station, lat: 51 }] },
  })) {
    store.update(id, packFeed(data));
    credits.set(id, publisher);
  }
  const app = createApp({
    motis: new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis(),
    valhalla: new FakeValhalla([]),
    maxPrePostS: 1800,
    maxDirectS: 7200,
    sharingStore: store,
    sharingCredits: credits,
  });
  const ask = (query: string) => app.request(`/api/v1/sharing?lat=50&lon=8&${query}`);
  const get = async (q: string) => (await (await ask(`credits=1&${q}`)).json()) as SharingMap;
  return { asked, ask, get, store, app };
}
it("only wakes a unique nearby match, distinguishes an empty station from missing data", async () => {
  const { asked, get, ask } = setup();
  expect((await ask("radius=500")).headers.get("cache-control")).toBe("no-store");
  expect((await ask("credits=1&radius=2000")).status).toBe(400);
  for (const q of [
    "",
    "brand=Other&name=Market",
    "operator=Wheels&ref=13",
    "card=car&operator=Wheels",
  ]) {
    expect((await get(q.startsWith("card") ? q : `card=bike&${q}`)).points).toEqual([]);
  }
  expect(asked).toEqual([]);
  const card = await get("card=bike&operator=Wheels&ref=12");
  expect(asked).toEqual(["city"]);
  expect(card.points).toEqual([
    expect.objectContaining({ available: 0, docks: 12, at: feed.stationStatusAt }),
  ]);
  expect(card.providers).toEqual([
    { id: "city", name: "City Bikes", operator: "Wheels GmbH", credit },
  ]);
  const two = setup({ stationInformation: [station, { ...station, id: "second", lat: 50.0001 }] });
  expect((await two.get("card=bike&brand=City+Bikes")).points).toEqual([]);
  expect(two.asked).toEqual([]);
});
it("never displays a missing count, an untrusted dock count, or expired vehicles", async () => {
  const { get } = setup({
    stationStatus: parseStationStatus({
      data: { stations: [{ station_id: "farm", num_docks_available: 0 }] },
    }).data,
    vehicleStatus: [
      { id: "old", lat: 50.001, lon: 8, isReserved: false, isDisabled: false, vehicleTypeId: "" },
    ],
    vehicleStatusAt: Date.now() - 899000,
  });
  const map = await get("radius=500&provider=city");
  expect(map.zones).toBeUndefined();
  expect(map.points).toEqual([
    {
      station: "Market",
      kind: "bike",
      provider: "city",
      lat: 50,
      lon: 8,
      at: feed.stationStatusAt,
    },
  ]);
});
it("shows free scooters only once, and the selected provider's return ban", async () => {
  const v = {
    id: "1",
    lat: 50.001,
    lon: 8,
    isReserved: false,
    isDisabled: false,
    vehicleTypeId: "s",
  };
  const { get, asked } = setup({
    vehicleTypes: [
      { id: "s", name: "Scooter", propulsionType: "ELECTRIC", formFactor: "SCOOTER_STANDING" },
    ],
    vehicleStatus: [
      v,
      { ...v, stationId: station.id },
      { ...v, isReserved: true },
      { ...v, isDisabled: true },
    ],
    vehicleStatusAt: Date.now(),
    geofencingZones: {
      zones: [],
      globalRules: [
        {
          vehicleTypeIds: [],
          rideThroughAllowed: true,
          rideStartAllowed: true,
          rideEndAllowed: false,
        },
      ],
    },
  });
  const map = await get("radius=500");
  expect(asked).toEqual(["city"]);
  expect(map.points).toHaveLength(2);
  expect(map.points[1]).toMatchObject({ kind: "scooter", lat: 50.001 });
  expect(map.zones).toBeUndefined();
  expect((await get("radius=500&provider=city")).zones?.map((z) => z[4])).toEqual(["park"]);
});

it("a freshly fetched file cannot make an old station report current", async () => {
  const { get } = setup({
    stationStatus: parseStationStatus({
      data: {
        stations: [
          { station_id: "farm", num_bikes_available: 7, last_reported: Date.now() - 960_000 },
        ],
      },
    }).data,
  });
  const card = await get("card=bike&name=Market");
  expect(card.points[0]?.available).toBeUndefined();
  expect(card.points[0]?.at).toBeUndefined();
});

it("the small no-parking area in Stuttgart takes priority over the surrounding city", () => {
  const sys = fixtureSystem("dottstuttgart");
  const lat = 48.768857,
    lon = 9.152079;
  const zones = restrictions(sys, { lat, lon, radiusM: 400 });
  expect(
    zones?.some(
      ([w, s, e, n, rule]) => w <= lon && lon <= e && s <= lat && lat <= n && rule === "park",
    ),
  ).toBe(true);
  expect(
    zones?.some(([w, s, e, n]) => w <= lon && lon <= e && s <= lat + 0.002 && lat + 0.002 <= n),
  ).toBe(false);
});

it("two abandoned pans waiting for cold feeds do not block the next view", async () => {
  const { app, store } = setup();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  store.pollOnDemand(async () => {
    if (++calls <= 2) await held;
  }, 1200);
  const url = "/api/v1/sharing?lat=50&lon=8&radius=500&credits=1";
  const old = new AbortController();
  const pan = () => app.request(url, { signal: old.signal });
  const abandoned = [pan(), pan()];
  try {
    await vi.waitFor(() => expect(calls).toBe(2));
    old.abort();
    expect((await app.request(url)).status).toBe(200);
  } finally {
    release();
    await Promise.all(abandoned);
  }
});

it("a published snapshot can change faster than the stations' clocks", async () => {
  const now = Math.floor(Date.now() / 1000);
  const root = {
    lastUpdatedOther: now - 20,
    ttl: 3600,
    data: { stations: [{ station_id: "farm", last_reported: now - 1800, num_bikes_available: 7 }] },
  };
  const status = (everyS?: number) =>
    applyFile({}, "station_status", root, now * 1000, everyS ? { everyS } : {}).feed;
  const read = async (data: ParsedFeed) => (await setup(data).get("radius=500")).points[0];
  expect((await read(status()))?.available).toBeUndefined();
  expect(await read(status(60))).toMatchObject({ available: 7, at: (now - 20) * 1000 });
  root.lastUpdatedOther = now - 1200;
  expect((await read(status(60)))?.available).toBeUndefined();
});

it("without a feed operator require both the named publisher and the station name", async () => {
  const { get } = setup(
    {
      systemInformation: { ...feed.systemInformation, operator: "", name: "Metropolis" },
    },
    { ...credit, name: "City, Wheels / Transit" },
  );
  const query = "card=bike&operator=Wheels&name=";
  expect((await get(`${query}Market`)).points).toHaveLength(1);
  expect((await get(`${query}Square`)).points).toHaveLength(0);
  expect((await get("card=bike&operator=Wheel&name=Market")).points).toHaveLength(0);
});
