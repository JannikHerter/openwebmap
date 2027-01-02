// @vitest-environment page
import { expect, test } from "vitest";
import { act, click, later, openApp, screen, waitFor } from "../test/app.tsx";
import { DRIVE, recorded } from "../test/drive.ts";
import { askedRouter, noPath, straightRoutes } from "../test/router.ts";

test("later departures are asked for once, on opening, and a missing time stays missing", async () => {
  // A truck: its other searches also try roads nearby, which would answer another question.
  // Arrive 10:30 in Berlin. The recorded drive takes 50 min 25 s, so depart at 09:39:35.
  const app = await openApp(
    "/?dir=9.402225,48.234986;9.3,48.4;9.211414,48.491951&mode=auto&veh=truck&th=4&tw=18&avoid=tolls&at=2030-07-12T08:30:00Z&arrive=1",
    {
      routes: straightRoutes((body) =>
        body.date_time?.value === "2030-07-12T10:39" ? noPath() : { trip: recorded.trip },
      ),
    },
  );
  // the full plan and the other modes' times are asked for anyway
  const later = async () =>
    (await askedRouter(app)).filter((b) => b.costing === "truck" && b.directions_type === "none");
  const compare = await screen.findByText("Compare departure times");
  expect(await later()).toEqual([]);
  await click(compare);
  const times = () => app.$$(".departure-comparison dd").map((el) => el.textContent);
  await waitFor(() => expect(times()).toEqual(["50 min", "50 min", "No estimate", "50 min"]));
  // fold it away and open it again
  await click(compare);
  await click(compare);
  await act(async () => {});
  expect(app.$<HTMLDetailsElement>(".departure-comparison")?.open).toBe(true);
  const asked = await later();
  expect(asked.map((body) => body.date_time)).toEqual([
    { type: 1, value: "2030-07-12T10:09" },
    { type: 1, value: "2030-07-12T10:39" },
    { type: 1, value: "2030-07-12T11:39" },
  ]);
  for (const body of asked) {
    expect(body.locations).toHaveLength(3);
    expect(body.costing_options.truck.use_tolls).toBe(0);
    expect(body.costing_options.truck.speed_types).not.toContain("current");
  }
});

test("reopening or trying again asks only for interrupted departure estimates", async () => {
  const asked: string[] = [];
  const pending = later();
  const app = await openApp(DRIVE, {
    routes: straightRoutes((body) => {
      // Only the later drives have a scheduled departure on a "Leave now" trip.
      if (body.date_time?.type === 1) {
        asked.push(body.date_time.value);
        // +30 min works. +60 min's retry finds no path. +120 min needs a second retry.
        if (asked.length === 2 || asked.length === 5) return new Response("", { status: 502 });
        if (asked.length === 3) throw new TypeError("Failed to fetch");
        if (asked.length === 4) return pending.promise;
      }
      return { trip: recorded.trip };
    }),
  });
  const compare = await screen.findByText("Compare departure times");
  const times = () => app.$$(".departure-comparison dd").map((el) => el.textContent);
  const failed = "Can't be loaded right now.";
  await click(compare);
  await waitFor(() => expect(times()).toEqual(["50 min", "50 min", failed, failed]));
  await click(compare);
  await click(compare);
  await waitFor(() => expect(times()).toEqual(["50 min", "50 min", "Loading…", "Loading…"]));
  // Reopening while the retry is in progress must not start another one.
  await click(compare);
  await click(compare);
  await pending.resolve(noPath());
  await waitFor(() => expect(times()).toEqual(["50 min", "50 min", "No estimate", failed]));
  await click(app.$(".departure-comparison button"));
  await waitFor(() => expect(times()).toEqual(["50 min", "50 min", "No estimate", "50 min"]));
  expect(app.$(".departure-comparison button")).toBeNull();
  expect(asked.slice(3)).toEqual([asked[1], asked[2], asked[2]]);
});
