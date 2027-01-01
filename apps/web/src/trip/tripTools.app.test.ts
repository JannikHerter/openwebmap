// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  act,
  button,
  change,
  click,
  fill,
  goBack,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes } from "../test/drive.ts";
import { followTrace, noPath, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const stops = () => new URL(location.href).searchParams.get("dir")?.split(";") ?? [];

const openTools = () => click(button("Trip tools"));

test("a ride keeps the U-turn at a numbered junction, also on refresh and reload", async () => {
  // Utrecht 31 → 28 → 16. Matching the ride as a GPX cut off the last 47 m to 28 and back.
  const start: LngLat = [5.11661, 52.09333];
  const turn: LngLat = [5.11606, 52.09662];
  const end: LngLat = [5.11175, 52.09259];
  const fork: LngLat = [5.11606, 52.09619];
  const ride = [start, fork, turn, fork, end];
  const tile = "cycling-10-104";
  const trip = {
    legs: [
      {
        shape: encodePolyline(ride, 6),
        maneuvers: [
          {
            type: 1,
            instruction: "Bike north.",
            begin_shape_index: 0,
            end_shape_index: 2,
            length: 0.397,
            time: 90,
          },
          {
            type: 13,
            instruction: "Make a left U-turn.",
            begin_shape_index: 2,
            end_shape_index: 4,
            length: 0.725,
            time: 148,
          },
          {
            type: 4,
            instruction: "Arrive.",
            begin_shape_index: 4,
            end_shape_index: 4,
            length: 0,
            time: 0,
          },
        ],
      },
    ],
    summary: { length: 1.122, time: 238 },
  };
  const routes = {
    ...driveRoutes,
    [`/tiles/junctions/${tile}.json`]: {
      tile,
      radiusM: 65000,
      junctions: [
        [...start, "31"],
        [...turn, "28"],
        [...end, "16"],
      ],
    },
    "/api/route/route": { trip },
  };
  const app = await openApp("/?dir=5.1142,52.0888;&names=Utrecht|&mode=bicycle", { routes });
  await openTools();
  await fill(screen.getByLabelText("Junction numbers in order"), "31 28 16");
  await click(button("Plan"));
  await screen.findByText("Make a left U-turn.");
  expect(app.map.data("owm-routes")[0]?.geometry.coordinates).toEqual(ride);
  expect(app.asked("/api/route/route")).toHaveLength(1);
  expect(app.asked("/api/route/trace_route")).toEqual([]);
  await click(button("Refresh route"));
  await waitFor(() => expect(app.asked("/api/route/route")).toHaveLength(2));
  const again = await openApp(location.href, { routes, keepStorage: true });
  await screen.findByText("Make a left U-turn.");
  expect(again.map.data("owm-routes")[0]?.geometry.coordinates).toEqual(ride);
  expect(again.asked("/api/route/trace_route")).toEqual([]);
  const requests = [...app.requests, ...again.requests].filter((r) =>
    r.url.endsWith("/api/route/route"),
  );
  for (const r of requests)
    expect((await bodyOf(r)).locations).toMatchObject([
      { type: "break", lon: start[0], lat: start[1] },
      { type: "via", lon: turn[0], lat: turn[1] },
      { type: "break", lon: end[0], lat: end[1] },
    ]);
});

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

test("a long drive is flagged beside Try another until a closer loop is found", async () => {
  let length = 58.648;
  const { $ } = await openApp("/?dir=7.01061,50.87073;&mode=auto", {
    routes: straightRoutes((body) => ({
      trip: straightTrip(stopsOf(body), { summary: { length } }),
    })),
  });
  await openTools();
  await change(screen.getByLabelText("Length of the round trip"), "25 km");
  await click(button("Plan a loop"));
  await screen.findByText(/This loop is 59 km, much longer than requested/);

  length = 31.358;
  await click(button("Try another"));
  await waitFor(() => expect($(".route-summary")?.textContent).toContain("31 km"));
  expect(screen.queryByText(/much longer than requested/)).toBeNull();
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
      "/api/route/sources_to_targets": async (request) => {
        const { sources, targets } = await bodyOf(request);
        return {
          sources,
          targets,
          sources_to_targets: [
            [{ time: 600 }, { time: 1200 }],
            [{ time: 2400 }, { time: 1260 }],
          ],
        };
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
  expect(body.sources).toMatchObject([
    { lon: 9.402225, lat: 48.234986 },
    { lon: 9.211414, lat: 48.491951 },
  ]);
  // numbered on the map, while the list can be seen
  expect($$(".meeting-marker").map((el) => el.textContent)).toEqual(["1", "2"]);
  expect(map.getContainer().contains($$(".meeting-marker")[0] as Node)).toBe(true);
  await openTools();
  expect($$(".meeting-marker")).toEqual([]);
});

const TRACE = "/api/route/trace_route";
const routes = { ...driveRoutes, [TRACE]: followTrace() };

async function followGpx(gpx: string) {
  const app = await openApp("/?dir=;&mode=bicycle", { routes });
  const { $ } = app;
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
  return app;
}

test.each(["open", "loop"])("Swap follows the %s GPX track in reverse and back", async (kind) => {
  const shape = [
    { lon: 9, lat: 48 },
    { lon: 9.006, lat: 48.003 },
    { lon: 9.002, lat: 48.007 },
    { lon: 9, lat: kind === "loop" ? 48 : 48.01 },
  ];
  const points = shape.map(({ lon, lat }) => `<trkpt lat="${lat}" lon="${lon}"/>`).join("");
  const { $, requests, asked } = await followGpx(
    `<gpx><trk><trkseg>${points}</trkseg></trk></gpx>`,
  );
  for (const expected of [shape.toReversed(), shape]) {
    const before = asked(TRACE).length;
    await click(button("Swap start and destination"));
    await waitFor(() => expect($(".route-summary")).not.toBeNull());
    expect(asked("/api/route/route")).toEqual([]);
    expect(asked(TRACE)).toHaveLength(before + 1);
    const trace = requests.findLast((r) => r.url.endsWith(TRACE)) as Request;
    expect((await bodyOf(trace)).shape).toEqual(expected);
  }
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
  const { requests } = await followGpx(gpx);
  const body = await bodyOf(requests.find((r) => r.url.endsWith(TRACE)) as Request);
  expect(body).toMatchObject({
    costing: "bicycle",
    shape: points.map(([lon, lat]) => ({ lon, lat })),
  });

  const again = await openApp(location.href, { routes, keepStorage: true });
  await waitFor(() => expect(again.$(".route-summary")).not.toBeNull());
  expect(again.asked(TRACE).length).toBeGreaterThan(0);
  expect(again.asked("/api/route/route")).toEqual([]);
  screen.getByRole("button", { name: "Share", description: /link and QR code.*GPX file/i });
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

test("when the matrix misses the way out, check a few drives and keep only places everyone reaches", async () => {
  const cafes = [6.96, 6.961, 6.962, 6.963].map((lon, i) => ({
    geometry: { type: "Point", coordinates: [lon, 50.937] },
    properties: {
      osm_type: "N",
      osm_id: i + 1,
      osm_key: "amenity",
      osm_value: "cafe",
      name: `Café ${i}`,
    },
  }));
  const drives: number[] = [];
  let closed = false;
  const app = await openApp("/?dir=6.958,50.9425;6.964,50.9315&names=Station|Museum&mode=auto", {
    routes: {
      ...straightRoutes((body) => {
        const stops = stopsOf(body);
        const to = stops[1];
        if (to?.[1] !== 50.937)
          return body.exclude_locations ? noPath() : { trip: straightTrip(stops) };
        drives.push(to[0]);
        if (closed || to[0] === 6.962) return noPath();
        // A time is no use if the end of the drive misses the café.
        if (to[0] === 6.961) stops[1] = [6.961, 50.94];
        return { trip: straightTrip(stops, { summary: { time: 420 } }) };
      }),
      "/api/search/reverse": { features: cafes },
      "/api/route/sources_to_targets": async (request) => {
        const { sources, targets } = await bodyOf(request);
        return {
          sources,
          targets,
          sources_to_targets: [
            targets.map(({ lon }: { lon: number }) => ({ time: lon === 6.963 ? 1200 : 180 })),
            targets.map(({ lon }: { lon: number }) =>
              lon === 6.962 ? { time: 60, begin_lon: 6.964, begin_lat: 50.95 } : { time: null },
            ),
          ],
        };
      },
    },
  });
  await openTools();
  await click(button("Find a fair place to meet"));
  await waitFor(() =>
    expect(app.$$(".meeting-list li").map((el) => el.textContent)).toEqual([
      expect.stringMatching(/Café 0.*Station: 3 min.*Museum: 7 min/),
    ]),
  );
  expect(drives.sort()).toEqual([6.96, 6.961, 6.962]);

  closed = true;
  await click(button("Find a fair place to meet"));
  await screen.findByText(/Couldn’t find routes for everyone/);
  expect(app.$$(".meeting-marker")).toEqual([]);
  expect(app.$$(".meeting-list li")).toEqual([]);
  expect(screen.queryByText(/No cafés/)).toBeNull();
});
