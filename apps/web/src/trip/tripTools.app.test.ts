// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, click, goBack, openApp, screen, waitFor, within } from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes, recorded } from "../test/drive.ts";

const stops = () => new URL(location.href).searchParams.get("dir")?.split(";") ?? [];

const openTools = () => click(button("Trip tools"));

test("a round trip goes through three stops back to the start, another one elsewhere", async () => {
  const { $, requests } = await openApp("/?dir=6.9603,50.9375;&names=K%C3%B6ln|&mode=bicycle", {
    routes: driveRoutes,
  });
  await openTools();
  await click(button("Plan a loop"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  const first = stops();
  expect(first).toHaveLength(5);
  expect(first[4]).toBe(first[0]);
  expect(new Set(first).size).toBe(4);
  // (the other modes' times are asked for too)
  const bodies = await Promise.all(
    requests.filter((r) => r.url.endsWith("/api/route/route")).map(bodyOf),
  );
  expect(bodies.find((b) => b.costing === "bicycle")?.locations).toHaveLength(5);

  await click(button("Try another"));
  await waitFor(() => expect(stops()[1]).not.toBe(first[1]));
  expect(stops()).toHaveLength(5);
  expect(stops()[0]).toBe(first[0]);
});

test("a meeting point is the fairest for both, with each one's travel time", async () => {
  const cafe = (id: number, name: string, lon: number) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [lon, 48.363] },
    properties: { osm_type: "N", osm_id: id, osm_key: "amenity", osm_value: "cafe", name },
  });
  const { $$, map, requests } = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/api/search/reverse": {
        type: "FeatureCollection",
        features: [cafe(1, "Café Near Geisingen", 9.307), cafe(2, "Café Between", 9.308)],
      },
      "/api/route/sources_to_targets": {
        sources_to_targets: [
          [{ time: 600 }, { time: 1200 }],
          [{ time: 2400 }, { time: 1260 }],
        ],
      },
    },
  });
  await openTools();
  await click(button("Find a fair place to meet"));
  await waitFor(() =>
    expect($$(".meeting-list li").map((li) => li.textContent)).toEqual([
      expect.stringMatching(/Café Between.*Geisingen: 20 min.*Reutlingen: 21 min/),
      expect.stringMatching(/Café Near Geisingen.*Geisingen: 10 min.*Reutlingen: 40 min/),
    ]),
  );
  const body = await bodyOf(requests.find((r) => r.url.endsWith("/sources_to_targets")) as Request);
  expect(body.sources).toEqual([
    { lon: 9.402225, lat: 48.234986 },
    { lon: 9.211414, lat: 48.491951 },
  ]);
  // numbered on the map, while the list can be seen
  expect($$(".meeting-marker").map((el) => el.textContent)).toEqual(["1", "2"]);
  expect(map.getContainer().contains($$(".meeting-marker")[0] as Node)).toBe(true);
  await openTools();
  expect($$(".meeting-marker")).toEqual([]);
});

test("a GPX track is followed along the roads, also after a reload, until it is stopped", async () => {
  // Both ends have more precision than the directions URL keeps on reload.
  const points: [number, number][] = [
    [6.96030013, 50.93750043],
    [6.9587, 50.9389],
    [6.9571, 50.9402],
    [6.95830071, 50.94130081],
  ];
  // The planner wrote the last section first, repeating the point where they meet.
  const section = (part: typeof points) =>
    `<trk><trkseg>${part
      .map(([lon, lat]) => `<trkpt lat="${lat}" lon="${lon}"/>`)
      .join("")}</trkseg></trk>`;
  const gpx = `<gpx>${section(points.slice(2))}${section(points.slice(0, 3))}</gpx>`;
  const TRACE = "/api/route/trace_route";
  const routes = { ...driveRoutes, [TRACE]: { trip: recorded.trip } };
  const { $, requests } = await openApp("/?dir=;&mode=bicycle", { routes });
  await openTools();
  await click(button("Calculate a route from GPX"));
  const file = $('.trip-tools input[type="file"]') as HTMLInputElement;
  Object.defineProperty(file, "files", {
    configurable: true,
    value: [new File([gpx], "walk.gpx")],
  });
  await act(async () => file.dispatchEvent(new Event("change", { bubbles: true })));
  await screen.findByText(/^Following your GPX track\./);
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  const body = await bodyOf(requests.find((r) => r.url.endsWith(TRACE)) as Request);
  expect(body).toMatchObject({
    costing: "bicycle",
    shape: points.map(([lon, lat]) => ({ lon, lat })),
  });

  const again = await openApp(location.href, { routes, keepStorage: true });
  await waitFor(() => expect(again.$(".route-summary")).not.toBeNull());
  expect(again.asked(TRACE).length).toBeGreaterThan(0);
  expect(again.asked("/api/route/route")).toEqual([]);
  await openTools();
  expect(screen.getByText(/^Following your GPX track\./)).toBeTruthy();
  await click(button("Stop"));
  expect(screen.queryByText(/^Following your GPX track\./)).toBeNull();
  // between the same two ends, by the router's own way
  await waitFor(() => expect(again.asked("/api/route/route").length).toBeGreaterThan(0));
});

test("a GPX too long to follow opens a visible error and leaves the trip alone", async () => {
  const { $, asked } = await openApp("/?dir=6.9603,50.9375;&names=K%C3%B6ln|&mode=bicycle", {
    routes: driveRoutes,
  });
  await openTools();
  const before = stops();
  await click(button("Calculate a route from GPX"));
  const file = $('.trip-tools input[type="file"]') as HTMLInputElement;
  const gpx =
    '<gpx><trk><trkseg><trkpt lat="48" lon="9"/><trkpt lat="51" lon="9"/></trkseg></trk></gpx>';
  Object.defineProperty(file, "files", {
    configurable: true,
    value: [new File([gpx], "walk.gpx")],
  });
  await act(async () => file.dispatchEvent(new Event("change", { bubbles: true })));
  const dialog = await screen.findByRole("dialog", { name: "GPX track" });
  expect(dialog.textContent).toContain("Tracks up to 195 km can be followed.");
  await click(button("Close"));
  expect(asked("/api/route/trace_route")).toEqual([]);
  expect(stops()).toEqual(before);
});

test("Trip tools can display an original GPX beyond the routing distance limit", async () => {
  const { $, asked, map } = await openApp("/?dir=;&mode=bicycle", { mobile: true });
  await openTools();
  await click(button("Original GPX track"));
  const file = $('.trip-tools input[type="file"]') as HTMLInputElement;
  const gpx =
    '<gpx><trk><trkseg><trkpt lat="48" lon="9"/><trkpt lat="51" lon="9"/></trkseg></trk></gpx>';
  Object.defineProperty(file, "files", { value: [new File([gpx], "walk.gpx")] });
  await act(async () => file.dispatchEvent(new Event("change", { bubbles: true })));
  const preview = await screen.findByRole("region", { name: "Original GPX track" });
  expect(within(preview).queryByRole("button", { name: "Directions" })).toBeNull();
  await waitFor(() =>
    expect(map.data("owm-routes")[0]?.geometry.coordinates).toEqual([
      [9, 48],
      [9, 51],
    ]),
  );
  expect(asked("/api/route/*")).toEqual([]);

  // After looking up a place along the track, keep the stretch the user zoomed in on.
  await act(async () => {
    map.jumpTo({ center: [9, 48], zoom: 16 });
    map.features = [
      {
        layer: { id: "pois" },
        geometry: { type: "Point", coordinates: [9, 48] },
        properties: { kind: "cafe", name: "Cafe" },
      },
    ];
    map.pointer("click", [9, 48]);
  });
  await screen.findByText("Cafe");
  await goBack();
  await screen.findByRole("region", { name: "Original GPX track" });
  expect(map.getZoom()).toBe(16);
});
