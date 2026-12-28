// @vitest-environment page
import { expect, test, vi } from "vitest";
import { openApp, screen, waitFor } from "../test/app.tsx";
import { askedRouter, straightRoutes, straightTrip } from "../test/router.ts";

type Place = [number, number];
const GDANSK: Place = [18.646, 54.352];
const ELBLAG: Place = [19.9, 54.35];
const KALININGRAD: Place = [20.45, 54.71];
const MASURIA: Place = [20.2, 54.2];

/** The router's answer to anything: a trip that ends in Elblag, the nearest road it has. */
const nearest = () => straightRoutes(() => ({ trip: straightTrip([GDANSK, ELBLAG]) }));
const trip = (to: Place) => `/?dir=${GDANSK};${to}&names=Start|End&mode=auto`;

test("a stop outside our countries doesn't get the way to a road far from it", async () => {
  const app = await openApp(trip(KALININGRAD), { routes: nearest() });
  await screen.findByText("No route found.");
  // … and no stop is put on a ferry line
  const [first] = await askedRouter(app);
  expect(first?.locations.map((l: { search_filter: object }) => l.search_filter)).toEqual([
    { exclude_ferry: true },
    { exclude_ferry: true },
  ]);
});

test("in our countries the nearest road is the right answer, however far: a hut, a glacier", async () => {
  const app = await openApp(trip(MASURIA), { routes: nearest() });
  await waitFor(() => expect(app.asked("/api/route/route")).not.toHaveLength(0));
  await screen.findAllByText(/\d+ km/);
  expect(screen.queryByText("No route found.")).toBeNull();
});

test("on the way the first point can be on a ferry", async () => {
  await openApp("/");
  const { fetchLiveRoute, DEFAULT_ROUTE_OPTIONS } = await import("./valhalla.ts");
  const bodies: { locations: { search_filter: object }[] }[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    return Response.json({ trip: straightTrip([GDANSK, ELBLAG]) });
  });
  await fetchLiveRoute([GDANSK, ELBLAG], "auto", DEFAULT_ROUTE_OPTIONS, undefined, undefined, {
    underway: true,
  });
  expect(bodies[0]?.locations.map((l) => l.search_filter)).toEqual([{}, { exclude_ferry: true }]);
});
