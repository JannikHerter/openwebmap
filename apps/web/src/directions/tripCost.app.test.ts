// @vitest-environment page
import type { FuelResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { change, click, fill, openApp, screen, waitFor, within } from "../test/app.tsx";
import { stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

/** What a trip costs: 200 km at 100 km/h, 11.9 l of petrol. The prices are made up. */
const FUEL = "/api/places/v1/fuel";
const TRIP = "/?dir=2.3500,48.8600;0.0000,47.9000&names=Paris|Ziel&mode=auto";
const nothing: FuelResponse = { stations: [], sources: {}, max: [] };
const around: FuelResponse = {
  stations: [
    {
      ...{ id: "fuel:fr:1", name: "", lngLat: [2.35, 48.86], country: "fr", source: "fr" },
      prices: { e10: 1.899, diesel: 1.999 },
      updated: "2026-12-18T10:08+01:00",
    },
  ],
  sources: { fr: { name: "Prix des carburants (Licence Ouverte 2.0)", url: "https://a.example" } },
  max: [],
};
const drive = (fuel: FuelResponse | (() => Response), countries: string[]) => ({
  routes: {
    ...straightRoutes((body) => {
      const trip = straightTrip(stopsOf(body), { speed: 100 });
      for (const { summary } of trip.legs)
        summary.admins = countries.map((country_code) => ({ country_code }));
      return { trip };
    }),
    [FUEL]: fuel,
  },
});
const stored = () => JSON.parse(localStorage.getItem("owm:trip-prices") ?? "{}");
const dialog = () => within(screen.getByRole("dialog", { name: "Cost of this trip" }));
const save = () => click(dialog().getByRole("button", { name: "Save" }));

test("without a price there is only a way to enter one, and the own price stays here", async () => {
  // (a server without the prices)
  const none = () => new Response("", { status: 404 });
  let app = await openApp(TRIP, drive(none, ["DE"]));
  const enter = await screen.findByRole("button", { name: "Work out the cost" });
  expect(app.$(".route-facts")?.textContent).not.toMatch(/without tolls|€/);
  await click(enter);
  const text = () => screen.getByRole("dialog").textContent;
  expect(text()).toContain("without tolls, vignettes, ferries and parking");
  expect(text()).not.toMatch(/abroad|kWh|€/);
  await fill(dialog().getByLabelText("Your price per l"), "1.7");
  expect(text()).toMatch(/≈ 11\.\d l × €1\.70\/l ≈ €20/);
  await save();
  await screen.findByRole("button", { name: "≈ €20 without tolls" });
  expect(stored()).toMatchObject({ people: 1, petrol: { price: 1.7, currency: "EUR" } });
  expect(location.search).not.toMatch(/1\.7|price/);

  // kept for the next trip, which doesn't ask for prices any more
  app = await openApp(TRIP, { ...drive(around, ["FR"]), keepStorage: true });
  await click(await screen.findByRole("button", { name: "≈ €20 without tolls" }));
  // to compare: the price around the start, asked for with the details
  await waitFor(() => expect(text()).toContain("Super E10, €1.899/l"));
  expect(app.asked(FUEL).length).toBeGreaterThan(0);
  await fill(dialog().getByLabelText("People in the car"), "3");
  await save();
  await screen.findByRole("button", { name: "≈ €20 without tolls · €6.80 per person" });

  // diesel has a price of its own
  await click(app.$(".options-toggle"));
  await change(screen.getByLabelText("Engine"), "Diesel");
  await screen.findByRole("button", { name: /^≈ €19 without tolls/ });
});

test("the published price around the start counts until there is an own one", async () => {
  const app = await openApp(TRIP, drive(around, ["FR", "BE"]));
  await click(await screen.findByRole("button", { name: "≈ €23 without tolls" }));
  expect(new Set(app.asked(FUEL).map((url) => url.searchParams.get("bbox")))).toEqual(
    new Set(["2.25000,48.75000,2.55000,49.05000"]),
  );
  const text = screen.getByRole("dialog").textContent;
  expect(text).toMatch(/reported Dec 18, 10:08\sAM\. Source: Prix des carburants/);
  expect(text).toContain("The same price counts abroad too");
  // it isn't theirs by looking at it
  await save();
  expect(stored()).toEqual({ people: 1 });
  await screen.findByRole("button", { name: "≈ €23 without tolls" });
});

test("a trip uses the snapshot currency in the total, calculation and source", async () => {
  const fuel: FuelResponse = {
    ...nothing,
    stations: [
      {
        id: "fuel:is:ao_000",
        name: "Baldursnes",
        lngLat: [2.35, 48.86],
        updated: "2026-12-18T10:08+00:00",
        country: "is",
        source: "is",
        currency: "ISK",
        prices: { petrol: 232.1 },
      },
    ],
    sources: { is: { name: "Gasvaktin (MIT)", url: "https://example.org", snapshot: true } },
  };
  await openApp(TRIP, drive(fuel, ["IS"]));
  await click(await screen.findByRole("button", { name: /≈ ISK\s2,800 without tolls/ }));
  const text = screen.getByRole("dialog").textContent;
  expect(text).toMatch(/ISK\s232\.10\/l ≈ ISK\s2,800/);
  expect(text).toMatch(/ISK\s232\.10\/l: .*Snapshot Dec 18, 10:08\sAM\. Source: Gasvaktin/);
  expect(text).not.toContain("€");
});

test("an electric car's range stays a range, and an old price says so", async () => {
  const at = Date.now() - 300 * 86_400_000;
  const app = await openApp(`${TRIP}&ev=500`, {
    ...drive(nothing, ["CH"]),
    stored: { "trip-prices": { electric: { price: 0.3, currency: "CHF", at } } },
  });
  const line = await screen.findByRole("button", {
    name: /^≈ CHF\s\d+–\d+ without tolls · price from \w+ \d{4}$/,
  });
  await click(line);
  expect(screen.getByRole("dialog").textContent).toContain(
    "Charging on the way usually costs more",
  );
  // nobody publishes what a kWh costs at home
  expect(app.asked(FUEL)).toEqual([]);
  // still right: saving confirms it
  await save();
  await screen.findByRole("button", { name: /^≈ CHF\s\d+–\d+ without tolls$/ });
});

test("a motorcycle's cost isn't guessed from a car's litres", async () => {
  const app = await openApp(`${TRIP}&veh=motorcycle`, drive(around, ["FR"]));
  await waitFor(() => expect(app.$(".route-facts")?.textContent).toContain("l petrol"));
  expect(screen.queryByText(/without tolls|Work out/)).toBeNull();
});
