// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, click, openApp, screen, waitFor, within } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const TRIP =
  "/?dir=6.9583,50.9430;6.9751,50.9408;6.7942,51.2199&names=Home|Doctor|Friends&mode=transit" +
  "&at=2026-11-20T17:45:00Z";
const NOW = { now: "2026-11-20T12:00:00Z", timeZone: "Europe/Berlin" };

const [recorded, wayOn] = plans.itineraries;
const [RB, ICE] = [recorded?.legs[1], recorded?.legs[3]];
if (!recorded || !wayOn || !RB || !ICE) throw new Error("not the Köln fixture");

/** RB 48 to the doctor's in Deutz, there from 18:56 to 18:58, then the ICE to Düsseldorf. */
const withStop = (ifMissed: object = {}, missing = false) => {
  const later = missing ? [] : [{ ...ICE, ...ifMissed }, recorded.legs[4]];
  return {
    ...recorded,
    legs: [...recorded.legs.slice(0, 3), ...later],
    sections: [
      { legs: 3, startTime: recorded.startTime, endTime: "2026-11-20T17:56:00Z", stayMin: 2 },
      {
        ...{ legs: later.length, startTime: "2026-11-20T17:58:00Z" },
        endTime: missing ? "2026-11-20T18:38:00Z" : recorded.endTime,
        ...(missing && { missing }),
      },
    ],
  };
};
const planned = (...itineraries: object[]) => ({ stops: 1, direct: [], itineraries });

const open = (plan: object | ((request: Request, url: URL) => object), url = TRIP) =>
  openApp(url, { ...NOW, routes: { ...driveRoutes, [PLAN]: plan } });
const row = () => document.querySelector(".stop-times li")?.textContent;
const option = () => document.querySelector(".itinerary-option")?.textContent;
const timeline = () =>
  [...document.querySelectorAll(".legs > li")].map((li) => li.textContent).join(" | ");

test("a stay is entered at the stop, asked for, and shown in the whole trip", async () => {
  const app = await open(planned(withStop()));
  await waitFor(() => expect(row()).toMatch(/1\. Doctor.*6:56 PM – 6:58 PM/));
  const asked = () => app.asked(PLAN).at(-1)?.searchParams;
  expect(asked()?.get("stops")).toBe("50.940800,6.975100");
  expect(asked()?.get("stay")).toBeNull();

  await click(button("Times at Doctor: Add a stay"));
  const dialog = within(screen.getByRole("dialog"));
  const stay = dialog.getByLabelText<HTMLSelectElement>("Stay");
  await act(async () => {
    stay.value = "60";
    stay.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(dialog.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(asked()?.get("stay")).toBe("1-60"));
  await waitFor(() => expect(row()).toContain("1 h stay"));
  // one trip, from home to the friends', with the stop between its rides
  await waitFor(() => expect(option()).toMatch(/6:50 PM – 7:26 PM.*line RB 48.*Stop 1: 2 min/));
  expect(timeline()).toMatch(/RB 48.*1Doctor6:56 PM – 6:58 PM · 2 min.*ICE/);
  // the tab compares ways: without the time at the stop
  expect(app.$('[data-mode="transit"] .mode-time')?.textContent).toBe("34 min");
  expect(new URL(location.href).searchParams.get("stay")).toBe("1-60");
});

test("other modes' trips don't ask for the trains between all their stops", async () => {
  const app = await open(planned(withStop()), TRIP.replace("mode=transit", "mode=auto"));
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  expect(app.asked(PLAN)).toHaveLength(0);
});

test("later connections are asked for with the stops and the stay too", async () => {
  const more = { ...withStop(), startTime: "2026-11-20T18:50:00Z" };
  const app = await open(
    (_, { searchParams }) =>
      searchParams.has("pageCursor")
        ? planned(more)
        : { ...planned(withStop()), nextPageCursor: "0~LATER|1" },
    `${TRIP}&stay=1-2`,
  );
  await click(await screen.findByRole("button", { name: "Later connections" }));
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(2));
  const page = app.asked(PLAN).at(-1)?.searchParams;
  expect([page?.get("pageCursor"), page?.get("stay")]).toEqual(["0~LATER|1", "1-2"]);
  expect(page?.get("stops")).toBe("50.940800,6.975100");
});

test("the risk is the whole trip's: how late one is at the destination, not at the next stop", async () => {
  const ifMissed = { risky: true, itinerary: wayOn, endTime: "2026-11-20T19:26:00Z" };
  await open(planned(withStop({ ifMissed })));
  await waitFor(() =>
    expect(option()).toContain("Little time after Doctor: miss ICE 118 and you arrive 1 h later."),
  );
  expect(timeline()).toContain("If you miss ICE 118: arrive 8:26 PM, 1 h later");
});

test("where the arrival of the whole trip isn't known, only the next stop's is said", async () => {
  await open(planned(withStop({ ifMissed: { itinerary: wayOn } })));
  await waitFor(() =>
    expect(timeline()).toContain("If you miss ICE 118: you reach the next stop at 7:34 PM"),
  );
});

test("a ride that can't be reached after the stay: the way on is said, and where it leads", async () => {
  const late = withStop({ ifMissed: { itinerary: wayOn } });
  if (late.sections[0]) late.sections[0].stayMin = 5;
  await open(planned(late));
  // the last way: to the destination, not to a next stop
  await waitFor(() =>
    expect(document.querySelector(".trip-fails")?.textContent).toMatch(
      /ICE 118 leaves at 6:58 PM.*instead: you arrive at 7:34 PM\.$/,
    ),
  );
});

test("it says which way has no connection, and shows the others", async () => {
  await open(planned(withStop({}, true)));
  await waitFor(() => expect(option()).toContain("line RB 48"));
  // once above the connections, once at its place in the trip
  expect(screen.getAllByText(/No connection from Doctor to Friends\./)).toHaveLength(2);
  expect(timeline()).toMatch(/Doctor.*No connection from Doctor to Friends\. Car: 40 min$/);
});

test("an older server leaves the stops out: the app says so", async () => {
  const app = await open({ direct: [], itineraries: [recorded] });
  expect(await screen.findByText(/go from start to destination without your stops/)).toBeTruthy();
  expect(app.$$(".waypoint.skipped")).toHaveLength(1);
  expect(row()).toBeUndefined();
});

test("with more stops than the server takes nothing is asked, and the app says why", async () => {
  const stops = [1, 2, 3, 4, 5].map((n) => `6.9${n},51`).join(";");
  const app = await open(
    planned(withStop()),
    `/?dir=6.9583,50.9430;${stops};6.7942,51.2199&names=A|1|2|3|4|5|B&mode=transit`,
  );
  expect(await screen.findByText("Public transport: at most 4 stops on the way.")).toBeTruthy();
  expect(app.asked(PLAN)).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Add stop" })).toBeNull();
  await click(screen.getAllByRole("button", { name: "Remove stop" })[1] as HTMLElement);
  await waitFor(() => expect(app.asked(PLAN).length).toBeGreaterThan(0));
});

test("shared vehicles aren't used with stops on the way: the app says so", async () => {
  await open(planned(withStop()), `${TRIP}&rent=1`);
  expect(await screen.findByText(/shared vehicles and P\+R aren't used/)).toBeTruthy();
});
