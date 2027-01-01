// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  act,
  button,
  change,
  click,
  fill,
  openApp,
  later as pending,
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
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (visible: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!visible);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  return {
    ...app,
    texts,
    awayFor: async (ms: number) => {
      const before = app.asked(BOARD).length;
      await show(false);
      await tick(ms);
      expect(app.asked(BOARD)).toHaveLength(before);
      await show(true);
    },
    rows: () => app.$$(".departure-list li"),
    places: () => texts(".departure-headsign"),
    chips: () => [...new Set(texts(".departure-list .line-chip"))],
    query: () => Object.fromEntries(app.asked(BOARD).at(-1)?.searchParams ?? []),
  };
}

test("returning to the board drops old departures before the refresh answers", async () => {
  const refresh = pending();
  let slow = false;
  const { asked, awayFor, places, texts } = await openStation((url) =>
    slow ? refresh.promise : answer(url),
  );
  const before = asked(BOARD).length;
  expect(places()[0]).toBe("To 0");
  expect(texts(".departure-time")[0]).toBe("in 2 min");
  slow = true;
  await awayFor(10 * 60_000 + 2_000);
  expect(places()[0]).toBe("To 8");
  expect(texts(".departure-time")[0]).toBe("now");
  expect(asked(BOARD)).toHaveLength(before + 1);
  await refresh.resolve(new Response("", { status: 503 }));
  await screen.findByText(/Couldn’t be updated/);
  expect(places()[0]).toBe("To 8");
});

test("the board says it is searching when the last matching train has left", async () => {
  const refresh = pending();
  let reply: object | undefined = recorded;
  const { $, awayFor, rows } = await openStation((url) => reply ?? answer(url));
  const status = () => $(".departures [role=status]")?.textContent;
  expect(rows()).toHaveLength(8);
  reply = refresh.promise;
  await awayFor(10 * 60_000);
  expect(rows()).toHaveLength(0);
  expect(status()).toBe("Searching…");
  await refresh.resolve({ ...recorded, stopTimes: [] });
  expect(status()).toBe("No departures in the next hours.");

  // S 12 is still in the picker, but the next train board has only ICE and S 6.
  reply = undefined;
  await change(screen.getByLabelText("Line"), "S 12");
  expect(status()).toBe("No departures in the next hours.");
  reply = pending().promise;
  await awayFor(60_000);
  expect(status()).toBe("No departures in the next hours.");
});

test("returning refreshes the selected arrival line once and keeps a chosen time", async () => {
  const { asked, awayFor, chips, places, query, texts } = await openStation();
  await click(button("Arrivals"));
  await change(screen.getByLabelText("Line"), "ICE");
  await waitFor(() => expect(places()[0]).toBe("from Origin 1"));
  expect(query()).toMatchObject({ arriveBy: "true", direction: "LATER", n: "150" });
  const filtered = query();
  const before = asked(BOARD).length;
  await awayFor(10 * 60_000 + 45_000);
  expect(asked(BOARD)).toHaveLength(before + 1);
  expect(query()).toEqual(filtered);
  expect(chips()).toEqual(["ICE 104"]);
  expect(places()[0]).toBe("from Origin 1");
  // Neither another short switch nor the old timer (15 s later) asks again.
  await awayFor(5_000);
  await tick(25_000);
  expect(asked(BOARD)).toHaveLength(before + 1);
  await tick(30_000);
  expect(asked(BOARD)).toHaveLength(before + 2);

  await click(button("Choose a time"));
  await fill(screen.getByLabelText("Date and time"), "2026-11-20T19:00");
  const count = asked(BOARD).length;
  await awayFor(10 * 60_000);
  expect(asked(BOARD)).toHaveLength(count + 1);
  expect(query()).toEqual({ ...filtered, time: "2026-11-20T18:00:00.000Z" });
  expect(places()[0]).toBe("from Origin 1");
  expect(texts(".departure-time")[0]).toMatch(/7:01/);
});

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

test("a bus and tram with the same number are labelled by kind only when offered together", async () => {
  const { query, texts } = await openStation((url) => {
    const board = answer(url);
    // The later bus only appears when asking for buses.
    if (url.searchParams.get("mode")?.includes("BUS")) {
      for (const row of board.stopTimes) {
        if ("displayName" in row && row.displayName === "132") row.displayName = "16";
      }
    }
    return board;
  });
  const picker = screen.getByLabelText<HTMLSelectElement>("Line");
  await click(button("Bus"));
  await waitFor(() =>
    expect(texts(".departures option")).toEqual(["All lines", "16", "132", "133"]),
  );
  await click(button("Bus"));
  expect(texts(".departures option")).toEqual([
    "All lines",
    "ICE",
    "S 6",
    "Tram 16",
    "Bus 16",
    "132",
    "133",
  ]);
  await change(picker, "Bus 16");
  expect(query().mode).toContain("BUS");
  expect(picker.options[picker.selectedIndex]?.text).toBe("Bus 16");
  await change(picker, "Tram 16");
  expect(query().mode).toBe("TRAM");
  expect(picker.options[picker.selectedIndex]?.text).toBe("Tram 16");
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

test("a stop whose timetable has ended says so, not that nothing leaves", async () => {
  let noTimetable: object | undefined = { from: "2027-01-01" };
  const app = await openApp("/?place=9.19,45.464&name=Duomo&cat=highway=bus_stop", {
    now: Date.parse("2027-01-05T07:00:00Z"),
    routes: { [BOARD]: () => ({ ...recorded, stopTimes: [], noTimetable }) },
  });
  const text = () => app.$(".departures")?.textContent;
  await screen.findByText(
    "We have no timetable for this stop from Friday, January 1 yet. Buses and trains may still run.",
  );
  expect(text()).not.toMatch(/No departures/);
  // the publisher's new file is there
  noTimetable = undefined;
  await click(button("Arrivals"));
  await waitFor(() => expect(text()).toMatch(/No arrivals in the next hours/));
  expect(text()).not.toMatch(/We have no timetable/);
});

test("a stop with other lines says that departures may be missing", async () => {
  const { rows, $ } = await openStation((url) => ({
    ...answer(url),
    // (none of a kind that is asked for)
    ...(url.searchParams.has("mode") && { stopTimes: [] }),
    noTimetable: { from: "2026-11-15", partly: true },
  }));
  const some =
    /Some departures may be missing here: from Sunday, November 15, we don't have all timetables yet\./;
  expect(rows()).toHaveLength(12);
  expect($(".departures")?.textContent).toMatch(some);
  // still so for a line that has no departure now, although others do
  await change(screen.getByLabelText("Line"), "132");
  await waitFor(() => expect(rows()).toHaveLength(0));
  expect($(".departures")?.textContent).toMatch(some);
});
