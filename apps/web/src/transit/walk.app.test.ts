// @vitest-environment page
import { expect, test } from "vitest";
import {
  button,
  click,
  goBack,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import type { MotisLeg, MotisPlanResponse } from "./motis.ts";

const PLAN = "/api/transit/v6/plan";
const TRACE = "/api/route/trace_route";
const DIR = "dir=6.9583,50.9430;6.7942,51.2199&names=Cathedral|Düsseldorf Hbf&mode=transit";

/** The router following a walk's line: two steps and the arrival. */
function traced({ legGeometry, distance = 0 }: MotisLeg) {
  const step = (type: number, instruction: string, begin: number, km: number) => ({
    ...{ type, instruction, begin_shape_index: begin, end_shape_index: begin + 1 },
    ...{ length: km, time: km * 833, cost: 0 },
  });
  const km = distance / 1000;
  const maneuvers = [
    step(1, "Walk east on Domplatte.", 0, km / 2),
    step(10, "Turn right.", 5, km / 2),
    step(4, "You have arrived.", 10, 0),
  ];
  const summary = { length: km, time: km * 833 };
  return { trip: { legs: [{ shape: legGeometry.points, summary, maneuvers }], summary } };
}

/** The recorded plan: 106 m to RB 48 (17:52), a change of platform, an ICE, 113 m to the end. */
async function openTrip({
  url = `/?simulate=1&${DIR}`,
  now = "17:47",
  routes = {} as Routes,
} = {}) {
  const plan = structuredClone(plans) as unknown as MotisPlanResponse;
  const legs = plan.itineraries[0]?.legs ?? [];
  const first = legs[0] as MotisLeg;
  if (legs[3]) legs[3].from.description = "Bahnsteig Gleis 12";
  const app = await openApp(url, {
    now: `2026-11-20T${now}:00Z`,
    timeZone: "Europe/Berlin",
    routes: { ...driveRoutes, [PLAN]: plan, [TRACE]: traced(first), ...routes },
  });
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  const walks = () => app.$$(".walk-leg");
  const steps = () => app.$$(".walk-steps .maneuvers li").map((el) => el.textContent);
  // (the DOM of the tests doesn't open one by itself)
  const open = async () => {
    const details = app.$<HTMLDetailsElement>(".walk-steps");
    if (!details) throw new Error("no steps to open");
    details.open = !details.open;
    details.dispatchEvent(new Event("toggle"));
    await tick(0);
  };
  return { ...app, legs, walks, steps, open };
}

test("a walk shows its steps when it is opened, asked for once", async () => {
  // biome-ignore lint/suspicious/noExplicitAny: the request, as the test reads it
  let body: any;
  const { walks, steps, open, asked, legs } = await openTrip({
    routes: {
      [TRACE]: async (request) => {
        body = await bodyOf(request);
        return traced(plans.itineraries[0]?.legs[0] as unknown as MotisLeg);
      },
    },
  });
  expect(asked(TRACE)).toHaveLength(0);
  // the change of platform: what is known of it, and nothing to open
  expect(walks()[1]?.textContent).toBe("Walk 2 minFrom Pl. 1 to Pl. 12");
  await open();
  await waitFor(() => expect(steps()).toHaveLength(3));
  expect(steps()[1]).toContain("Turn right.");
  // (React asks twice in development)
  const requests = asked(TRACE).length;
  expect(body).toMatchObject({ costing: "pedestrian", shape_match: "map_snap" });
  // along the walk's own line, from its start
  expect(body.shape[0].lat).toBeCloseTo(legs[0]?.from.lat ?? 0, 3);
  await open();
  await open();
  await waitFor(() => expect(steps()).toHaveLength(3));
  expect(asked(TRACE)).toHaveLength(requests);
});

test("no steps of another way, and another try after a failure", async () => {
  let answer: Response | object = new Response("", { status: 503 });
  const { $, open, steps, legs } = await openTrip({ routes: { [TRACE]: () => answer } });
  await open();
  await waitFor(() => expect($(".walk-steps")?.textContent).toContain("couldn’t be loaded"));
  // the walk at the other end of the trip
  answer = traced(legs[4] as MotisLeg);
  await click(button("Try again"));
  await waitFor(() => expect($(".walk-steps")?.textContent).toContain("no directions"));
  expect(steps()).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Start walking navigation" })).toBeNull();
});

test("walking to the train: whether one gets there in time, and back in the connection", async () => {
  const { $, open, asked } = await openTrip();
  const plans = asked(PLAN).length;
  await open();
  await click(await screen.findByRole("button", { name: "Start walking navigation" }));
  expect($(".navigation")).not.toBeNull();
  // the address stays the connection's
  expect(new URL(location.href).searchParams.get("mode")).toBe("transit");
  await tick(1_000);
  const ride = () => $(".next-ride")?.textContent ?? "";
  // 106 m from 6:47 on
  expect(ride()).toMatch(/^RB 48 · 6:52 PM3 min to spare/);
  const banner = () => $(".nav-banner")?.textContent ?? "";
  for (let i = 0; i < 100 && !banner().includes("Köln Hbf"); i++) await tick(1_000);
  expect(banner()).toContain("You have arrived");
  expect(ride()).toMatch(/in [34] min/);
  await click(button("Back to the connection"));
  expect($(".navigation")).toBeNull();
  expect($(".legs")).not.toBeNull();
  expect(document.activeElement).toBe($(".walk-steps summary"));
  expect(asked(PLAN)).toHaveLength(plans);
  // and it is a trip like any other again: gone to another mode, it is searched for anew
  await click($('[data-mode="bicycle"]'));
  await click($('[data-mode="transit"]'));
  await waitFor(() => expect(asked(PLAN).length).toBeGreaterThan(plans));
});

test("too late for the train says so, and the browser's Back ends the walk too", async () => {
  const { $, open, asked } = await openTrip({ now: "17:53" });
  const plans = asked(PLAN).length;
  await open();
  await click(await screen.findByRole("button", { name: "Start walking navigation" }));
  await tick(1_000);
  expect($(".next-ride.nav-traffic")?.textContent).toContain("You get there 3 min too late");
  await goBack();
  expect($(".navigation")).toBeNull();
  expect($(".legs")).not.toBeNull();
  expect(asked(PLAN)).toHaveLength(plans);
});

test("off the planned way the router finds a new one, on foot, to the same stop", async () => {
  const asked: Array<{ costing: string; locations: Array<{ lon: number; lat: number }> }> = [];
  const { $, open, legs, device } = await openTrip({
    url: `/?${DIR}`,
    routes: {
      "/api/route/route": async (request) => {
        asked.push(await bodyOf(request));
        return traced(legs[0] as MotisLeg);
      },
    },
  });
  await open();
  await click(await screen.findByRole("button", { name: "Start walking navigation" }));
  asked.length = 0;
  for (let i = 0; i < 5; i++) await device.move([6.95 + i / 1e5, 50.947]);
  await waitFor(() => expect(asked.length).toBeGreaterThan(0));
  expect(asked[0]?.costing).toBe("pedestrian");
  expect(asked[0]?.locations.at(-1)?.lon).toBeCloseTo(legs[0]?.to.lon ?? 0, 4);
  expect($(".next-ride")?.textContent).toContain("RB 48");
});

test("an on-call bus says that it has to be booked", async () => {
  const plan = structuredClone(plans) as unknown as MotisPlanResponse;
  const ride = plan.itineraries[0]?.legs[1];
  if (ride) ride.mode = "ODM";
  const { $$ } = await openTrip({ routes: { [PLAN]: plan } });
  expect($$(".transit-leg .leg-alert").map((el) => el.textContent)).toEqual([
    "On-call service: it usually has to be booked beforehand. Ask the operator.",
  ]);
});
