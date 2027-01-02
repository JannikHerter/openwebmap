// @vitest-environment page
import type { EventsResponse, FlowShapesResponse, FlowSpeedsResponse } from "@openwebmap/shared";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { distanceM, type LngLat, type Snap, snapToLine } from "../lib/geo.ts";
import {
  type AppOptions,
  button,
  click,
  goBack,
  later,
  openApp,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes, recorded } from "../test/drive.ts";
import { straightRoutes } from "../test/router.ts";

const shape = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6) as LngLat[];
const DIR = "9.402225,48.234986;9.211414,48.491951";

/** `?simulate=1`: the car drives along the route by itself, a position every second. */
async function simulate(
  routes: AppOptions["routes"] = {},
  url = DRIVE.replace("?", "?simulate=1&"),
  stored: AppOptions["stored"] = {},
) {
  const app = await openApp(url, {
    now: "2026-03-10T12:00:00Z",
    stored,
    routes: { ...driveRoutes, ...routes },
  });
  const start = await screen.findByRole("button", { name: "Start" });
  await tick(500); // the traffic for the view of the whole route is asked for
  await click(start);
  expect(app.$(".navigation")).not.toBeNull();
  return app;
}

/** Second by second, as the positions come: React draws after each. */
async function drive(seconds: number) {
  for (let i = 0; i < seconds; i++) await tick(1_000);
}

// A 210 m street. At four times 60 km/h the first fix is within parking range.
const street = "/?dir=6.95,50.94;6.953,50.94&mode=auto";

const parked = () => JSON.parse(localStorage.getItem("owm:parking") ?? "null");

test("simulated arrival and End leave the parked car and its ticket alone", async () => {
  const parking = {
    lngLat: [6.9583, 50.9413],
    at: "2026-03-10T11:00:00Z",
    note: "Level 3",
    until: "2026-03-10T13:00:00Z",
  };
  const { $ } = await simulate(straightRoutes(), `${street}&simulate=1`, { parking });
  await drive(4);
  expect($(".nav-main")?.textContent).toBe("You have arrived");
  expect(parked()).toEqual(parking);
  await click(button("End"));
  expect(parked()).toEqual(parking);
});

test("ending a simulated drive near the destination creates no parked car", async () => {
  const { $ } = await simulate(straightRoutes(), `${street}&simulate=offroute`);
  await drive(1);
  expect($(".nav-eta")?.textContent).toContain("150 m");
  await click(button("End"));
  expect(parked()).toBeNull();
});

test("device GPS still parks the car on arrival or End nearby", async () => {
  for (const arrive of [true, false]) {
    const { device } = await openApp(street, { position: null, routes: straightRoutes() });
    await click(await screen.findByRole("button", { name: "Start" }));
    const at: LngLat = [arrive ? 6.953 : 6.951, 50.94];
    await device.move(at);
    if (!arrive) {
      expect(parked()).toBeNull();
      await click(button("End"));
    }
    expect(parked()?.lngLat).toEqual(at);
  }
});

test("the trip stays in the URL while driving, the way driven is grey, and Back ends both", async () => {
  const { $, map } = await simulate();
  await drive(5);
  expect(new URL(location.href).searchParams.get("dir")).toBe(DIR);
  expect($(".nav-position")).not.toBeNull();
  // from the start of the route up to the car
  const driven = map.data("owm-route-traveled")[0]?.geometry.coordinates ?? [];
  expect(driven.length).toBeGreaterThan(1);
  expect(driven[0]).toEqual(shape[0]);
  await drive(5);
  const further = map.data("owm-route-traveled")[0]?.geometry.coordinates ?? [];
  const last = further.at(-1) as LngLat;
  expect(distanceM(last, driven.at(-1) as LngLat)).toBeGreaterThan(100);
  // Both grey fills cover both casings at the join, above the route and its traffic.
  const order = [
    "owm-route",
    "owm-route-traffic",
    "owm-route-traveled-prefix-casing",
    "owm-route-traveled-casing",
    "owm-route-traveled-prefix",
    "owm-route-traveled",
  ].map((id) => map.getLayersOrder().indexOf(id));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));

  await goBack();
  expect($(".navigation")).toBeNull();
  expect($(".nav-position")).toBeNull();
  expect($(".route-summary")).not.toBeNull();
  expect(map.data("owm-route-traveled")).toEqual([]);
});

test("the marker on the map is the vehicle", async () => {
  for (const [mode, name] of [
    ["auto", "Car"],
    ["bicycle", "Bike"],
    ["auto&veh=truck", "Truck"],
    ["pedestrian&wc=1", "Wheelchair access"],
  ]) {
    const { $ } = await simulate({}, `/?simulate=1&dir=${DIR}&mode=${mode}`);
    await drive(1);
    expect($(".nav-position [role=img]")?.getAttribute("aria-label")).toBe(name);
  }
});

test("off the route it asks for a new one from there, and the URL keeps the planned start", async () => {
  const app = await simulate({}, DRIVE.replace("?", "?simulate=offroute&"));
  const before = app.asked("/api/route/route").length;
  // it drives 150 m beside the route from the 6th second on (a while still near its bends)
  await drive(5);
  expect(app.asked("/api/route/route")).toHaveLength(before);
  for (let s = 0; s < 20 && app.asked("/api/route/route").length === before; s++) await drive(1);
  const request = app.requests.filter((r) => r.url.endsWith("/api/route/route"))[before];
  const { locations } = await bodyOf(request as Request);
  const { lon, lat } = locations[0];
  expect(snapToLine(shape, [lon, lat])?.distanceM).toBeGreaterThan(50);
  expect(locations.at(-1)).toMatchObject({ lon: 9.211414, lat: 48.491951 });
  expect(app.$(".nav-instruction")).not.toBeNull();
  expect(new URL(location.href).searchParams.get("dir")).toBe(DIR);
});

test("moving along asks for the traffic of an area once, not at every camera move", async () => {
  const speeds = later<FlowSpeedsResponse>();
  let driving = false;
  const asked: Request[] = [];
  const { map } = await simulate({
    "/api/traffic/v1/flow/shapes": {
      type: "FeatureCollection",
      epoch: "a",
      features: [],
    } satisfies FlowShapesResponse,
    "/api/traffic/v1/flow/speeds": (request) => {
      if (!driving) return { epoch: "a", speeds: [], measuredAt: {} } satisfies FlowSpeedsResponse;
      asked.push(request);
      return speeds.promise;
    },
  });
  driving = true;
  const moves = map.moves.length;
  await drive(12);
  expect(map.moves.length).toBeGreaterThanOrEqual(moves + 10);
  // on a slow connection it used to be given up and asked again on every move
  expect(asked).toHaveLength(1);
  expect(asked[0]?.signal.aborted).toBe(false);
  await speeds.resolve({ epoch: "a", speeds: [], measuredAt: {} });
  await drive(5);
  expect(asked).toHaveLength(1);
});

test("a report ahead is shown with its delay, and a clearly faster way is taken", async () => {
  // the route for its first 10 km (a way that leaves it sooner isn't one the car is sent
  // along), then off it
  let along = 0;
  const kept = shape.filter((p, i) => {
    along += distanceM(shape[i - 1] ?? p, p);
    return along < 10_000;
  });
  const faster = [...kept, [9.1, 48.4] as LngLat, shape.at(-1) as LngLat];
  const leg = recorded.trip.legs[0];
  let checks = 0;
  const { $, map, speech } = await simulate({
    "/api/route/route": async (request) => {
      const body = await bodyOf(request);
      const live = body.costing_options.auto?.speed_types.includes("current");
      if (body.exclude_locations) return Response.json({ error_code: 442 }, { status: 400 });
      if (!live || body.alternates) return { trip: recorded.trip };
      checks++;
      return {
        trip: {
          legs: [{ ...leg, shape: encodePolyline(faster, 6) }],
          summary: { ...recorded.trip.summary, time: 1_200 },
        },
      };
    },
    // the rest of the way it drives now
    "/api/route/trace_route": { trip: { summary: { time: 3_000 } } },
    "/api/traffic/v1/events/along": {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "LineString", coordinates: shape.slice(150, 190) },
          properties: {
            id: "jam",
            source: "autobahn",
            kind: "jam",
            title: "Test jam",
            description: [],
            active: true,
            blocking: false,
            delayMinutes: 7,
            updatedAt: "2026-03-10T11:58:00Z",
          },
        },
      ],
    } satisfies EventsResponse,
  });
  await drive(2);
  await waitFor(() => expect($(".nav-traffic-title")?.textContent).toBe("Test jam"));
  // in its own element, which doesn't shrink: a long title is cut before it is
  expect($(".nav-traffic-delay")?.textContent).toBe("· Delay 7 min");
  expect(checks).toBe(0);
  // the simulation checks after 20 s
  await drive(20);
  await waitFor(() => expect($(".nav-faster")?.textContent).toContain("Faster route found"));
  expect(speech.said.join()).toMatch(/30 min/);
  // the way that was found is the one now driven, not a new request that could differ
  expect(checks).toBe(1);
  expect(map.data("owm-routes").map((f) => f.geometry.coordinates)).toEqual([
    decodePolyline(encodePolyline(faster, 6), 6),
  ]);
});

test.each([
  ["old", false],
  ["shared", true],
])("back to the old route after a faster one, with the %s rules", async (_, sharedRules) => {
  let checks = 0;
  /** From where the car is: 5 km along the route, then off it. 30 min faster. */
  const faster = (from: LngLat) => {
    const start = snapToLine(shape, from) as Snap;
    let along = 0;
    const kept = [start.point, ...shape.slice(start.index + 1)].filter((p, i, line) => {
      along += distanceM(line[i - 1] ?? p, p);
      return along < 5_000;
    });
    const end = kept.length + 1;
    const leg = {
      shape: encodePolyline([...kept, [9.1, 48.4], shape.at(-1) as LngLat], 6),
      summary: { length: 30, time: 1_200 },
      maneuvers: [
        [1, 0, kept.length - 1, 5, 200],
        [10, kept.length - 1, end, 25, 1_000],
        [4, end, end, 0, 0],
      ].map(([type, begin_shape_index, end_shape_index, length, time]) => ({
        ...{ type, begin_shape_index, end_shape_index, length, time },
        instruction: "Another way.",
      })),
    };
    return { trip: { legs: [leg], summary: leg.summary } };
  };
  const { $, map, speech } = await simulate(
    {
      "/api/route/route": async (request) => {
        const body = await bodyOf(request);
        const live = body.costing_options.auto?.speed_types.includes("current");
        if (body.exclude_locations) return Response.json({ error_code: 442 }, { status: 400 });
        if (!live || body.alternates) return { trip: recorded.trip };
        checks++;
        return faster([body.locations[0].lon, body.locations[0].lat]);
      },
      "/api/route/trace_route": async (request) => {
        const { encoded_polyline } = await bodyOf(request);
        const another = decodePolyline(encoded_polyline, 6).some(([lon]) => lon === 9.1);
        return { trip: { summary: { time: another ? 1_200 : 3_000 } } };
      },
    },
    undefined,
    { sharedNavigationRules: sharedRules },
  );
  const driven = () =>
    map.data("owm-routes").find((f) => f.properties?.selected)?.geometry.coordinates as LngLat[];
  await drive(22);
  await waitFor(() => expect($(".nav-faster")?.textContent).toContain("Faster route found"));
  expect(driven()).toContainEqual([9.1, 48.4]);

  await click(button("Back to the old route"));
  expect($(".nav-faster")).toBeNull();
  expect(speech.said.at(-1)).toBe("Back to the old route");
  // what is left of it, from where the car is
  expect(driven().length).toBeLessThan(shape.length);
  expect(driven().slice(1)).toEqual(shape.slice(1 - driven().length));

  // the same faster way is found again at the next look, and is not taken again
  await drive(25);
  await waitFor(() => expect(checks).toBe(2));
  await drive(2);
  expect($(".nav-faster")).toBeNull();
  expect(driven().slice(1)).toEqual(shape.slice(1 - driven().length));
});
