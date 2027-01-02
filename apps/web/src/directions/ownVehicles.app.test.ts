// @vitest-environment page
import { expect, test } from "vitest";
import { densify, type LngLat } from "../lib/geo.ts";
import {
  type App,
  button,
  change,
  click,
  fill,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { askedRouter, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const ALONG = "/api/places/v1/charging/along";
const COLOGNE_BERLIN = "/?dir=6.9603,50.9375;13.3777,52.5163&names=Köln|Berlin&mode=auto";
const routes = {
  ...straightRoutes((body) => {
    const [from, to] = stopsOf(body) as [LngLat, LngLat];
    // a point every few km, as a real road has
    return { trip: straightTrip([from, to], { lines: [densify([from, to], 3000)] }) };
  }),
  [ALONG]: { locations: [], fetched: { bnetza: "2026-12-01T00:00:00Z" } },
};
const vehicle = () => screen.getByLabelText<HTMLSelectElement>("Vehicle");
const showOptions = async ({ $ }: App) => {
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await click($(".options-toggle"));
};
const plugsAsked = (app: App) => app.asked(ALONG).at(-1)?.searchParams.get("minKw");

test("an own electric car fills in the options, and its data stays on the device", async () => {
  let app = await openApp(COLOGNE_BERLIN, { routes });
  await showOptions(app);
  const requests = (await askedRouter(app)).length;
  await click(button("Add your vehicle"));
  const form = within(screen.getByRole("dialog", { name: "Your vehicle" }));
  await fill(form.getByLabelText("Name"), "Leaf");
  await change(form.getByLabelText("Engine"), "Electric");
  await fill(form.getByLabelText("Electric car: range (km)"), "240");
  await fill(form.getByLabelText("Usable battery (kWh) (optional)"), "39");
  await click(form.getByLabelText("CCS"));
  // a car without a plug can't charge anywhere
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  await click(form.getByLabelText("Type 2"));
  await click(form.getByRole("button", { name: "Save" }));

  expect(vehicle().selectedOptions[0]?.textContent).toBe("Leaf");
  // the car knows these, the charge is the trip's
  expect(screen.queryByLabelText("Engine")).toBeNull();
  expect(screen.queryByLabelText("Electric car: range (km)")).toBeNull();
  screen.getByLabelText("Charge at departure");
  await waitFor(() => expect(plugsAsked(app)).toBe("11"));
  await waitFor(() => expect(location.search).toMatch(/[?&]ev=240$/));
  // the battery changes nothing about the road
  expect(await askedRouter(app)).toHaveLength(requests);

  // reloading one's own trip keeps the car
  app = await openApp(location.pathname + location.search, { routes, keepStorage: true });
  await showOptions(app);
  expect(vehicle().selectedOptions[0]?.textContent).toBe("Leaf");
  await waitFor(() => expect(plugsAsked(app)).toBe("11"));

  // someone else's link is about their car, with the usual plug
  app = await openApp(`${COLOGNE_BERLIN}&ev=400`, { routes, keepStorage: true });
  await showOptions(app);
  expect(vehicle().value).toBe("car");
  await waitFor(() => expect(plugsAsked(app)).toBe("50"));

  // Changing that car's range doesn't change the Leaf selected for the next trip.
  await fill(screen.getByLabelText("Electric car: range (km)"), "350");
  expect(location.search).toContain("ev=350");
  expect(JSON.parse(localStorage.getItem("owm:route-options") ?? "{}").evRangeKm).toBe(240);

  await change(vehicle(), "Leaf");
  await waitFor(() => expect(location.search).toMatch(/[?&]ev=240$/));
  await click(button("Change Leaf"));
  const again = within(screen.getByRole("dialog", { name: "Your vehicle" }));
  expect(again.getByLabelText<HTMLInputElement>("Usable battery (kWh) (optional)").value).toBe(
    "39",
  );
  await click(again.getByRole("button", { name: "Delete vehicle" }));
  expect(vehicle().value).toBe("car");
  expect(within(vehicle()).queryByText("Leaf")).toBeNull();
  await waitFor(() => expect(plugsAsked(app)).toBe("50"));
});

test("an own truck brings its size, and another vehicle leaves it alone", async () => {
  // (with an electric car's range set before)
  let app = await openApp(`${COLOGNE_BERLIN}&ev=300`, { routes });
  await showOptions(app);
  await click(button("Add your vehicle"));
  const form = within(screen.getByRole("dialog", { name: "Your vehicle" }));
  await fill(form.getByLabelText("Name"), "Camper");
  await change(form.getByLabelText("Vehicle"), "Truck / large camper");
  await fill(form.getByLabelText("Height (m)"), "3.1");
  await fill(form.getByLabelText("Weight (t)"), "3.5");
  await click(form.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(location.search).toContain("veh=truck&th=3.1&tw=3.5"));
  app = await openApp(location.pathname + location.search, { routes, keepStorage: true });
  await showOptions(app);
  expect(vehicle().selectedOptions[0]?.textContent).toBe("Camper");
  expect(screen.queryByLabelText("Height (m)")).toBeNull();
  await change(vehicle(), "Motorcycle");
  await waitFor(() => expect(location.search).toContain("veh=motorcycle"));
  expect(vehicle().value).toBe("motorcycle");
});
