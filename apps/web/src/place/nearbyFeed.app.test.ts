// @vitest-environment page
import type {
  ChargeLocation,
  ChargingResponse,
  FuelResponse,
  FuelStation,
  ParkingResponse,
  ParkingSite,
} from "@openwebmap/shared";
import { expect, test } from "vitest";
import {
  act,
  button,
  click,
  type FakeFeature,
  goBack,
  later,
  openApp,
  screen,
  waitFor,
} from "../test/app.tsx";

/** The nearby list and the live feeds (car parks, chargers, fuel) that add to it as they answer. */

const lon = 6.958;
const lat = 50.941;

function osm(
  id: number,
  name: string,
  kind: string,
  offset: number,
  extra: Record<string, string> = {},
) {
  return {
    geometry: { coordinates: [lon, lat + offset] },
    properties: { osm_type: "N", osm_id: id, osm_key: "amenity", osm_value: kind, name, extra },
  };
}

/** A feed that leaves its requests unanswered until the test has used the list. */
function held<T extends object>() {
  const calls: { request: Request; url: URL; answer: (value: T | Response) => Promise<void> }[] =
    [];
  const route = (request: Request, url: URL) => {
    const reply = later();
    calls.push({ request, url, answer: reply.resolve });
    return reply.promise;
  };
  const call = async (index = 0) => {
    await waitFor(() => expect(calls).toHaveLength(index + 1));
    return calls[index] as (typeof calls)[number];
  };
  return { calls, route, call };
}

async function nearby(features: ReturnType<typeof osm>[]) {
  const charging = held<ChargingResponse>();
  const fuel = held<FuelResponse>();
  const parking = held<ParkingResponse>();
  const app = await openApp(`/#map=16/${lat}/${lon}`, {
    routes: {
      "/api/search/reverse": (_, { searchParams }) => {
        const tags = searchParams.getAll("osm_tag");
        return {
          features: features.filter((f) => tags.includes(`amenity:${f.properties.osm_value}`)),
        };
      },
      "/api/places/v1/charging": charging.route,
      "/api/places/v1/fuel": fuel.route,
      "/api/places/v1/parking": parking.route,
      "/api/places/v1/reviews/summary": { summaries: [] },
      "/api/places/v1/media": { photos: [], summary: "By the market" },
    },
  });
  const { map, $$ } = app;
  map.getCanvas().getBoundingClientRect = () => new DOMRect(0, 0, map.width, map.height);
  const texts = (selector: string) => $$(`.category ${selector}`).map((el) => el.textContent);
  return {
    ...app,
    map,
    charging,
    fuel,
    parking,
    texts,
    names: () => texts(".result-name"),
    badges: () => texts(".charging-badge"),
    busy: () => app.$(".category .place-list")?.getAttribute("aria-busy"),
  };
}

const FAILED = () => new Response("", { status: 503 });
const garage = osm(1, "Market P2", "parking", 0.0015, { opening_hours: "24/7" });
const sites: ParkingSite[] = [
  { id: "rdw:1", name: "Market P1", source: "rdw", lngLat: [lon, lat], free: 8 },
  { id: "rdw:2", name: "Market P2", source: "rdw", lngLat: [lon, lat + 0.0015], free: 5 },
];

test("a Nearby pin opens its car park while the feed is pending and reuses the answer", async () => {
  const { map, parking, names, $ } = await nearby([garage]);
  await click(button("Parking"));
  const area = await parking.call();
  expect(names()).toEqual(["Market P2"]);
  const pin = map.data("owm-nearby")[0] as FakeFeature;
  expect(pin.geometry.coordinates).toEqual([lon, lat + 0.0015]);
  map.features = [{ ...pin, layer: { id: "owm-nearby-dots" } }];
  await act(async () => map.pointer("click", [lon, lat + 0.0015]));
  expect($(".place-card h2")?.textContent).toBe("Market P2");
  await area.answer({ sites });
  await waitFor(() => expect($(".parking-info")?.textContent).toContain("5 spaces free"));
  expect(parking.calls).toHaveLength(1);
});

test.each([
  ["vdl", "Ville de Luxembourg (CC BY 4.0), modified", "CC BY 4.0"],
  ["city", "Città di Torino / 5T srl (IODL 2.0), modified · 2026-12-27", "IODL 2.0"],
] as const)(
  "the list credits %s once and the feed-only car park keeps the credit",
  async (source, publisher, license) => {
    const { parking, $, texts } = await nearby([garage]);
    await click(button("Parking"));
    const area = await parking.call();
    await area.answer({
      sites: sites.map((s, i) => ({ ...s, source, id: `${source}:${i + 1}`, publisher })),
    });
    await waitFor(() => expect(texts(".parking-source a")).toEqual([license]));
    expect(texts(".parking-source")[0]).toContain(publisher);
    await click($(".category .list-item"));
    await waitFor(() => expect($(".parking-info")?.textContent).toContain(publisher));
    expect($(".parking-info")?.textContent).toContain("8 spaces free");
  },
);

test("the rider restriction stays with a count matched to an existing car park", async () => {
  const { parking, badges, $, texts } = await nearby([garage]);
  await click(button("Parking"));
  const area = await parking.call();
  expect(area.url.searchParams.get("riders")).toBe("1");
  await area.answer({
    sites: [
      {
        id: "city:star.A",
        name: "P+R Market P2",
        source: "city",
        lngLat: [lon, lat + 0.0015],
        standardSpacesFor: "STAR",
        free: 8,
        capacity: 20,
        publisher: "STAR – Keolis Rennes (ODbL 1.0)",
      },
    ],
  });
  const note = "Standard spaces for STAR riders only";
  await waitFor(() => expect(badges()).toEqual([`8 spaces free · ${note}`]));
  expect(texts(".parking-source a")).toEqual(["ODbL 1.0"]);
  await click($(".category .list-item"));
  await waitFor(() =>
    expect($(".parking-info")?.textContent).toContain(`8 of 20 spaces free · ${note}`),
  );
});

test("closer car parks cannot move a row under a press, and Back returns to it", async () => {
  const { parking, badges, asked, $, $$ } = await nearby([garage]);
  // rows 60 px high in a panel that scrolls
  const plain = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const row = $$(".category .place-list > li").findIndex((li) => li.contains(this));
    if (row < 0) return plain.call(this);
    return new DOMRect(0, 200 + row * 60 - (this.closest(".panel-body")?.scrollTop ?? 0), 300, 60);
  };
  await click(button("Parking"));
  const area = await parking.call();
  const first = () => $(".category .list-item") as Element;
  expect(first().textContent).toContain("Market P2");
  const press = { bubbles: true, isPrimary: true, pointerId: 1, button: 0 };
  const row = first();
  await act(async () => void row.dispatchEvent(new PointerEvent("pointerdown", press)));
  const others = Array.from({ length: 120 }, (_, i) => ({
    id: `rdw:r${i}`,
    name: `River Garage ${i}`,
    lngLat: [lon + (i + 1) / 30000, lat] as [number, number],
    source: "rdw" as const,
    free: i,
  }));
  await area.answer({ sites: [...sites, ...others] });
  expect(first()).toBe(row);
  expect(row.textContent).toContain("Market P2");
  await act(async () => {
    row.dispatchEvent(new PointerEvent("pointerup", press));
    (row as HTMLElement).click();
  });
  expect($(".place-card h2")?.textContent).toBe("Market P2");
  await waitFor(() => expect($(".parking-info")?.textContent).toContain("5 spaces free"));
  const searches = asked("/api/search/reverse").length;
  await goBack();
  // now the closer ones are there, above the row that was pressed: still where it was
  await waitFor(() => expect(badges()).toHaveLength(others.length + sites.length));
  expect(first().textContent).toContain("Market P1");
  const back = $$(".category .list-item").findIndex((el) => el.textContent.includes("Market P2"));
  expect(back).toBeGreaterThan(10);
  expect($$(".category .list-item")[back]?.getBoundingClientRect().top).toBe(200);
  expect(parking.calls).toHaveLength(1);
  // the list was there a moment ago: nothing to ask the geocoder before showing it
  expect(asked("/api/search/reverse")).toHaveLength(searches);
});

const station = (
  id: string,
  offset: number,
  available: number,
): ChargeLocation & { lngLat: [number, number] } => ({
  id,
  source: "ndw",
  name: id,
  lngLat: [lon, lat + offset],
  address: `Station Road ${id}`,
  connectors: [{ plug: "ccs", powerKw: 100, dc: true, total: 4, available }],
});
const found = (locations: ChargeLocation[]): ChargingResponse => ({ locations, fetched: {} });

/** As many as the service sends at most: some may be missing. */
const capped = (...locations: ChargeLocation[]) =>
  found([
    ...locations,
    ...Array.from({ length: 500 - locations.length }, (_, i) => ({
      ...station(String(i), 0, 1),
      lngLat: [lon + 0.24, lat + 0.16] as [number, number], // in the box's corner, outside the 20 km radius
    })),
  ]);

test("an early charging card still gets its own lookup after a truncated answer", async () => {
  const { charging, $ } = await nearby([osm(2, "West", "charging_station", 0.0015)]);
  await click(button("Charging"));
  const area = await charging.call();
  await click($(".category .list-item"));
  expect($(".place-card h2")?.textContent).toBe("West");
  expect(charging.calls).toHaveLength(1);
  await area.answer(capped());
  const card = await charging.call(1);
  expect(card.url.href).not.toBe(area.url.href);
  await card.answer(
    found([
      {
        ...station("West", 0.0015, 0),
        source: "ecomovement",
        connectors: [{ plug: "type2", powerKw: 22, dc: false, total: 2 }],
      },
    ]),
  );
  const plugs = await screen.findByRole("region", { name: "Charge points" });
  expect(plugs.textContent).toContain("22 kW");
  expect(plugs.textContent).toContain("Eco-Movement (CC BY 4.0)");
  expect(charging.calls).toHaveLength(2);
});

test("a full charging feed adds rows and addresses but the visible box decides live counts", async () => {
  const features = [
    osm(2, "West", "charging_station", 0.004, { "socket:type2": "1" }),
    osm(1, "East", "charging_station", 0.0015, { "socket:type2_combo": "1", wikidata: "Q1" }),
  ];
  const app = await nearby(features);
  const { charging, parking, fuel, names, badges, texts, busy, asked, $, $$ } = app;
  const extras = () => asked("/api/places/v1/media").concat(asked("/api/places/v1/reviews/*"));
  await click(button("Charging"));
  const area = await charging.call();
  expect(names()).toEqual(["East", "West"]);
  await click(button("CCS"));
  expect(names()).toEqual(["East"]);
  expect(badges()).toEqual([]);
  expect(extras()).toEqual([]);
  expect(charging.calls).toHaveLength(1);
  // The wide reply was cut off. A smaller area can have other stations and newer counts.
  await area.answer(capped(station("Middle", 0, 3), station("East", 0.0015, 4)));
  const counts = await charging.call(1);
  expect(counts.url.href).not.toBe(area.url.href);
  expect(names()).toEqual(["Middle", "East"]);
  expect(texts(".result-address")).toEqual([
    expect.stringContaining("Station Road Middle"),
    expect.stringContaining("Station Road East"),
  ]);
  expect(badges()).toEqual([]);
  expect(texts(".charging-source")[0]).toContain("NDW (DOT-NL)");
  await counts.answer(found([station("East", 0.0015, 1), station("Middle", 0, 2)]));
  await waitFor(() => expect(badges()).toEqual(["2 of 4 free", "1 of 4 free"]));
  expect(charging.calls).toHaveLength(2);
  expect(extras()).toHaveLength(2);
  // The old matches must disappear immediately when the set to match changes.
  await click(button("CCS"));
  const all = await charging.call(2);
  expect(names()).toEqual(["Middle", "East", "West"]);
  expect(badges()).toEqual([]);
  await all.answer(found([station("West", 0.004, 3)]));
  await waitFor(() => expect(badges()).toEqual(["3 of 4 free"]));
  expect($$(".category .list-item").at(-1)?.textContent).toContain("3 of 4 free");
  // Keep the data on rows that stay while another category is added at the same centre.
  await click(button("Parking"));
  const fresh = await charging.call(3);
  expect(busy()).toBe("true");
  expect(names()).toEqual(["Middle", "East", "West"]);
  expect(texts(".result-address")[1]).toContain("Station Road East");
  expect(badges()).toEqual(["3 of 4 free"]);
  expect(texts(".result-summary")).toEqual(["By the market"]);
  // Same final station ids, but only Middle now has a live count.
  await fresh.answer(found([station("Middle", 0, 1)]));
  await (await parking.call()).answer({ sites: [] });
  await waitFor(() => expect(badges()).toEqual(["1 of 4 free"]));
  expect($(".category .list-item")?.textContent).toContain("1 of 4 free");
  expect($(".category")?.textContent).not.toContain("Station Road East");
  // The geocoder's next 50 include a station previously supplied only by the feed.
  features.push(osm(3, "Middle OSM", "charging_station", 0.0007));
  await click(button("Gas stations"));
  const gas = await fuel.call();
  expect(names()).toEqual(["Middle OSM", "East", "West"]);
  await gas.answer({ stations: [], max: [] });
  await waitFor(() => expect(busy()).toBe("false"));
  expect(names()).toEqual(["Middle OSM", "East", "West"]);
});

test("open now replaces a pending lookup and a late answer respects the user's zoom", async () => {
  const { map, parking, names, badges } = await nearby([
    garage,
    osm(2, "Closed", "parking", 0.001, { opening_hours: "off" }),
    osm(3, "Far away", "parking", 0.02, { opening_hours: "24/7" }),
  ]);
  await click(button("Parking"));
  const old = await parking.call();
  expect(names()).toEqual(["Closed", "Market P2", "Far away"]);
  await click(button("Open now"));
  const current = await parking.call(1);
  expect(old.request.signal.aborted).toBe(true);
  expect(names()).toEqual(["Market P2", "Far away"]);
  await click(button("Zoom in"));
  await current.answer({ sites });
  await waitFor(() => expect(badges()).toEqual(["5 spaces free"]));
  expect(names()).toEqual(["Market P2", "Far away"]);
  // no fit to the far one after the user's own zoom
  expect(map.getZoom()).toBe(17);
  expect(parking.calls).toHaveLength(2);
});

test("the app's own camera moves during a lookup don't keep the results out of view", async () => {
  const { map, parking, names, badges } = await nearby([garage]);
  await click(button("Parking"));
  const area = await parking.call();
  expect(names()).toEqual(["Market P2"]);
  // Like the locate button following a new position, or the map following a live share.
  const inView = () => map.getBounds().contains([lon, lat + 0.0015]);
  await act(async () => void map.flyTo({ center: [lon + 0.05, lat] }, { geolocateSource: true }));
  expect(inView()).toBe(false);
  await area.answer({ sites });
  await waitFor(() => expect(badges()).toHaveLength(2));
  expect(inView()).toBe(true);
});

test("the same chargers keep their counts until a new search has newer ones", async () => {
  const open = { opening_hours: "24/7" };
  const { charging, badges, busy } = await nearby([
    osm(1, "East", "charging_station", 0.0015, open),
    osm(2, "West", "charging_station", 0.004, open),
  ]);
  await click(button("Charging"));
  await (await charging.call()).answer(capped());
  // Truncated as well, so the next lookup can't reuse it.
  const counts = (east: number, west: number) =>
    capped(station("East", 0.0015, east), station("West", 0.004, west));
  await (await charging.call(1)).answer(counts(1, 2));
  await waitFor(() => expect(badges()).toEqual(["1 of 4 free", "2 of 4 free"]));
  // The hours too: a list that waits for what reads them asks for its counts later.
  await waitFor(() => expect(document.querySelectorAll(".result-open")).toHaveLength(2));
  await click(button("Open now"));
  await (await charging.call(2)).answer(capped());
  // The new list is there and asks for its counts, for the stations it had before.
  const newer = await charging.call(3);
  expect(busy()).toBe("false");
  expect(badges()).toEqual(["1 of 4 free", "2 of 4 free"]);
  await newer.answer(counts(3, 4));
  await waitFor(() => expect(badges()).toEqual(["3 of 4 free", "4 of 4 free"]));
});

test("a failed feed leaves the OSM places and the other feed's stations intact", async () => {
  const { map, parking, fuel, names, badges, $ } = await nearby([
    garage,
    osm(2, "West Fuel", "fuel", 0.005),
  ]);
  await click(button("Parking"));
  await parking.call();
  await click(button("Gas stations"));
  const parks = await parking.call(1);
  const stations = await fuel.call();
  expect(names()).toEqual(["Market P2", "West Fuel"]);
  await stations.answer(FAILED());
  await parks.answer({ sites });
  await waitFor(() => expect(names()).toEqual(["Market P1", "Market P2", "West Fuel"]));
  await waitFor(() => expect(badges()).toEqual(["8 spaces free", "5 spaces free"]));
  // A failed answer isn't cached. The ordinary prices lookup may still succeed.
  const prices = await fuel.call(1);
  expect(prices.url.href).not.toBe(stations.url.href);
  await prices.answer(FAILED());
  expect(names().at(-1)).toBe("West Fuel");
  expect($(".category .status.error")).toBeNull();
  // the final list is fitted, West too
  expect(map.getZoom()).toBeLessThan(16);
});

test("feed-only stations keep their price order on Back from a map dot", async () => {
  const { fuel, texts, $, map } = await nearby([]);
  await click(button("Gas stations"));
  const area = await fuel.call();
  await screen.findByText("Searching…");
  expect(screen.queryByText(/Nothing found in this area/)).toBeNull();
  const market: FuelStation = {
    name: "Market Fuel",
    id: "mtsk:1",
    source: "mtsk",
    lngLat: [lon, lat],
    prices: { e10: 1.777 },
    address: "Market Street 1",
  };
  const cheaper: FuelStation = {
    ...market,
    name: "East Fuel",
    id: "mtsk:2",
    lngLat: [lon + 0.01, lat],
    prices: { e10: 1.699 },
    address: "East Street 1",
  };
  await area.answer({ stations: [cheaper, market], max: [] });
  const first = () => $(".category .list-item")?.textContent;
  await waitFor(() => expect(first()).toContain("Super E10 1.777 €"));
  expect(first()).toContain("Market Fuel");
  expect(first()).toContain("Market Street 1");
  expect(texts(".fuel-source")[0]).toContain("MTS-K");
  await click(button("Cheapest first"));
  expect(first()).toContain("East Fuel");
  expect(first()).toContain("Super E10 1.699 €");
  expect(fuel.calls).toHaveLength(1);

  const pin = map.data("owm-nearby").find((f) => f.properties.name === cheaper.name);
  map.features = [{ ...pin, layer: { id: "owm-nearby-dots" } }];
  await act(async () => map.pointer("click", pin.geometry.coordinates));
  expect($(".place-card h2")?.textContent).toBe("East Fuel");
  await click(button("Back"));
  await waitFor(() => expect(first()).toContain("East Fuel"));
  expect(button("Cheapest first").getAttribute("aria-pressed")).toBe("true");
});
