// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { type App, box, button, click, openApp, option, waitFor } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, noPath, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const START: [number, number] = [6.9603, 50.9375];
const TRIP = "/?dir=;6.7735,51.2277&names=|Düsseldorf&mode=auto";
/** A road with a limit of 50, then one without a limit. */
const edges = [
  { speed_limit: 50, length: 1 },
  { speed_limit: "unlimited", length: 100 },
];

async function drive({ $ }: App) {
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await click(button("Start"));
}

test("navigation shows the speed limit and the current speed", async () => {
  const app = await openApp(TRIP, {
    position: START,
    routes: { ...straightRoutes(), "/api/route/trace_attributes": { edges } },
  });
  const { $, device } = app;
  await drive(app);
  await waitFor(() => expect($(".speed-sign")?.textContent).toBe("50"));
  await device.move([6.96, 50.93797], { speed: 13.5, accuracy: 5 });
  await waitFor(() => expect($(".speedometer")?.textContent).toBe("49km/h"));
  expect($(".speedometer.over")).toBeNull();
  await device.move([6.9597, 50.93843], { speed: 20, accuracy: 5 });
  await waitFor(() => expect($(".speedometer.over")?.textContent).toBe("72km/h"));
  // where the limit ends
  await device.move([6.93, 50.98458], { speed: 20, accuracy: 5 });
  await waitFor(() => expect($(".speed-sign")?.getAttribute("aria-label")).toBe("No speed limit"));
});

test("the sign and the speed are in mph where the signs say that, without a turn at the border", async () => {
  // Strabane to Lifford, laid along the road above: 30 mph, then 50 km/h
  const line: LngLat[] = [START, [6.93, 50.98458], [6.929, 50.98614], [6.7735, 51.2277]];
  const app = await openApp(TRIP, {
    position: START,
    routes: {
      ...straightRoutes((body) => {
        if (body.exclude_locations) return noPath();
        const trip = straightTrip(stopsOf(body), { lines: [line] });
        const summary = {
          ...trip.legs[0]?.summary,
          admins: [{ country_code: "GB" }, { country_code: "IE" }],
          admin_crossings: [
            {
              ...{ from_admin_index: 0, to_admin_index: 1 },
              ...{ begin_shape_index: 1, end_shape_index: 2 },
            },
          ],
        };
        return { trip: { ...trip, legs: [{ ...trip.legs[0], summary }] } };
      }),
      "/api/route/trace_attributes": {
        admins: [{ country_code: "GB" }, { country_code: "IE" }],
        edges: [
          { speed_limit: 48, length: 5.65, end_node: { admin_index: 0 } },
          { speed_limit: 50, length: 0.187, end_node: { admin_index: 1 } },
          { speed_limit: 50, length: 100, end_node: { admin_index: 1 } },
        ],
      },
    },
  });
  const { $, device } = app;
  await drive(app);
  await waitFor(() => expect($(".speed-sign")?.textContent).toBe("30"));
  expect($(".speed-sign")?.getAttribute("aria-label")).toBe("Speed limit 30 mph");
  await device.move([6.96, 50.93797], { speed: 13.5, accuracy: 5 });
  await waitFor(() => expect($(".speedometer")?.textContent).toBe("30mph"));
  expect($(".speedometer.over")).toBeNull();
  await device.move([6.9597, 50.93843], { speed: 20, accuracy: 5 });
  await waitFor(() => expect($(".speedometer.over")?.textContent).toBe("45mph"));
  const asked = await askedRouter(app, "trace_attributes");
  const trace = asked.find((b) => b.filters.attributes.includes("edge.speed_limit"));
  expect(trace.filters.attributes).toEqual(
    expect.arrayContaining(["node.admin_index", "admin.country_code"]),
  );
  // Halfway across the edge the router still places us in GB. The 50 continues into IE.
  await device.move([6.9295, 50.98536], { speed: 13.5, accuracy: 5 });
  expect($(".speed-sign")?.getAttribute("aria-label")).toBe("Speed limit 50 km/h");
  expect($(".speedometer")?.textContent).toBe("49km/h");
  await device.move([6.92, 51.00013], { speed: 13.5, accuracy: 5 });
  await waitFor(() => expect($(".speedometer")?.textContent).toBe("49km/h"));
  expect($(".speed-sign")?.getAttribute("aria-label")).toBe("Speed limit 50 km/h");
});

test("navigation keeps the speed limit when the exact route match fails", async () => {
  const app = await openApp(TRIP, {
    position: START,
    routes: {
      ...straightRoutes(),
      "/api/route/trace_attributes": async (request) =>
        (await bodyOf(request)).shape_match === "walk_or_snap"
          ? Response.json({ error_code: 443 }, { status: 400 })
          : { edges },
    },
  });
  await drive(app);
  await waitFor(() => expect(app.$(".speed-sign")?.textContent).toBe("50"));
  const asked = await askedRouter(app, "trace_attributes");
  expect(asked.map((b) => b.shape_match)).toContain("map_snap");
});
