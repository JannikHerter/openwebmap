// @vitest-environment page
import { expect, test } from "vitest";
import {
  button,
  click,
  fill,
  goBack,
  goForward,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import type { MotisPlanResponse } from "./motis.ts";

/*
 * Exactly these trains, saved at 18:40 of Friday, 20 November 2026: RB 48 at 18:52 and ICE 118 at
 * 18:58 from Köln, there at 19:26.
 */
const PLAN = "/api/transit/v6/plan";
const TRIP = "/api/transit/v6/trip";
const BOARD = "/api/transit/v6/stoptimes";
const URL_ = "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";
const plan = plans as unknown as MotisPlanResponse;
const legs = plan.itineraries.flatMap((i) => i.legs);

type Now = { late?: number; cancelled?: boolean; id?: string };
/** What the service knows: by the trip ids of the search, under new ones after an import (`id`). */
function service(now: Record<string, Now> = {}, { imported = false, down = false } = {}) {
  const shifted = (iso: string, min = 0) => new Date(Date.parse(iso) + min * 60_000).toISOString();
  const idNow = (id: string) => (imported ? (now[id]?.id ?? "") : id);
  const trip = (_: Request, url: URL) => {
    if (down) return new Response("", { status: 503 });
    const id = url.searchParams.get("tripId");
    const leg = legs.find((l) => l.tripId && idNow(l.tripId) === id);
    if (!leg) return new Response("{}", { status: 404 });
    const { late, cancelled = false } = now[leg.tripId ?? ""] ?? {};
    const from = {
      scheduledDeparture: leg.scheduledStartTime,
      departure: shifted(leg.startTime, late),
    };
    const to = { scheduledArrival: leg.scheduledEndTime, arrival: shifted(leg.endTime, late) };
    return {
      legs: [
        {
          ...leg,
          from: { ...leg.from, ...from },
          to: { ...leg.to, ...to },
          realTime: true,
          cancelled,
        },
      ],
    };
  };
  const board = () => ({
    stopTimes: legs
      .filter((l) => l.tripId && idNow(l.tripId))
      .map((l) => ({
        ...l,
        tripId: idNow(l.tripId ?? ""),
        place: { ...l.from, scheduledDeparture: l.scheduledStartTime },
      })),
  });
  return { ...driveRoutes, [PLAN]: plan, [TRIP]: trip, [BOARD]: board };
}
const [RB, ICE] = [legs[1]?.tripId ?? "", legs[3]?.tripId ?? ""];

const stored = () => JSON.parse(localStorage.getItem("owm:saved-connections") ?? "[]");
const ROW = /^Düsseldorf Hbf Fri, Nov 20/;
const berlin = { timeZone: "Europe/Berlin", keepStorage: true };

/** Finds and saves the first connection, on Friday at 18:40. */
async function save() {
  await openApp(URL_, {
    now: "2026-11-20T17:40:00Z",
    timeZone: "Europe/Berlin",
    routes: service(),
  });
  await click(
    await screen.findByRole("button", { name: /^Save this connection \(Fri, Nov 20, 6:50 PM\)$/ }),
  );
  await screen.findByRole("button", { name: /^Remove saved connection/ });
}

/** The app of later, with the saved connection opened from the home screen. */
async function reopen(now: string, routes = service(), timeZone = "Europe/Berlin") {
  const app = await openApp("/", { ...berlin, now, routes, timeZone });
  await click(button(ROW));
  await waitFor(() => expect(app.$(".route-details")).not.toBeNull());
  const status = () => app.$(".live-trip")?.textContent ?? "";
  return { ...app, status, searches: () => app.asked(PLAN).length };
}

test("saving one connection and pinning the way are two things, and say so", async () => {
  await save();
  expect(button("Remove saved connection")).toBeTruthy();
  expect(button("Pin route (always leaves now)")).toBeTruthy();
  await click(button("Name connection"));
  await fill(screen.getByRole("textbox", { name: "Name" }), "To Grandma");
  await click(button("Save"));
  // the name and the trains are nowhere but on the device
  expect(location.href).not.toMatch(/Grandma|title|_de_/);
  await click(button("Back"));
  const home = within(
    screen.getByRole("heading", { name: "Saved connections" }).parentElement as HTMLElement,
  );
  expect(home.getByRole("button", { name: /^To Grandma/ }).textContent).toBe(
    "To GrandmaFri, Nov 20, 6:50 PM–7:26 PMKöln Hbf – Düsseldorf Hbf · RB 48 · ICE 118",
  );
  expect(screen.queryByText("Pinned routes")).toBeNull();
  await click(home.getByRole("button", { name: "Remove To Grandma" }));
  expect(stored()).toEqual([]);
});

test("adding a stop keeps pinning available without touching the same trains saved earlier", async () => {
  await save();
  const before = stored();
  const via = "/?dir=6.9583,50.9430;6.9751,50.9408;6.7942,51.2199&mode=transit&stay=1-2";
  await openApp(via, { ...berlin, now: "2026-11-20T17:45:00Z", routes: service() });
  const pin = await screen.findByRole("button", { name: "Pin route (always leaves now)" });
  expect(
    screen.queryAllByRole("button", {
      name: /^(Save this connection|Remove saved connection|Name connection)/,
    }),
  ).toHaveLength(0);
  expect(
    screen.getByText(
      "With added stops, you can pin the route but can’t save this exact connection.",
    ),
  ).toBeTruthy();
  await click(pin);
  const [query] = JSON.parse(localStorage.getItem("owm:pinned-routes") ?? "[]");
  expect(new URLSearchParams(query).get("stay")).toBe("1-2");
  expect(stored()).toEqual(before);
});

test("it opens as exactly those trains, says what changed, and keeps that for offline", async () => {
  await save();
  const { status, searches, $$, asked } = await reopen(
    "2026-11-20T17:45:00Z",
    service({ [ICE]: { late: 9 } }),
  );
  await waitFor(() => expect(status()).toContain("Live times, as of 6:45"));
  expect($$(".itinerary-option")).toHaveLength(1);
  expect($$(".live-trip li").map((el) => el.textContent)).toEqual([
    "ICE 118 now leaves Köln Messe/Deutz Bf at 7:07 PM instead of 6:58 PM.",
    "You now arrive at 7:35 PM instead of 7:26 PM.",
  ]);
  const ids = asked(TRIP).map((url) => url.searchParams.get("tripId"));
  expect([searches(), [...new Set(ids)], asked(BOARD).length]).toEqual([0, [RB, ICE], 0]);
  // nor how long it takes by car: that would send where it starts (public/privacy.html)
  expect(asked("/api/route/route")).toEqual([]);

  // without a connection: what was known then, not the timetable as if all was well
  const later = await reopen("2026-11-20T17:50:00Z", service({}, { down: true }));
  await waitFor(() =>
    expect(later.status()).toContain("Couldn’t update the times. They are from 6:45 PM."),
  );
  expect(later.status()).toContain("at 7:07 PM instead of 6:58 PM");
  await click(button("Find other connections"));
  await waitFor(() => expect(later.searches()).toBe(1));
});

test("days before, offline: its day is there, and how old the times are", async () => {
  await save();
  // three days back on the same data: the clock of a phone may be anything
  const { status, $ } = await reopen("2026-11-17T08:00:00Z", service({}, { down: true }));
  await waitFor(() => expect(status()).toContain("They are from Fri, Nov 20, 6:40 PM."));
  expect($(".route-summary")?.textContent).toContain("Fri, Nov 20, 6:50 PM – 7:26 PM");
});

test("after an import the trains are found under their new ids, and kept", async () => {
  await save();
  const ids = { [RB]: { id: "rb-new" }, [ICE]: { id: "ice-new" } };
  const { status, asked } = await reopen("2026-11-20T17:45:00Z", service(ids, { imported: true }));
  await waitFor(() => expect(status()).toContain("Live times, as of 6:45"));
  expect(status()).not.toContain("timetable any more");
  expect(asked(BOARD)).not.toHaveLength(0);
  await waitFor(() => expect(JSON.stringify(stored()[0].now)).toContain("ice-new"));
  // the next time nothing has to be looked for
  const next = await reopen("2026-11-20T17:47:00Z", service(ids, { imported: true }));
  await waitFor(() => expect(next.status()).toContain("Live times, as of 6:47"));
  expect(next.asked(BOARD)).toHaveLength(0);
});

test("a train the timetable has no longer is said to be gone, and others can be looked for", async () => {
  await save();
  const ids = { [RB]: { id: "rb-new" } };
  const { status, $, searches } = await reopen(
    "2026-11-20T17:45:00Z",
    service(ids, { imported: true }),
  );
  const gone =
    "ICE 118 at 6:58 PM from Köln Messe/Deutz Bf can’t be found in the timetable any more.";
  await waitFor(() => expect(status()).toContain(gone));
  expect($(".itinerary-option")?.textContent).toContain(gone);
  await click(button("Back"));
  expect(button(ROW).textContent).toContain("not in the timetable any more");
  await click(button(ROW));
  await waitFor(() => expect(status()).toContain(gone));
  await click(button("Find other connections"));
  await waitFor(() => expect(searches()).toBe(1));
  await waitFor(() => expect($(".itinerary-option")?.textContent).not.toContain(gone));
});

test("a cancelled train is said when it is opened, and on the home screen after", async () => {
  await save();
  const { status } = await reopen("2026-11-20T17:45:00Z", service({ [RB]: { cancelled: true } }));
  await waitFor(() => expect(status()).toContain("RB 48 from Köln Hbf is cancelled."));
  await click(button("Back"));
  expect(button(ROW).textContent).toContain("cancelled");
});

test("a connection of yesterday is over: nothing is asked, and the search is for now", async () => {
  await save();
  const { status, asked, searches } = await reopen("2026-11-21T17:45:00Z");
  expect(status()).toContain("This connection is over.");
  expect(status()).not.toMatch(/as of|on time/);
  expect(asked(TRIP)).toHaveLength(0);
  await click(button("Find other connections"));
  await waitFor(() => expect(searches()).toBe(1));
  expect(asked(PLAN)[0]?.searchParams.get("time")).toBeNull();
  await click(button("Back"));
  expect(button(ROW).textContent).toContain("over");
});

test("the times are those of the stations, wherever the device is", async () => {
  await save();
  const app = await openApp("/", {
    ...berlin,
    now: "2026-11-20T17:45:00Z",
    timeZone: "America/New_York",
    routes: service(),
  });
  expect(button(ROW).textContent).toContain("Fri, Nov 20, 6:50 PM–7:26 PM local time");
  await click(button(ROW));
  await waitFor(() => expect(app.$(".route-summary")?.textContent).toContain("6:50 PM"));
});

test("saved in summer time for the first day of winter time: the station's clock of that day", async () => {
  await save();
  // the same trains at 8:52 UTC of Sunday, 25 October, saved the day before
  const by = Date.parse("2026-10-25T08:52:00Z") - Date.parse("2026-11-20T17:52:00Z");
  const iso = /"\d{4}-\d\d-\d\dT[^"]+Z"/g;
  const text = (localStorage.getItem("owm:saved-connections") ?? "").replace(
    iso,
    (time) => `"${new Date(Date.parse(time.slice(1, -1)) + by).toISOString()}"`,
  );
  const [one] = JSON.parse(text);
  const all = [{ ...one, foundAt: Date.parse("2026-10-24T10:00:00Z") }];
  localStorage.setItem("owm:saved-connections", JSON.stringify(all));
  await openApp("/", { ...berlin, now: "2026-10-24T12:00:00Z", routes: service() });
  // (in summer time it would be 10:50)
  expect(button(/^Düsseldorf Hbf Sun, Oct 25/).textContent).toContain("9:50 AM–10:26 AM");
});

test("coming back to it later searches: the page doesn't stay empty", async () => {
  await save();
  const { searches, $ } = await reopen("2026-11-20T17:45:00Z");
  await goBack();
  await goForward();
  await waitFor(() => expect(searches()).toBe(1));
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
});
