// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import {
  type App,
  type AppOptions,
  button,
  click,
  fill,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { breakRules, driveRoutes } from "../test/drive.ts";
import { askedRouter, stopsOf, straightRoutes } from "../test/router.ts";

/** Metres east of home along one straight street (and north of its middle). */
const at = (m: number, side = 0): [number, number] => [6.95 + m / 70_120, 50.943 + side / 111_195];
const leg = (from: number, to: number, instruction: string, side = 0) => {
  const length = Math.abs(to - from) / 1000;
  const summary = { length, time: length * 72 };
  const go = { type: 1, instruction, begin_shape_index: 0, end_shape_index: 1, ...summary };
  const arrive = { type: 4, instruction: "Arrive.", begin_shape_index: 1, end_shape_index: 1 };
  return {
    shape: encodePolyline([at(from, side), at(to, side)], 6),
    maneuvers: [go, { ...arrive, length: 0, time: 0 }],
    summary,
  };
};
// to the bakery and back home the same way, to a door 10 m west of where the car is parked
const tripTo = (bakery: number, side: number) => ({
  legs: [leg(0, bakery, "Head east."), leg(bakery, -10, "Head west.", side)],
  summary: { length: (2 * bakery + 10) / 1000, time: 217 },
});

async function startAt(
  m: number,
  { bakery = 1500, side = 0, ...given }: { bakery?: number; side?: number } & AppOptions = {},
) {
  const trip = tripTo(bakery, side);
  const dir = [0, bakery, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    position: at(m),
    ...given,
    routes: {
      ...driveRoutes,
      "/api/route/route": { trip },
      "/api/route/trace_attributes": {
        shape: encodePolyline([at(0), at(bakery), at(-10)], 6),
        edges: [
          {
            begin_shape_index: 1,
            end_shape_index: 2,
            speeds_non_faded: { current_flow: 5, no_flow: 50 },
          },
        ],
      },
    },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect(app.$(".nav-eta")).not.toBeNull());
  return app;
}
const left = ({ $ }: App) => $(".nav-eta")?.textContent?.split(" · ")[1];

test("out and back on one street, the trip begins on the way out", async () => {
  // GPS puts the parked car 6 m west: nearer to the end of the route than to its start
  const app = await startAt(-6);
  expect(left(app)).toBe("3 km");
  await app.device.move(at(20), { accuracy: 8 });
  await app.device.move(at(500), { accuracy: 8 });
  expect(left(app)).toBe("2.5 km");
  expect(app.speech.said).toEqual([]);
  expect(app.map.data("owm-route-traveled")).toEqual([]);
});

test("the trip opened again on the way back goes on there once the car moves", async () => {
  const app = await startAt(800);
  for (const m of [800, 770, 740]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("750 m");
  // The jam is on the way home. Only the part from the bakery to the car can cover it.
  const [jam] = app.map.data("owm-route-traffic");
  expect(jam.properties.level).toBe("jam");
  const lines = app.map.data("owm-route-traveled");
  expect(lines).toHaveLength(1);
  const gray = lines[0].geometry.coordinates;
  expect(gray).toHaveLength(2);
  expect(gray[0]).toEqual(jam.geometry.coordinates[0]);
  expect(gray[1][0]).toBeCloseTo(at(740)[0], 5);
});

test("a stop reached before losing GPS stays behind on the next reroute", async () => {
  const dir = [0, 1500, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    now: "2026-11-20T17:40:00Z",
    position: at(0),
    routes: straightRoutes({}),
  });
  const { $, device, speech } = app;
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect($(".nav-eta")).not.toBeNull());
  for (const m of [0, 500, 1000, 1450, 1500]) await device.move(at(m), { speed: 10 });
  const reached = "Stop reached: Bakery";
  expect(speech.said).toContain(reached);
  await tick(20_000);
  expect($(".nav-gps")?.textContent).toContain("Waiting for a GPS signal");
  const detour = (north: number): [number, number] => [at(1400)[0], 50.943 + north / 111_195];
  for (const north of [60, 70, 80]) await device.move(detour(north), { speed: 10 });
  await waitFor(() => expect($(".nav-status")).toBeNull());
  expect($(".nav-gps")).toBeNull();
  const stops = stopsOf((await askedRouter(app)).at(-1));
  expect(stops).toHaveLength(2);
  expect(stops[0]?.[1]).toBeCloseTo(detour(80)[1], 5);
  expect(stops[1]?.[0]).toBeCloseTo(at(-10)[0], 5);
  expect(speech.said.filter((line) => line === reached || line === "Recalculating…")).toEqual([
    reached,
    "Recalculating…",
  ]);
});

test("the same when the shared rules fail before they know which way the car goes", async () => {
  const app = await startAt(800, { stored: { sharedNavigationRules: true } });
  const failed = await breakRules();
  for (const m of [800, 770, 740]) await app.device.move(at(m), { accuracy: 8 });
  expect(failed).toHaveBeenCalledOnce();
  expect(left(app)).toBe("750 m");
});

test("after kilometres without a position the car is still on the way out", async () => {
  // GPS puts the car on the side of the way back
  const app = await startAt(0, { bakery: 12_000, side: 3 });
  for (const m of [20, 40, 10_000]) await app.device.move(at(m, 4), { accuracy: 8 });
  expect(left(app)).toBe("14 km");
  for (const m of [10_020, 10_040]) await app.device.move(at(m, 4), { accuracy: 8 });
  expect(left(app)).toBe("14 km");
  expect(app.speech.said.join()).not.toContain("Bakery");
});

const question = "Were you at Bakery?";
const reachedBakery = "Stop reached: Bakery";
const asksNothing = () => expect(screen.queryByText(question)).toBeNull();

/** Seen 40 m from home, then 9 km out on the way back: it may have turned round before the bakery. */
async function backWithoutPosition(given: AppOptions = {}) {
  const app = await startAt(0, { bakery: 12_000, ...given });
  for (const m of [20, 40, 9000]) await app.device.move(at(m), { accuracy: 8 });
  asksNothing();
  for (const m of [8980, 8960]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("9 km");
  screen.getByText(question);
  expect(app.speech.said).toContain(question);
  expect(app.speech.said).not.toContain(reachedBakery);
  return { ...app, routesAsked: (await askedRouter(app)).length };
}
const stopsAskedLast = async (app: App) => stopsOf((await askedRouter(app)).at(-1));

test("a stop on the way out, passed without a position, counts when the driver was there", async () => {
  const app = await backWithoutPosition();
  await click(screen.getByRole("button", { name: "Yes" }));
  asksNothing();
  for (const m of [8940, 8920]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("8.9 km");
  asksNothing();
  expect(await askedRouter(app)).toHaveLength(app.routesAsked);
  // and it stays behind when the car leaves the route
  for (const m of [8900, 8880, 8860]) await app.device.move(at(m, 100), { accuracy: 8 });
  const stops = await stopsAskedLast(app);
  expect(stops).toHaveLength(2);
  expect(stops[1]?.[0]).toBeCloseTo(at(-10)[0], 5);
});

test("the question stays when the shared rules fail on the way", async () => {
  const app = await backWithoutPosition({ stored: { sharedNavigationRules: true } });
  const failed = await breakRules();
  await app.device.move(at(8940), { accuracy: 8 });
  expect(failed).toHaveBeenCalledOnce();
  // (not said again, and answered without waiting for the next position)
  expect(app.speech.said.filter((line) => line === question)).toHaveLength(1);
  await click(screen.getByRole("button", { name: "Yes" }));
  asksNothing();
  await app.device.move(at(8920), { accuracy: 8 });
  expect(left(app)).toBe("8.9 km");
  expect(await askedRouter(app)).toHaveLength(app.routesAsked);
});

test("a stop the driver was not at yet gets a new route", async () => {
  const app = await backWithoutPosition();
  await click(screen.getByRole("button", { name: "No" }));
  asksNothing();
  const stops = await stopsAskedLast(app);
  expect(stops).toHaveLength(3);
  expect(stops[0]?.[0]).toBeCloseTo(at(8960)[0], 5);
  expect(stops[1]?.[0]).toBeCloseTo(at(12_000)[0], 5);
});

test("without an answer a stop stays in the trip, and the question stays once", async () => {
  const app = await backWithoutPosition();
  for (const m of [8900, 8880, 8860]) await app.device.move(at(m, 100), { accuracy: 8 });
  expect(await stopsAskedLast(app)).toHaveLength(3);
  await waitFor(() => expect(app.$(".nav-status")).toBeNull());
  screen.getByText(question);
  expect(app.speech.said.filter((line) => line === question)).toHaveLength(1);
});

test("at the stop after all, there is nothing to ask any more", async () => {
  const app = await backWithoutPosition();
  await app.device.move(at(12_000), { accuracy: 8 });
  asksNothing();
  expect(app.speech.said).toContain(reachedBakery);
});

/** To the bakery 12 km away and back, where the router has a route from everywhere. */
async function startAnywhere(routes: AppOptions["routes"] = {}) {
  const dir = [0, 12_000, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    now: "2026-11-20T17:40:00Z",
    position: at(0),
    routes: { ...straightRoutes({}), ...routes },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect(app.$(".nav-eta")).not.toBeNull());
  return app;
}

test("a gap the driver has answered for is not asked about again", async () => {
  const app = await startAnywhere();
  for (const m of [20, 40]) await app.device.move(at(m), { accuracy: 8 });
  await tick(12 * 60_000);
  for (const m of [9000, 8980, 8960]) await app.device.move(at(m), { accuracy: 8 });
  await click(screen.getByRole("button", { name: "No" }));
  await waitFor(() => expect(app.$(".nav-status")).toBeNull());
  const before = (await askedRouter(app)).length;
  for (const m of [9020, 9040, 9060]) await app.device.move(at(m, 100), { accuracy: 8 });
  await waitFor(() => expect(app.$(".nav-status")).toBeNull());
  expect((await askedRouter(app)).length).toBeGreaterThan(before);
  asksNothing();
});

/** On the way out at 5 km, `minutes` without a position, then back at 3 km on another street. */
async function offTheRouteAfter(minutes: number) {
  const app = await startAnywhere();
  for (const m of [20, 40, 1500, 3000, 5000]) await app.device.move(at(m), { speed: 20 });
  await tick(minutes * 60_000);
  for (const m of [3000, 2980, 2960]) await app.device.move(at(m, 200), { speed: 20 });
  await waitFor(() => expect(app.$(".nav-status")).toBeNull());
  expect(await stopsAskedLast(app)).toHaveLength(3);
  return app;
}

test("a new route after a long gap asks about the stop, and goes on without it", async () => {
  const app = await offTheRouteAfter(12);
  expect(app.speech.said.slice(-2)).toEqual(["Recalculating…", question]);
  await click(screen.getByRole("button", { name: "Yes" }));
  const stops = await stopsAskedLast(app);
  expect(stops).toHaveLength(2);
  expect(stops[1]?.[0]).toBeCloseTo(at(-10)[0], 5);
  await waitFor(() => expect(app.$(".nav-status")).toBeNull());
  asksNothing();
});

test("the new route goes to the stop already when the driver was not there", async () => {
  const app = await offTheRouteAfter(12);
  const asked = (await askedRouter(app)).length;
  await click(screen.getByRole("button", { name: "No" }));
  asksNothing();
  expect(await askedRouter(app)).toHaveLength(asked);
});

test("a gap too short to have been at the stop asks nothing", async () => {
  await offTheRouteAfter(2);
  asksNothing();
});

test("a stop added in a gap is not asked about", async () => {
  const properties = { name: "Cafe Roma", osm_type: "N", osm_id: 1, city: "Cologne" };
  const cafe = {
    features: [{ geometry: { type: "Point", coordinates: at(2500) }, properties }],
  };
  const app = await startAnywhere({ "/api/search/api": cafe, "/api/search/brand": cafe });
  for (const m of [20, 1000, 2000]) await app.device.move(at(m), { speed: 0 });
  await click(button("Search along route"));
  const search = within(app.$("dialog.drive-search[open]") as HTMLElement);
  await fill(search.getByRole("searchbox"), "Cafe Roma");
  await click(search.getByRole("button", { name: "Search along route" }));
  await tick(70_000);
  await click(await screen.findByRole("button", { name: "Add stop" }));
  await waitFor(async () => expect(await stopsAskedLast(app)).toHaveLength(4));
  for (const m of [2100, 2120, 2140]) await app.device.move(at(m, 100), { speed: 20 });
  await waitFor(() => expect(app.$(".nav-status")).toBeNull());
  // (the new route was asked for from here)
  expect((await stopsAskedLast(app))[0]?.[1]).toBeCloseTo(at(0, 100)[1], 5);
  expect(app.speech.said.join()).not.toContain("Were you at");
});

test("with few positions the car goes on from the stop it was at", async () => {
  const app = await startAt(9800, { bakery: 12_000 });
  // (the way out, once the car moves)
  for (const m of [9820, 12_000, 11_400, 11_380]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("11 km");
  expect(app.speech.said.join()).toContain("Bakery");
});
