// @vitest-environment page
import { expect, test } from "vitest";
import {
  act,
  button,
  click,
  later,
  openApp,
  press,
  type Routes,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes, named, recorded } from "../test/drive.ts";

// with heights, a route is complete: nothing more to ask for before it can be kept
const [trip, alternative] = [recorded.trip, recorded.trochtelfingen.trip].map((t) => ({
  ...t,
  legs: t.legs.map((leg) => ({ ...leg, elevation: [42, 48, 45] })),
}));

/** A trip with the car route open. Counts what the Bike tab asks the router. */
async function openBikeTrip(wait?: Promise<void>) {
  const asked = { rides: [] as unknown[], drives: 0, reports: 0 };
  const routes: Routes = {
    ...driveRoutes,
    "/api/traffic/v1/events/along": () => {
      asked.reports++;
      return { type: "FeatureCollection", features: [] };
    },
    "/api/route/route": async (request) => {
      const body = await bodyOf(request);
      if (body.costing === "bicycle") {
        asked.rides.push(body);
        await wait;
      } else if (body.alternates && !body.costing_options.auto?.ignore_closures) asked.drives++;
      return { trip, alternates: [{ trip }] };
    },
  };
  const app = await openApp(DRIVE.replace("&mode=auto", ""), { routes });
  const { $ } = app;
  const tab = (mode: string) => $(`[data-mode=${mode}]`);
  const opened = (mode: string) =>
    waitFor(() => {
      expect(tab(mode)?.getAttribute("aria-selected")).toBe("true");
      expect($(".maneuvers")).not.toBeNull();
      expect($<HTMLButtonElement>(".start-button")?.disabled).toBe(false);
    });
  /** The car route is open, and the Bike tab has asked for its ride (the nth). */
  const compared = async (nth: number, label = /\d/) => {
    await opened("auto");
    await waitFor(() => expect(asked.rides).toHaveLength(nth));
    if (!wait)
      await waitFor(() =>
        expect(tab("bicycle")?.querySelector(".mode-time")?.textContent).toMatch(label),
      );
  };
  await compared(1);
  return { ...app, asked, tab, opened, compared };
}

test("opening Bike joins the search for its time, also after a look at Walk", async () => {
  const ride = later<void>();
  const { asked, tab, opened, $ } = await openBikeTrip(ride.promise);
  await click(tab("pedestrian"));
  await opened("pedestrian");
  await click(tab("bicycle"));
  expect($(".maneuvers")).toBeNull();
  await ride.resolve();
  await opened("bicycle");
  expect(asked.rides).toHaveLength(1);
});

test("opening Bike shows the ride its time came from, also after a change for the car", async () => {
  const { asked, tab, opened, compared, $ } = await openBikeTrip();
  // a changed trip asks for its own ride
  await click(button("Swap start and destination"));
  // The recorded ride still runs in the original direction, missing both swapped stops.
  await compared(2, /^Part way$/);
  const { drives, reports } = asked;
  await click($(".options-toggle"));
  await click(screen.getByLabelText("Avoid tolls"));
  await waitFor(() => expect(asked.drives).toBe(drives + 1));
  await opened("auto");
  // the new drive's own look-up first, so the one below is the ride's
  await waitFor(() => expect(asked.reports).toBeGreaterThan(reports));
  const before = asked.reports;
  await click(tab("bicycle"));
  await opened("bicycle");
  expect(tab("bicycle")?.querySelector(".mode-time")?.textContent).toBe("Part way");
  // what is live is looked up as for any route that opens
  await waitFor(() => expect(asked.reports).toBeGreaterThan(before));
  expect(asked.rides).toHaveLength(2);
  expect(asked.rides[1]).not.toEqual(asked.rides[0]);
});

test("opening Bike asks for a new ride after a refresh", async () => {
  const { asked, tab, opened, $ } = await openBikeTrip();
  // the tab still has its time, but its ride is asked for again
  const { drives } = asked;
  await click($(".refresh-route"));
  await waitFor(() => expect(asked.drives).toBe(drives + 1));
  await opened("auto");
  expect(asked.rides).toHaveLength(1);
  await click(tab("bicycle"));
  await opened("bicycle");
  expect(asked.rides).toHaveLength(2);
  // the tab's question was the same as the opened route's
  expect(asked.rides[1]).toEqual(asked.rides[0]);
});

test("opening Bike for an Outing started on foot asks for a ride of its own", async () => {
  const { asked, tab, opened, $ } = await openBikeTrip();
  await click(tab("pedestrian"));
  await opened("pedestrian");
  await click($(".tools-toggle"));
  await click(button("By public transport"));
  await click(tab("bicycle"));
  await waitFor(() => expect(asked.rides).toHaveLength(2));
});

test("returning to Bike or Walk keeps complete directions but checks live reports again", async () => {
  const full: string[] = [];
  let traces = 0;
  let reports = 0;
  let offline = false;
  const address = later<void>();
  const { $, $$, map } = await openApp("/?dir=9.402225,48.234986;&names=Geisingen|&mode=bicycle", {
    now: "2026-06-01T10:00:00Z",
    routes: {
      ...driveRoutes,
      "/api/search/reverse": async (_, at) => {
        await address.promise;
        return named("Named stop", at);
      },
      "/api/traffic/v1/events/along": () => {
        reports++;
        return { type: "FeatureCollection", features: [] };
      },
      "/api/route/route": async (request) => {
        const { alternates, costing } = await bodyOf(request);
        if (alternates) {
          full.push(costing);
          if (offline) return new Response("", { status: 503 });
        }
        return { trip, alternates: [{ trip: alternative }] };
      },
      "/api/route/trace_attributes": async (request) => {
        const { costing, encoded_polyline } = await bodyOf(request);
        traces++;
        const first = encoded_polyline === trip?.legs[0]?.shape;
        const length = (first ? trip : alternative)?.summary.length;
        return { edges: [{ names: [first ? costing : "Park"], surface: "paved", length }] };
      },
    },
  });
  const ready = (mode: string) =>
    waitFor(() => {
      const via = $$(".route-via").map((el) => el.textContent);
      expect(via).toEqual([expect.stringContaining(mode), expect.stringContaining("Park")]);
      expect($(".breakdowns")?.textContent).toContain("Paved");
      expect($<HTMLButtonElement>(".start-button")?.disabled).toBe(false);
    });
  const tab = (mode: string) => $(`[data-mode=${mode}]`) as HTMLElement;
  await click(screen.getAllByRole("button", { name: "Click on the map to choose" }).at(-1));
  await act(async () => map.pointer("click", [9.21, 48.49]));
  await ready("bicycle");
  // The geocoder's answer changes the name, never the trip.
  await address.resolve();
  await waitFor(() => expect(location.search).toMatch(/Named(?:\+|%20)stop/));
  const steps = $(".maneuvers")?.textContent;
  await click($$(".route-option").at(-1));
  expect($(".route-option.selected")?.textContent).toContain("Park");
  await click(tab("pedestrian"));
  await ready("pedestrian");
  const before = { full: full.length, traces, reports };

  await tick(40_000);
  await press("ArrowLeft", tab("pedestrian"));
  expect(document.activeElement).toBe(tab("bicycle"));
  await ready("bicycle");
  expect($(".route-option.selected")?.textContent).toContain("bicycle");
  expect($(".maneuvers")?.textContent).toBe(steps);
  await click(tab("pedestrian"));
  await ready("pedestrian");
  await waitFor(() => expect(reports).toBe(before.reports + 2));
  expect(full).toHaveLength(before.full);
  expect(traces).toBe(before.traces);

  // Hits don't extend the lifetime and a failed refresh can't fall back to the old route.
  await tick(21_000);
  await click(tab("bicycle"));
  await ready("bicycle");
  expect(full.slice(before.full)).toEqual(["bicycle"]);
  offline = true;
  await click($(".refresh-route"));
  await waitFor(() => expect(button("Try again")).toBeTruthy());
  expect($(".maneuvers")).toBeNull();
  offline = false;
  await click(button("Try again"));
  await ready("bicycle");
  expect(full.slice(before.full)).toEqual(["bicycle", "bicycle", "bicycle"]);
});
