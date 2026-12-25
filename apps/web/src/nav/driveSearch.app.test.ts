// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { button, click, fill, openApp, screen, waitFor, within } from "../test/app.tsx";
import { stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const START: LngLat = [7, 50.94];
const CAFE: LngLat = [7.001, 50.96];
const END: LngLat = [7, 50.98];

test("a named stop changes active guidance only on Add stop, and driving closes search", async () => {
  const cafe = {
    features: [
      {
        geometry: { type: "Point", coordinates: CAFE },
        properties: { name: "Cafe Roma", osm_type: "N", osm_id: 1, city: "Cologne" },
      },
    ],
  };
  const [leg] = straightTrip([START, END], { lines: [[START, [7, 50.96], END]] }).legs;
  const detours: LngLat[][] = [];
  const { $, device } = await openApp("/?dir=7,50.94;7,50.98&names=Start|Destination&mode=auto", {
    position: START,
    routes: {
      ...straightRoutes((body) => {
        const stops = stopsOf(body);
        const via = stops.length === 3;
        // (this answer doesn't end at every stop asked for: the app then asks if a closure is why)
        if (via && !body.costing_options.auto.ignore_closures) detours.push(stops);
        const turn = (type: number, instruction: string, at: number, time: number) => ({
          ...{ type, instruction, time, length: 2.22 },
          ...{ begin_shape_index: at, end_shape_index: at + 1 },
        });
        const maneuvers = [
          turn(1, "Drive north", 0, 300),
          turn(15, via ? "Turn towards the cafe" : "Turn left", 1, via ? 600 : 300),
        ];
        const summary = { length: 4.44, time: via ? 900 : 600 };
        return { trip: { legs: [{ ...leg, maneuvers }], summary } };
      }),
      "/api/search/api": cafe,
      "/api/search/brand": cafe,
    },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move(START, { speed: 0, accuracy: 3 });

  const dialog = () => $("dialog.drive-search[open]");
  const search = async () => {
    await click(button("Search along route"));
    const inside = within(dialog() as HTMLElement);
    await fill(inside.getByRole("searchbox"), "Cafe Roma");
    await click(inside.getByRole("button", { name: "Search along route" }));
    await waitFor(() => expect(dialog()?.textContent).toContain("+5 min"));
    expect(dialog()?.querySelector("article")?.textContent).toContain("Cafe Roma");
  };
  await search();
  await click(button("Cancel"));
  expect(dialog()).toBeNull();
  expect($(".nav-main")?.textContent).toContain("Turn left");

  await click(button("Search along route"));
  expect(dialog()).not.toBeNull();
  await device.move(START, { speed: 10, accuracy: 3 });
  expect(dialog()).toBeNull();
  expect(screen.queryByRole("button", { name: "Search along route" })).toBeNull();

  await device.move(START, { speed: 0, accuracy: 3 });
  await search();
  await click(button("Add stop"));
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Turn towards the cafe"));
  // one request per search: the route shown is the one driven, not asked for again
  expect(detours).toEqual([
    [START, CAFE, END],
    [START, CAFE, END],
  ]);
});

test("a driver on the road through an enclave finds stops further on", async () => {
  // Armenia's M2: Karki, where no stop can be, is in between
  const [start, karki, end]: LngLat[] = [
    [44.9, 39.79],
    [44.955, 39.79],
    [45.3, 39.79],
  ];
  const region = { countries: ["am"], bounds: [43.4, 38.8, 46.7, 41.4], roadLimitM: 1_500_000 };
  const cafe = {
    features: [
      {
        geometry: { type: "Point", coordinates: [45.1, 39.79] },
        properties: { name: "Cafe Roma", osm_type: "N", osm_id: 1, city: "Areni" },
      },
    ],
  };
  const { $, device } = await openApp(`/?dir=${start};${end}&names=Start|End&mode=auto`, {
    position: start,
    stored: { region },
    routes: {
      ...straightRoutes(),
      "/tiles/region.json": region,
      "/api/search/api": cafe,
      "/api/search/brand": cafe,
    },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move(karki as LngLat, { speed: 0, accuracy: 3 });
  await click(button("Search along route"));
  const inside = within($("dialog.drive-search[open]") as HTMLElement);
  await fill(inside.getByRole("searchbox"), "Cafe Roma");
  await click(inside.getByRole("button", { name: "Search along route" }));
  await waitFor(() =>
    expect($<HTMLButtonElement>("dialog.drive-search article button")?.disabled).toBe(false),
  );
});
