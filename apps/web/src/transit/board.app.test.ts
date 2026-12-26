// @vitest-environment page
import { expect, test } from "vitest";
import {
  button,
  change,
  click,
  fill,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import recorded from "./fixtures/stoptimes-koeln-hbf.json" with { type: "json" };

// The board of a stop's place card: more rows, another time, arrivals, filters, failed refreshes.

const BOARD = "/api/transit/v6/stoptimes";
const NOW = "2026-11-20T17:45:00Z";
const [example] = recorded.stopTimes;

const LINES = [
  { mode: "BUS", displayName: "132" },
  { mode: "TRAM", displayName: "16" },
  { mode: "BUS", displayName: "133" },
  { mode: "SUBURBAN", displayName: "S6" },
  { mode: "HIGHSPEED_RAIL", displayName: "42", tripShortName: "000104" },
];

const later = (iso: string, min: number) => new Date(Date.parse(iso) + min * 60_000).toISOString();

/** A big station: a ride a minute from the time asked for, of the kinds asked for, for 2 minutes. */
function answer(url: URL) {
  const q = url.searchParams;
  const modes = q.get("mode")?.split(",");
  const lines = LINES.filter((l) => !modes || modes.includes(l.mode));
  const stopTimes = Array.from({ length: Number(q.get("n")) }, (_, i) => {
    // (the timetable is in whole minutes)
    const now = new Date(Date.now() - (Date.now() % 60_000)).toISOString();
    const arrival = later(q.get("time") ?? now, i);
    const departure = later(arrival, 2);
    const times = { arrival, scheduledArrival: arrival, departure, scheduledDeparture: departure };
    return {
      ...example,
      ...lines[i % lines.length],
      tripId: `trip-${i}`,
      headsign: `To ${i}`,
      tripFrom: { name: `Origin ${i}` },
      place: { ...example?.place, name: "Köln Hbf", ...times },
    };
  });
  return { ...recorded, stopTimes };
}

async function openStation(route: (url: URL) => Response | object = answer, routes: Routes = {}) {
  const app = await openApp("/?place=6.9583,50.943&name=Köln Hbf&cat=railway=station", {
    // (off the full and the half minute, where rows leave and "in 2 min" becomes "in 1 min":
    // the clock also runs on with the test)
    now: Date.parse(NOW) + 10_000,
    routes: { ...routes, [BOARD]: (_, url) => route(url) },
  });
  await waitFor(() => expect(app.$(".departures .departure-list")).not.toBeNull());
  const texts = (selector: string) => app.$$(selector).map((el) => el.textContent);
  return {
    ...app,
    texts,
    rows: () => app.$$(".departure-list li"),
    places: () => texts(".departure-headsign"),
    chips: () => [...new Set(texts(".departure-list .line-chip"))],
    query: () => Object.fromEntries(app.asked(BOARD).at(-1)?.searchParams ?? []),
  };
}

test("Show more brings more rows, first of those that are there", async () => {
  const { rows, query } = await openStation();
  expect(rows()).toHaveLength(12);
  expect(query()).toMatchObject({ n: "60" });
  await click(button("Show more"));
  await click(button("Show more"));
  expect(rows()).toHaveLength(60);
  expect(query()).toMatchObject({ n: "60" });
  await click(button("Show more"));
  await waitFor(() => expect(rows()).toHaveLength(84));
  expect(query()).toMatchObject({ n: "150" });
  for (let i = 0; i < 3; i++) await click(button("Show more"));
  expect(rows()).toHaveLength(150);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("a kind and a line are asked for: the board then reaches further than the mixed one", async () => {
  const { chips, query, places } = await openStation();
  const options = () =>
    [...screen.getByLabelText<HTMLSelectElement>("Line").options].map((o) => o.text);
  expect(options()).toEqual(["All lines", "ICE", "S 6", "16", "132", "133"]);
  await click(button("Train"));
  expect(chips()).toEqual(["S 6", "ICE 104"]);
  await waitFor(() => expect(query().mode).toMatch(/^HIGHSPEED_RAIL,.*SUBURBAN/));
  expect(options()).toEqual(["All lines", "ICE", "S 6"]);

  await change(screen.getByLabelText("Line"), "ICE");
  await waitFor(() => expect(query().n).toBe("150"));
  expect(chips()).toEqual(["ICE 104"]);
  await waitFor(() => expect(places().slice(0, 2)).toEqual(["To 1", "To 3"]));

  // the other kinds are still there to choose, and all of them again
  await click(button("Tram"));
  await waitFor(() => expect(query().mode).toBe("TRAM"));
  expect(chips()).toEqual(["16"]);
  await click(button("Tram"));
  await waitFor(() => expect(query()).not.toHaveProperty("mode"));
  expect(chips()).toHaveLength(5);
});

test("arrivals say where they come from, and open the stops before this one", async () => {
  const [first] = answer(new URL(`http://x${BOARD}?n=1&time=${NOW}`)).stopTimes;
  const at = (name: string, time: string) => ({
    ...first?.place,
    name,
    stopId: name,
    parentId: name,
    scheduledArrival: time,
    scheduledDeparture: time,
  });
  const trip = {
    legs: [
      {
        from: at("Origin 0", later(NOW, -30)),
        intermediateStops: [first?.place],
        to: at("To 0", later(NOW, 30)),
      },
    ],
  };
  const { places, query, texts } = await openStation(answer, { "/api/transit/v6/trip": trip });
  expect(places()[0]).toBe("To 0");
  expect(texts(".departure-time")[0]).toBe("in 2 min");
  await click(button("Arrivals"));
  await waitFor(() => expect(places()[0]).toBe("from Origin 0"));
  expect(texts(".departure-time")[0]).toBe("now");
  // (without a direction MOTIS answers with those before the time)
  expect(query()).toMatchObject({ arriveBy: "true", direction: "LATER" });

  await click(button(/from Origin 0/));
  const dialog = within(screen.getByRole("dialog", { name: "from Origin 0" }));
  await dialog.findByText("Arrival stop");
  expect(texts(".trip-stops li strong")).toEqual(["Origin 0", "Köln Hbf", "To 0"]);
});

test("a chosen time is on the stop's clock, and another day is named", async () => {
  const { $$, query, rows, texts } = await openStation();
  expect($$(".departure-list h4")).toHaveLength(0);
  await click(button("Choose a time"));
  await fill(screen.getByLabelText("Date and time"), "2026-11-21T23:55");
  // in Cologne, wherever the device is
  await waitFor(() => expect(query().time).toBe("2026-11-21T22:55:00.000Z"));
  await waitFor(() => expect(texts(".departure-list h4")).toHaveLength(2));
  expect(texts(".departure-list h4")).toEqual(["Saturday, November 21", "Sunday, November 22"]);
  expect(rows()[0]?.querySelector("h4")).not.toBeNull();
  await click(button("Choose a time"));
  await waitFor(() => expect(query()).not.toHaveProperty("time"));
  expect(screen.queryByLabelText("Date and time")).toBeNull();
});

test("a failed refresh keeps the rows still to come and says so", async () => {
  let down = false;
  const { rows, places } = await openStation((url) =>
    down ? new Response("", { status: 503 }) : answer(url),
  );
  expect(places()[0]).toBe("To 0");
  down = true;
  await tick(60_000);
  const stale = await screen.findByText(/Couldn’t be updated/);
  expect(rows()).toHaveLength(12);
  await tick(4 * 60_000);
  await waitFor(() => expect(places()[0]).toBe("To 3"));
  // a kind chosen meanwhile: those of the rows that are there
  await click(button("Tram"));
  await waitFor(() => expect(screen.queryByText(/Couldn’t be updated/)).not.toBeNull());
  expect(rows().length).toBeGreaterThan(5);
  // nothing is known of the arrivals
  await click(button("Arrivals"));
  await screen.findByText(/Arrivals are not available right now/);
  expect(rows()).toHaveLength(0);
  down = false;
  await click(within(screen.getByRole("region", { name: "Arrivals" })).getByText("Try again"));
  await waitFor(() => expect(places()[0]).toMatch(/^from Origin/));
  expect(stale.isConnected).toBe(false);
});
