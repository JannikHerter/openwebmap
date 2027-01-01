// @vitest-environment page

import { expect, test, vi } from "vitest";
import replay from "../../../android/app/src/test/resources/fixtures/transit/updates.json" with {
  type: "json",
};
import { act, button, click, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import type { MotisPlanResponse } from "./motis.ts";

const PLAN = "/api/transit/v6/plan";
const TRIP = "/api/transit/v6/trip";
const URL_ = "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";

type Delay = { late?: number; track?: string; cancelled?: boolean };

/** The recorded plan: RB 48 and an ICE, then two direct trains, the first of them the way on. */
async function openLive() {
  const plan = structuredClone(plans) as unknown as MotisPlanResponse;
  const [first, second] = plan.itineraries;
  const ice = first?.legs[3];
  if (!ice || !second) throw new Error("not in the Köln fixture");
  first.recommended = true;
  const way = { ...second, startTime: "2026-11-20T18:11:00Z", legs: second.legs.slice(1) };
  ice.ifMissed = { risky: false, itinerary: way };
  /** What the feeds say, by trip id. */
  const now: Record<string, Delay> = {};
  let down = false;
  const shifted = (iso: string, min = 0) => new Date(Date.parse(iso) + min * 60_000).toISOString();
  const answer = (_: Request, url: URL) => {
    const id = url.searchParams.get("tripId");
    const leg = plan.itineraries.flatMap((i) => i.legs).find((l) => l.tripId === id);
    if (down || !leg) return new Response("", { status: 503 });
    const { late, track, cancelled } = now[id ?? ""] ?? {};
    const from = {
      ...leg.from,
      scheduledDeparture: leg.scheduledStartTime,
      departure: shifted(leg.startTime, late),
      ...(track ? { track } : {}),
    };
    const to = {
      ...leg.to,
      scheduledArrival: leg.scheduledEndTime,
      arrival: shifted(leg.endTime, late),
    };
    return { legs: [{ ...leg, from, to, realTime: true, cancelled: cancelled === true }] };
  };
  const app = await openApp(URL_, {
    now: replay.from,
    timeZone: "Europe/Berlin",
    routes: { ...driveRoutes, [PLAN]: plan, [TRIP]: answer },
  });
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  const status = () => app.$(".live-trip")?.textContent ?? "";
  const minute = () => tick(60_000);
  const id = (trip: number, leg: number) => plan.itineraries[trip]?.legs[leg]?.tripId ?? "";
  const setDown = (is: boolean) => {
    down = is;
  };
  return { ...app, plan, now, status, minute, id, setDown, rides: () => app.asked(TRIP).length };
}

test("returning to Leave now keeps the open train but retires the old recommendation", async () => {
  const { $, plan, status, asked } = await openLive();
  const badge = () => $(".recommended")?.closest("button")?.textContent;
  expect(badge()).toContain("RB 48");
  const searches = asked(PLAN).length;
  // The walk starts at 17:50 UTC, the train at 17:52. The passenger might be on it.
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (visible: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!visible);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await show(false);
  vi.setSystemTime(new Date("2026-11-20T17:55:10Z"));
  await show(true);
  await waitFor(() => expect(status()).toContain("Live times, as of 6:55"));
  expect($(".legs")?.textContent).toContain("RB 48");
  expect(badge()).toBeUndefined();
  expect(screen.getByText("The suggested start time has passed.")).toBeTruthy();
  expect(asked(PLAN)).toHaveLength(searches);

  plan.itineraries.shift();
  Object.assign(plan.itineraries[0] ?? {}, { recommended: true });
  await click(button("Find other connections"));
  await waitFor(() => expect(badge()).toContain("ICE 104"));
  expect(asked(PLAN).at(-1)?.searchParams.has("time")).toBe(false);
});

test("the suggested start includes the walk and follows a delay through the displayed minute", async () => {
  const { $, now, id, status, minute, setDown } = await openLive();
  // RB 48 and its connecting ICE run six minutes late. Start walking at 17:56, board at 17:58.
  now[id(0, 1)] = { late: 6 };
  now[id(0, 3)] = { late: 6 };
  vi.setSystemTime(new Date("2026-11-20T17:55:10Z"));
  await minute();
  await waitFor(() => expect(status()).toContain("Live times, as of 6:56"));
  expect($(".recommended")?.closest("button")?.textContent).toContain("RB 48");
  setDown(true);
  await minute();
  expect($(".recommended")).toBeNull();
  expect($(".legs")?.textContent).toContain("RB 48");
});

test("an open connection follows its trains, says what changed and how old that is", async () => {
  const { $, $$, now, status, minute, id, rides } = await openLive();
  expect(status()).toContain("No live times, only the timetable (as of 6:40");
  expect(rides()).toBe(0);
  now[id(0, 1)] = { late: 2 };
  now[id(0, 3)] = { late: 5, track: "12" };
  await minute();
  // one request for each ride, none for the other connections
  await waitFor(() => expect(status()).toContain("Live times, as of 6:41"));
  expect(rides()).toBe(2);
  expect($$(".live-trip li").map((el) => el.textContent)).toEqual([
    "RB 48 now leaves Köln Hbf at 6:54 PM instead of 6:52 PM.",
    "ICE 118 now leaves Köln Messe/Deutz Bf at 7:03 PM instead of 6:58 PM.",
    "ICE 118 now leaves from Pl. 12 instead of Pl. 1.",
    "You now arrive at 7:31 PM instead of 7:26 PM.",
  ]);
  expect($$(".legs mark").map((el) => el.textContent)).toEqual([
    ...["6:54 PM", "6:56 PM", "7:03 PM", "Pl. 12", "7:29 PM"],
  ]);
  // the list has the same times
  expect($(".itinerary-option")?.textContent).toMatch(/6:52.*7:31/);
});

test("a change that no longer works says so, with the way on", async () => {
  const { $, now, status, minute, id, asked, rides } = await openLive();
  now[id(0, 1)] = { late: 6 };
  await minute();
  const fails =
    "The change in Köln Messe/Deutz Bf no longer works: ICE 118 leaves at 6:58 PM, but you can only be there at 7:02 PM.";
  await waitFor(() => expect(status()).toContain(fails));
  expect(status()).toMatch(/Take ICE \d+ at 7:11 PM instead: you arrive at 7:34 PM\./);
  expect($(".itinerary-option")?.textContent).toContain(fails);
  // the trains of the way on are asked for too, and shown
  expect(rides()).toBe(3);
  expect($(".if-missed details")?.hasAttribute("open")).toBe(true);
  expect($(".legs")?.textContent).toContain("Not enough time to change");

  // and it can be cancelled as well
  now[id(1, 1)] = { cancelled: true };
  await minute();
  await waitFor(() => expect(status()).not.toContain("instead: you arrive"));
  expect(status()).toContain(fails);
  expect($(".if-missed")).toBeNull();
  const searches = asked(PLAN).length;
  await click(button("Find other connections"));
  await waitFor(() => expect(asked(PLAN).length).toBeGreaterThan(searches));
});

test("when an update fails the last times stay, with their age and another try", async () => {
  const { now, status, minute, id, setDown } = await openLive();
  setDown(true);
  await minute();
  await waitFor(() =>
    expect(status()).toContain("Couldn’t update the times. They are from 6:40 PM."),
  );
  setDown(false);
  now[id(0, 1)] = { cancelled: true };
  await click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(status()).toContain("RB 48 from Köln Hbf is cancelled."));
});

test("nothing is asked while the page is hidden, and at once when it is back", async () => {
  const { minute, rides } = await openLive();
  let hidden = true;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  try {
    await minute();
    await minute();
    expect(rides()).toBe(0);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(rides()).toBe(2));
  } finally {
    Reflect.deleteProperty(document, "hidden");
  }
});

test("the open trip recovers after a missed change and a cancellation", async () => {
  const { $, now, status, id, asked } = await openLive();
  expect([id(0, 1), id(0, 3), id(1, 1)]).toEqual([
    replay.feeder,
    replay.connection,
    replay.fallback,
  ]);
  expect(status()).toContain("only the timetable");
  const searches = asked(PLAN).length;
  let previous = Date.parse(replay.from);
  for (const [i, update] of replay.updates.entries()) {
    now[replay.feeder] = update;
    await tick(Date.parse(update.at) - previous);
    previous = Date.parse(update.at);
    await waitFor(() => expect(status()).toContain(`Live times, as of 6:4${i + 1}`));
    if (i === 0) {
      expect(status()).toContain("no longer works");
      expect(status()).toContain("7:11 PM instead");
      expect(
        asked(TRIP)
          .map((u) => u.searchParams.get("tripId"))
          .sort(),
      ).toEqual([replay.feeder, replay.connection, replay.fallback].sort());
    } else if (i === 1) {
      expect(status()).toContain("RB 48 from Köln Hbf is cancelled.");
      expect(status()).not.toContain("no longer works");
    }
  }
  expect(status()).not.toMatch(/cancelled|no longer works|instead/);
  expect($(".legs")?.textContent).toContain("6:54 PM");
  expect($(".legs")?.textContent).not.toContain("Not enough time to change");
  expect($(".itinerary-option")?.textContent).not.toMatch(/cancelled|no longer works/);
  expect(asked(PLAN)).toHaveLength(searches);
});
