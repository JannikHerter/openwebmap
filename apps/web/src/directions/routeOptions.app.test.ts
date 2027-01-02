// @vitest-environment page
import { expect, test } from "vitest";
import {
  type App,
  act,
  box,
  button,
  change,
  click,
  fill,
  goBack,
  later,
  openApp,
  option,
  screen,
  waitFor,
} from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, noPath, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";
import { type OwnVehicle, vehicleOptions } from "./vehicles.ts";

const TRIP = "/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf";
const routes = straightRoutes();

const planned = ({ $ }: App) => waitFor(() => expect($(".route-summary")).not.toBeNull());
const count = ({ $ }: App) => $(".options-toggle .chip-value")?.textContent;
const openOptions = ({ $ }: App) => click($(".options-toggle"));
const param = (name: string) => new URLSearchParams(location.search).get(name);
const vehicle = () => screen.getByLabelText<HTMLSelectElement>("Vehicle").value;
/** The costing options the app asked routes with, for one costing. */
const askedAs = async (app: App, costing: string) =>
  (await askedRouter(app)).flatMap((b) =>
    b.costing === costing ? b.costing_options[costing] : [],
  );

test("Back from a place on a shared car trip keeps the car for that trip alone", async () => {
  const saved = { vehicle: "scooter", avoidFerries: true };
  const app = await openApp(TRIP, {
    mobile: true,
    routes,
    stored: { "route-options": saved },
  });
  await planned(app);
  expect(localStorage.getItem("owm:route-options")).toBe(JSON.stringify(saved));
  await act(async () => app.map.pointer("click", [6.91, 51]));
  expect(app.$(".place-card")).not.toBeNull();
  await goBack();
  await planned(app);
  await openOptions(app);
  expect(vehicle()).toBe("car");
  expect(localStorage.getItem("owm:route-options")).toBe(JSON.stringify(saved));
  await click(button("Back"));
  await click(button("Directions"));
  await openOptions(app);
  expect(vehicle()).toBe("scooter");
  expect(screen.getByLabelText<HTMLInputElement>("Avoid ferries").checked).toBe(true);
});

test("changing tolls on a shared truck trip remembers only that choice for my own car", async () => {
  const leaf: OwnVehicle = {
    id: "leaf",
    name: "Leaf",
    kind: "car",
    fuel: "electric",
    rangeKm: 240,
    batteryKwh: 39,
    maxKw: 50,
    plugs: ["type2"],
    heightM: 4,
    weightT: 18,
  };
  const app = await openApp(`${TRIP}&veh=truck&th=3.1&tw=3.5&avoid=highways`, {
    routes,
    stored: { "route-options": vehicleOptions(leaf), vehicles: [leaf] },
  });
  await planned(app);
  await openOptions(app);
  await click(screen.getByLabelText("Avoid tolls"));
  await planned(app);
  expect(await askedAs(app, "truck")).toContainEqual(
    expect.objectContaining({ height: 3.1, weight: 3.5, use_tolls: 0, use_highways: 0 }),
  );
  expect(param("avoid")).toBe("tolls,highways");
  await click(button("Back"));
  await click(button("Directions"));
  await openOptions(app);
  expect(vehicle()).toBe("leaf");
  const again = await openApp("/?view=directions", { routes, keepStorage: true });
  await openOptions(again);
  expect(vehicle()).toBe("leaf");
  expect(screen.getByLabelText<HTMLInputElement>("Avoid tolls").checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>("Prefer to avoid motorways").checked).toBe(false);
});

test("the bike type is sent to the router, counted and remembered on this device", async () => {
  const app = await openApp(`${TRIP}&mode=bicycle`, { routes });
  await planned(app);
  expect(count(app)).toBeUndefined();
  await openOptions(app);
  await change(screen.getByLabelText(/^Bike/), "Road bike");
  await waitFor(async () =>
    expect(await askedAs(app, "bicycle")).toContainEqual(
      expect.objectContaining({ bicycle_type: "Road" }),
    ),
  );
  expect(count(app)).toBe("1");

  // a new trip, not from the link (which says so itself: `bike=road`)
  expect(param("bike")).toBe("road");
  const again = await openApp("/?view=directions", { routes, keepStorage: true });
  await click(screen.getByRole("tab", { name: /^Bike/ }));
  expect(count(again)).toBe("1");
  await openOptions(again);
  expect(screen.getByLabelText<HTMLSelectElement>(/^Bike/).value).toBe("road");
});

test("switching from a fuel-saving car to a moped keeps the moped speed", async () => {
  const app = await openApp(`${TRIP}&mode=auto&eco=1`, { routes });
  await openOptions(app);
  const eco = () => screen.queryByLabelText<HTMLInputElement>("Fuel-saving (at most 100 km/h)");
  expect(eco()?.checked).toBe(true);
  await waitFor(async () =>
    expect(await askedAs(app, "auto")).toContainEqual(expect.objectContaining({ top_speed: 100 })),
  );
  await change(screen.getByLabelText("Vehicle"), "Moped / scooter (45 km/h)");
  expect(eco()).toBeNull();
  expect(count(app)).toBe("1");
  expect(param("eco")).toBeNull();
  await waitFor(async () => expect(await askedAs(app, "motor_scooter")).not.toEqual([]));
  for (const asked of await askedAs(app, "motor_scooter"))
    expect(asked).not.toHaveProperty("top_speed");
  await change(screen.getByLabelText("Vehicle"), "Car");
  expect(eco()?.checked).toBe(true);
});

test("truck routing waits for valid dimensions and shares the exact decimals", async () => {
  const truck = `${TRIP}&mode=auto&veh=truck`;
  let app = await openApp(`${truck}&th=4&tw=18`, { routes });
  await planned(app);
  await openOptions(app);
  const height = () => screen.getByLabelText<HTMLInputElement>("Height (m)");
  const weight = () => screen.getByLabelText<HTMLInputElement>("Weight (t)");
  const problem = (field: HTMLElement) =>
    document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent;
  await fill(height(), "6");
  expect(height().getAttribute("aria-invalid")).toBe("true");
  expect(problem(height())).toMatch(/1\.5.*5/);
  expect(app.$(".route-summary")).toBeNull();
  expect(param("th")).not.toBe("6");
  await fill(weight(), "184.5");
  expect(problem(weight())).toMatch(/2.*60/);
  await click(screen.getByRole("tab", { name: /^Bike/ }));
  await planned(app);
  await click(screen.getByRole("tab", { name: /^Truck/ }));
  expect(app.$(".route-summary")).toBeNull();
  const beforeReload = await askedAs(app, "truck");

  app = await openApp(location.href, { routes, keepStorage: true });
  screen.getByText("Check the truck dimensions in Options.");
  // An old link must not route with this device's previous (smaller) truck either.
  app = await openApp(`${truck}&th=43.2&tw=184.5`, { routes, keepStorage: true });
  await openOptions(app);
  expect(height().getAttribute("aria-invalid")).toBe("true");
  expect(weight().getAttribute("aria-invalid")).toBe("true");
  await fill(height(), "3.05");
  expect(app.$(".route-summary")).toBeNull();
  await fill(weight(), "18.25");
  await planned(app);
  // no truck but the valid ones was ever routed
  const size = (height: number, weight: number) => expect.objectContaining({ height, weight });
  for (const asked of beforeReload) expect(asked).toEqual(size(4, 18));
  for (const asked of await askedAs(app, "truck")) expect(asked).toEqual(size(3.05, 18.25));
  expect([param("th"), param("tw")]).toEqual(["3.05", "18.25"]);

  app = await openApp(location.href, { routes, keepStorage: true });
  await planned(app);
  expect(await askedAs(app, "truck")).toContainEqual(size(3.05, 18.25));
});

test("a wheelchair walk can reach the station beside an escalator and says where to check the entrance", async () => {
  const app = await openApp(
    "/?simulate=1&dir=13.41,52.52;13.37,52.525&names=Square|Station&mode=pedestrian&wc=1",
    {
      routes: straightRoutes((body) => {
        const stops = stopsOf(body);
        if (body.costing !== "pedestrian" || body.directions_type === "none")
          return { trip: straightTrip(stops) };
        const nearby = body.locations[1].radius;
        if (body.exclude_locations && !nearby) return noPath();
        return {
          trip: straightTrip(stops, {
            lines: [
              [
                [13.41, 52.52],
                [13.3701, 52.525],
                [13.37, nearby ? 52.52496 : 52.52497],
              ],
            ],
            turns: [
              {
                type: nearby ? 39 : 41,
                instruction: nearby ? "Take the elevator." : "Take the escalator.",
                begin_shape_index: 1,
                end_shape_index: 2,
              },
            ],
          }),
        };
      }),
    },
  );
  await planned(app);
  screen.getByText(/Check the entrance and floor at Station/);
  screen.getByText(/^Kerbs, width and slope aren't checked/);
  expect(screen.queryByText(/^No step-free way found/)).toBeNull();
  const requests = (await askedRouter(app)).filter((b) => b.costing === "pedestrian");
  const first = requests.find((b) => b.alternates);
  const detours = requests.filter((b) => b.exclude_locations);
  expect(detours).toHaveLength(2);
  const [excluded, retry] = detours;
  expect(excluded.locations).toEqual(first.locations);
  expect(retry.locations).toEqual([first.locations[0], { ...first.locations[1], radius: 5 }]);
  expect(retry.exclude_locations).toEqual([{ lon: 13.3701, lat: 52.525 }]);
  expect(retry.exclude_locations).toEqual(excluded.exclude_locations);
  expect(retry.costing_options.pedestrian).toMatchObject({
    type: "wheelchair",
    elevator_penalty: 0,
  });
  await click(button("Start"));
  await waitFor(() =>
    expect(app.$(".navigation")?.textContent).toContain("Check the entrance and floor at Station"),
  );
});

test("a wheelchair walk from a hike's link can still be switched off", async () => {
  const app = await openApp(`${TRIP}&mode=pedestrian&walk=hike&wc=1`, { routes });
  await openOptions(app);
  expect(screen.queryByLabelText("Hardest paths")).toBeNull();
  const wheelchair = screen.getByLabelText<HTMLInputElement>("Wheelchair: avoid steps");
  expect(wheelchair.checked).toBe(true);
  // the route says what nobody checked
  expect(await screen.findByText(/^Kerbs, width and slope aren't checked/)).toBeTruthy();
  // (the switch goes away with it: a hike has none)
  await click(wheelchair);
  expect(screen.queryByLabelText("Wheelchair: avoid steps")).toBeNull();
  expect(screen.queryByText(/^Kerbs, width and slope aren't checked/)).toBeNull();
  // back to the hike the link asked for
  expect(screen.getByLabelText<HTMLSelectElement>("Hardest paths").value).toBe("3");
});

async function routeFromHere(mobile = false) {
  const app = await openApp("/?dir=;6.7735,51.2277&names=|Düsseldorf&mode=auto", {
    mobile,
    routes,
    position: [6.9603, 50.9375],
  });
  await click(box("Start"));
  await click(await option("Your location"));
  await planned(app);
  return app;
}

test("refresh uses the new position even while a place card covers the trip on a phone", async () => {
  const app = await routeFromHere(true);
  const starts = async () => (await askedRouter(app)).map((b) => b.locations[0].lon);
  expect(new Set(await starts())).toEqual(new Set([6.9603]));
  // from here already: nothing to say about where navigation starts
  expect(app.$(".start-from-here")).toBeNull();
  await app.device.move(null);
  await click(button("Refresh route"));
  await act(async () => app.map.pointer("click", [6.87, 51.1]));
  expect(app.$(".place-card")).not.toBeNull();
  expect(app.$(".directions-panel")).toBeNull();
  await app.device.move([6.9, 51]);
  await waitFor(async () => expect(await starts()).toContain(6.9));
  await click(button("Back"));
  await waitFor(() => expect(screen.queryByText("Finding routes…")).toBeNull());
  await planned(app);
  expect(box("Start").value).toBe("Your location");
});

test.each(["denied", "timeout"] as const)(
  "refresh explains the previous position after a GPS error (%s) and lets me retry",
  async (error) => {
    const app = await routeFromHere();
    const starts = async () =>
      (await askedRouter(app))
        .filter((b) => b.costing === "auto" && b.alternates)
        .map((b) => b.locations[0].lon);
    const before = (await starts()).length;
    await app.device.move(error);
    await click(button("Refresh route"));
    await waitFor(async () => expect((await starts()).length).toBeGreaterThan(before));
    expect(new Set(await starts())).toEqual(new Set([6.9603]));
    const notice = screen.getByText(/uses your previous position/);
    expect(notice.textContent).toContain(
      error === "denied" ? "Location access is off" : "Couldn't update your location",
    );

    await app.device.move([6.9, 51]);
    await click(button("Retry location"));
    await waitFor(async () => expect(await starts()).toContain(6.9));
    expect(screen.queryByText(/uses your previous position/)).toBeNull();
    await planned(app);
  },
);

test("optimise stop order takes the order the router found", async () => {
  // Köln → Amsterdam → Düsseldorf → Utrecht: visiting Düsseldorf first is much shorter
  const app = await openApp(
    "/?dir=6.9603,50.9375;4.9003,52.3791;6.7735,51.2277;5.1101,52.0894&names=Köln|Amsterdam|Düsseldorf|Utrecht&mode=auto",
    {
      routes: {
        "/api/route/optimized_route": {
          trip: { locations: [0, 2, 1, 3].map((original_index) => ({ original_index })) },
        },
        ...routes,
      },
    },
  );
  await click(button("Optimise stop order"));
  await waitFor(() => expect(param("names")).toBe("Köln|Düsseldorf|Amsterdam|Utrecht"));
  expect(param("dir")).toMatch(/^6\.96.*;6\.77.*;4\.90.*;5\.11/);
  const [asked] = await askedRouter(app, "optimized_route");
  expect(asked.costing).toBe("auto");
  expect(asked.locations.map((l: { lon: number }) => l.lon)).toEqual([
    6.9603, 4.9003, 6.7735, 5.1101,
  ]);
  // the route for the new order
  await waitFor(async () =>
    expect((await askedRouter(app)).at(-1).locations[1]).toMatchObject({ lon: 6.7735 }),
  );
  await planned(app);
});

test("changing mode and then fixing a visit time discards both late stop order replies", async () => {
  const driving = later();
  const walking = later();
  const app = await openApp(
    "/?dir=6.9732,50.9409;6.974,50.958;6.940605,50.936596;6.9583,50.9413&names=Deutz|Zoo|Rudolfplatz|Dom&mode=auto",
    {
      routes: {
        ...routes,
        "/api/route/optimized_route": async (request) =>
          (await bodyOf(request)).costing === "auto" ? driving.promise : walking.promise,
      },
    },
  );
  await click(button("Optimise stop order"));
  await click(app.$("[data-mode=pedestrian]"));
  await click(button("Optimise stop order"));
  await driving.resolve(new Response(null, { status: 503 }));
  expect(screen.queryByText("Couldn't optimise the stops.")).toBeNull();
  expect(button("Optimising…").hasAttribute("disabled")).toBe(true);

  // A walking route takes the same time, but the order now matters.
  await click(button(/Times at Zoo/));
  await click(screen.getByRole("checkbox", { name: "Be there by" }));
  await click(button("Done"));
  await walking.resolve({
    trip: { locations: [0, 2, 1, 3].map((original_index) => ({ original_index })) },
  });
  expect(param("names")).toBe("Deutz|Zoo|Rudolfplatz|Dom");
});

test("optimising to an inaccessible destination keeps the place and approaches only it by a nearby road", async () => {
  const app = await openApp(
    "/?dir=16.376,48.185;16.36,48.215;16.3371,48.1966;16.37385,48.20817&names=Start|A|B|Stephansdom&mode=auto",
    {
      routes: {
        ...straightRoutes((body) =>
          body.locations[3]?.radius ? { trip: straightTrip(stopsOf(body)) } : noPath(),
        ),
        "/api/route/optimized_route": async (request) => {
          if (!(await bodyOf(request)).locations[3].radius) return noPath();
          return {
            trip: { locations: [0, 2, 1, 3].map((original_index) => ({ original_index })) },
          };
        },
      },
    },
  );
  await click(button("Optimise stop order"));
  await waitFor(() => expect(param("names")).toBe("Start|B|A|Stephansdom"));
  expect(param("dir")?.split(";").at(-1)).toBe("16.373850,48.208170");
  const [first, retry] = await askedRouter(app, "optimized_route");
  const offFerries = { exclude_ferry: true };
  expect(first.locations.map((l: { search_filter: unknown }) => l.search_filter)).toEqual(
    Array(4).fill(offFerries),
  );
  expect(retry.locations).toEqual([
    { lon: 16.376, lat: 48.185, search_filter: offFerries },
    { lon: 16.36, lat: 48.215, search_filter: offFerries },
    { lon: 16.3371, lat: 48.1966, search_filter: offFerries },
    {
      lon: 16.37385,
      lat: 48.20817,
      radius: 150,
      search_filter: {
        ...offFerries,
        exclude_tunnel: true,
        exclude_ramp: true,
        max_road_class: "primary",
      },
    },
  ]);
});

test("optimisation leaves a temporarily closed stop alone", async () => {
  const app = await openApp(
    "/?dir=16.376,48.185;16.36,48.215;16.3371,48.1966;16.37385,48.20817&mode=auto",
    {
      routes: {
        ...straightRoutes((body) =>
          body.date_time && !body.costing_options.auto?.ignore_closures
            ? noPath()
            : { trip: straightTrip(stopsOf(body)) },
        ),
        "/api/route/optimized_route": noPath,
      },
    },
  );
  await click(button("Optimise stop order"));
  await waitFor(() => screen.getByText("Couldn't optimise the stops."));
  expect(await askedRouter(app, "optimized_route")).toHaveLength(1);
});
