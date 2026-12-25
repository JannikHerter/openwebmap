// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, click, fill, openApp, screen, tick, waitFor, within } from "../test/app.tsx";
import { askedRouter, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

// 60 km/h: 30 min for each of the two legs
const TRIP =
  "/?dir=10,50;10.42,50;10.84,50&names=Home|Shop|Friends&mode=auto&at=2026-12-28T08:00:00.000Z";
const NOW = { now: "2026-12-27T12:00:00Z", timeZone: "Europe/Berlin" };

/** What the router was asked for the drive itself: its stops' waits. */
const waiting = async (app: Parameters<typeof askedRouter>[0]) =>
  (await askedRouter(app))
    .filter((body) => body.costing === "auto")
    .map((body) => body.locations.map((l: { waiting?: number }) => l.waiting ?? 0));

const choose = (el: HTMLSelectElement, value: string) =>
  act(async () => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

const row = () => document.querySelector(".stop-times li")?.textContent;
const total = () => document.querySelector(".route-summary-text")?.textContent;

test("a stay moves the arrivals after it, in one request for the drive, and into the link", async () => {
  const app = await openApp(TRIP, { ...NOW, routes: straightRoutes() });
  await waitFor(() => expect(row()).toContain("9:30 AM"));
  expect(total()).toContain("9:00 AM–10:00 AM");
  const before = (await waiting(app)).length;

  await click(button("Times at Shop: Add a stay"));
  const dialog = within(screen.getByRole("dialog"));
  await choose(dialog.getByLabelText<HTMLSelectElement>("Stay"), "45");
  await click(dialog.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(row()).toMatch(/9:30 AM – 10:15 AM.*45 min stay/));
  expect(total()).toMatch(/9:00 AM – 10:45 AM · incl. 45 min at stops/);
  expect((await waiting(app)).slice(before)).toEqual([[0, 2700, 0]]);
  expect(new URL(location.href).searchParams.get("stay")).toBe("1-45");

  // the walk and the ride take as long whenever they go: nothing to ask again
  const asked = (await askedRouter(app)).length;
  await click(screen.getByRole("tab", { name: /Bike/ }));
  await waitFor(() => expect(row()).toContain("45 min stay"));
  const rides = (await askedRouter(app)).length;
  await click(button(/Times at Shop/));
  await click(screen.getByRole("button", { name: "Remove times" }));
  expect(row()).toContain("Add a stay");
  expect((await askedRouter(app)).length).toBe(rides);
  expect(rides).toBeGreaterThanOrEqual(asked);
  expect(new URL(location.href).searchParams.get("stay")).toBeNull();
});

test("a time to leave after needs one more request, and only the first time", async () => {
  const app = await openApp(`${TRIP}&after=1-2026-12-28T11:00Z`, {
    ...NOW,
    routes: straightRoutes(),
  });
  // there at 9:30, on at 12:00
  await waitFor(() => expect(row()).toMatch(/9:30 AM – 12:00 PM/));
  // (React's strict mode, only in tests, starts the first request twice)
  const asked = await waiting(app);
  const drives = asked.filter((stops) => stops[1]);
  expect(drives).toHaveLength(1);
  expect(asked.at(-1)).toBe(drives[0]);
  expect(drives[0]?.[1]).toBeGreaterThan(2.4 * 3600);
  // the shortest order could miss a fixed time; the comparison of departures would, too
  expect(screen.queryByText("Compare departure times")).toBeNull();

  await click(button(/Times at Shop/));
  await fill(
    screen.getByLabelText("Don’t leave before", { selector: "[type=datetime-local]" }),
    "2026-12-28T13:00",
  );
  await click(button("Done"));
  await waitFor(() => expect(row()).toMatch(/9:30 AM – 1:00 PM/));
  expect((await waiting(app)).length).toBe(asked.length + 1);
});

test("it warns of being late and of a place that is closed or closes", async () => {
  const places = [
    ["Shop", 10.42, "Mo-Fr 12:00-18:00"],
    ["Friends", 10.84, "Mo-Fr 08:00-09:45"],
  ] as const;
  const app = await openApp(TRIP, {
    ...NOW,
    stored: {
      recent: places.map(([name, lon, opening_hours]) => ({
        ...{ id: name, name, lngLat: [lon, 50], tags: { opening_hours } },
      })),
    },
    routes: straightRoutes(),
  });
  await waitFor(() => expect(row()).toContain("9:30 AM"));
  // a link's place is a bare pin: its hours come with the place itself
  expect(app.$(".stop-times .fact")).toBeNull();
  for (const [field, name] of [
    ["Stop", "Shop"],
    ["Destination", "Friends"],
  ] as const) {
    await fill(screen.getByRole("combobox", { name: field }), "");
    await click(await screen.findByRole("option", { name: new RegExp(name) }));
  }
  const warnings = () => app.$$(".stop-times .fact").map((el) => el.textContent);
  await waitFor(() =>
    expect(warnings()).toEqual([
      "Shop is closed when you arrive at 9:30 AM · opens 12:00 PM",
      "Friends is closed when you arrive at 10:00 AM · opens Tue, Dec 29, 8:00 AM",
    ]),
  );
  const asked = (await askedRouter(app)).length;
  await click(button(/Times at Shop/));
  await click(screen.getByLabelText("Be there by"));
  await fill(
    screen.getByLabelText("Be there by", { selector: "[type=datetime-local]" }),
    "2026-12-28T09:10",
  );
  await click(button("Done"));
  await waitFor(() => expect(warnings()[0]).toBe("You reach Shop 20 min too late."));
  // it leaves when it was going to: nothing to ask the router
  expect((await askedRouter(app)).length).toBe(asked);
});

test("times are on the stop's clock", async () => {
  // Germany to Lisbon by plane speed: an hour behind there
  await openApp(
    "/?dir=8,50;-9.1,38.7;-9.2,38.8&names=Home|Lisbon|Hotel&mode=auto&at=2026-12-28T08:00:00.000Z&by=1-2026-12-28T11:00Z",
    {
      ...NOW,
      routes: straightRoutes((body) => ({ trip: straightTrip(stopsOf(body), { speed: 1000 }) })),
    },
  );
  await waitFor(() => expect(row()).toMatch(/there by 11:00 AM local time/));
  await click(button(/Times at Lisbon/));
  expect(
    screen.getByLabelText<HTMLInputElement>("Be there by", { selector: "[type=datetime-local]" })
      .value,
  ).toBe("2026-12-28T11:00");
});

test("a drive with a stay ahead arrives after it, and looks for faster ways with it", async () => {
  const app = await openApp(TRIP.replace("?", "?simulate=1&").replace(/&at=.*/, "&stay=1-45"), {
    now: "2026-12-28T08:00:00Z",
    timeZone: "Europe/Berlin",
    routes: straightRoutes(),
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await tick(1_000);
  // an hour on the road, 45 min at the shop
  await waitFor(() => expect(app.$(".nav-eta")?.textContent).toMatch(/^10:4[45] AM(59 min|1 h)/));
  const before = (await waiting(app)).length;
  // the simulation checks after 20 s
  await tick(20_000);
  await waitFor(async () => expect((await waiting(app)).slice(before)).toEqual([[0, 2700, 0]]));
});
