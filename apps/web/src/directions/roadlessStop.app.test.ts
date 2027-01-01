// @vitest-environment page
import { expect, test, vi } from "vitest";
import { openApp, screen, waitFor } from "../test/app.tsx";
import { askedRouter, straightRoutes, straightTrip } from "../test/router.ts";
import { DEFAULT_ROUTE_OPTIONS } from "./travelOptions.ts";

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

/** What valhalla.ts asks the router, whose answers are straight lines through `answer`'s points. */
async function asking(answer: (body: { costing_options: object }) => Place[]) {
  await openApp("/");
  const bodies: { locations: { search_filter: object }[] }[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    bodies.push(body);
    return Response.json({ trip: straightTrip(answer(body)) });
  });
  const { fetchLiveRoute, tripTime } = await import("./valhalla.ts");
  const filters = () => bodies[0]?.locations.map((l) => l.search_filter);
  return { fetchLiveRoute, tripTime, options: DEFAULT_ROUTE_OPTIONS, filters };
}

test("on the way the first point can be on a ferry", async () => {
  const { fetchLiveRoute, options, filters } = await asking(() => [GDANSK, ELBLAG]);
  const underway = { underway: true };
  await fetchLiveRoute([GDANSK, ELBLAG], "auto", options, undefined, undefined, underway);
  expect(filters()).toEqual([{}, { exclude_ferry: true }]);
});

test("a detour from the route and back can start and end on a ferry, the stop itself can't", async () => {
  const { tripTime, options, filters } = await asking(() => [GDANSK, ELBLAG, GDANSK]);
  // (its ends are at sea, far from the roads of the answer)
  const out: Place = [19, 55];
  const back: Place = [19.2, 55];
  expect(await tripTime([out, ELBLAG, back], "auto", options, true)).toBeGreaterThan(0);
  expect(filters()).toEqual([{}, { exclude_ferry: true }, {}]);
});

test("a round trip can have a point of its circle at sea: any way near it will do", async () => {
  const { fetchLiveRoute, options } = await asking(() => [GDANSK, ELBLAG, GDANSK]);
  const route = await fetchLiveRoute([GDANSK, [19.4, 54.7], GDANSK], "auto", options);
  expect(route.shape).not.toHaveLength(0);
});

test("a closure far from the stop is still told from a stop without roads", async () => {
  const stop: Place = [28.207, 59.376];
  const beyond: Place = [28.1, 59.36];
  const near: Place = [28.205, 59.374];
  const { fetchLiveRoute, options } = await asking((body) => [
    [27.5, 59.36],
    JSON.stringify(body.costing_options).includes('"ignore_closures":true') ? near : beyond,
  ]);
  const route = await fetchLiveRoute([[27.5, 59.36], stop], "auto", options);
  expect(route.passesClosure).toBe(true);
});
