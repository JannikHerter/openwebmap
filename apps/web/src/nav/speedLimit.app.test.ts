// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { type App, box, button, click, openApp, option, waitFor } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, straightRoutes } from "../test/router.ts";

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
