// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { lineLength } from "../lib/geo.ts";
import { type App, click, fill, openApp, screen, waitFor } from "../test/app.tsx";
import { askedRouter, straightRoutes } from "../test/router.ts";

// 55 km of motorway without a limit, which the router takes at 100 km/h
const DRIVE = "/?dir=9.74,52.37;10.53,52.28&mode=auto";
const km =
  lineLength([
    [9.74, 52.37],
    [10.53, 52.28],
  ]) / 1000;
const routes = {
  ...straightRoutes({ speed: 100, summary: { has_highway: true } }),
  "/api/route/trace_attributes": {
    edges: [
      {
        length: km,
        use: "road",
        road_class: "motorway",
        speed_limit: "unlimited",
        speeds_non_faded: { no_flow: 100 },
      },
    ],
  },
};

const speed = (label: RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const WALK = /^Walking speed/;
const RIDE = /^Cycling speed/;
const CAR = /^Speed on unrestricted motorways/;

/** Opens a trip on a fresh page, with what this device remembers, and its options. */
async function open(url: string, keepStorage = true) {
  const app = await openApp(url, { routes, keepStorage });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await click(app.$(".options-toggle"));
  return app;
}
const short = (mode: string) => `/?dir=9.74,52.37;9.74,52.395&mode=${mode}`;
const askedFor = async (app: App, costing: string) =>
  (await askedRouter(app)).flatMap((b) =>
    b.costing === costing ? b.costing_options[costing] : [],
  );

test("personal speeds are saved separately for later trips and can be cleared", async () => {
  const walk = await open(short("pedestrian"), false);
  await fill(speed(WALK), "5");
  await waitFor(async () =>
    expect(await askedFor(walk, "pedestrian")).toContainEqual(
      expect.objectContaining({ walking_speed: 5 }),
    ),
  );

  const ride = await open(short("bicycle"));
  expect(speed(RIDE).value).toBe("");
  await fill(speed(RIDE), "24");
  await waitFor(async () =>
    expect(await askedFor(ride, "bicycle")).toContainEqual(
      expect.objectContaining({ cycling_speed: 24 }),
    ),
  );

  const drive = await open(DRIVE);
  const duration = () => drive.$(".route-summary-main strong")?.textContent;
  await waitFor(() => expect(duration()).toBe("33 min"));
  await fill(speed(CAR), "180");
  await waitFor(() => expect(duration()).toBe("18 min"));

  await open(DRIVE);
  expect(speed(CAR).value).toBe("180");
  await open(short("pedestrian"));
  expect(speed(WALK).value).toBe("5");
  await fill(speed(WALK), "");
  const cleared = await open(short("pedestrian"));
  expect(speed(WALK).value).toBe("");
  const asked = await askedFor(cleared, "pedestrian");
  expect(asked).not.toHaveLength(0);
  for (const options of asked) expect(options).not.toHaveProperty("walking_speed");
});
