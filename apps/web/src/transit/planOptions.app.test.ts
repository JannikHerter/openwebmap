// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { type AppOptions, change, click, openApp, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const KOELN_DUESSELDORF =
  "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";

async function openPlan(url = KOELN_DUESSELDORF, options: AppOptions = {}) {
  const app = await openApp(url, { ...options, routes: { ...driveRoutes, [PLAN]: connections } });
  /** What the plans ask for, from the nth on. */
  const plans = (from = 0) =>
    app
      .asked(PLAN)
      .slice(from)
      .map((at) => at.searchParams);
  const listed = () => waitFor(() => expect(app.$(".itinerary-option")).not.toBeNull());
  /** Ticks an option: the plans asked for with it. */
  const tickOption = async (label: string) => {
    const before = plans().length;
    await click(screen.getByLabelText(label));
    await waitFor(() => expect(plans().length).toBeGreaterThan(before));
    await listed();
    return plans(before);
  };
  return { ...app, plans, listed, tickOption };
}

const query = () => new URLSearchParams(location.search);

test("a bike along asks only for trips that carry bikes and says how that is known", async () => {
  const { $, listed, tickOption } = await openPlan();
  await listed();
  await click($(".options-toggle"));
  const plans = await tickOption("Take my bike along");
  expect(screen.queryByText(/Where the operator says nothing/)).not.toBeNull();
  await waitFor(() => expect(query().get("bikes")).toBe("1"));
  for (const plan of plans) expect(plan.get("requireBikeTransport")).toBe("true");
});

test("park and ride asks for a drive at the start only, not in a wheelchair", async () => {
  const { $, listed, tickOption } = await openPlan();
  await listed();
  await click($(".options-toggle"));
  const drives = (plan: URLSearchParams) => plan.get("preTransitModes")?.split(",").includes("CAR");
  const plans = await tickOption("Drive to a P+R car park");
  expect(screen.queryByText(/The car stays there/)).not.toBeNull();
  await waitFor(() => expect(query().get("pr")).toBe("1"));
  expect(plans.some(drives)).toBe(true);
  for (const plan of plans) expect(plan.get("postTransitModes") ?? "").not.toContain("CAR");
  // in a wheelchair the option goes away and the plans don't drive
  const wheelchair = await tickOption("Wheelchair – prefer step-free walks");
  expect(screen.queryByLabelText("Drive to a P+R car park")).toBeNull();
  expect(wheelchair.filter(drives)).toEqual([]);
});

test("local and regional transport only holds for every plan, a reload and a shared link", async () => {
  const LABEL = "Local and regional transport only";
  const first = await openPlan();
  await first.listed();
  const regional = (plan: URLSearchParams) => {
    const modes = plan.get("transitModes")?.split(",") ?? [];
    return modes.includes("REGIONAL_RAIL") && !modes.includes("HIGHSPEED_RAIL");
  };
  expect(first.plans().some(regional)).toBe(false);
  await click(first.$(".options-toggle"));
  const plans = await first.tickOption(LABEL);
  expect(screen.queryByText(/e\.g\. for the Deutschlandticket/)).not.toBeNull();
  await waitFor(() => expect(query().get("reg")).toBe("1"));
  expect(plans.every(regional)).toBe(true);
  const shared = location.search;

  // reopened on the Car tab, the Transit tab's duration (a quick plan) is asked for with it
  await click(first.$('[data-mode="auto"]'));
  await waitFor(() => expect(query().get("mode")).toBe("auto"));
  const again = await openPlan(location.search, { keepStorage: true });
  const quick = () => again.plans().filter((plan) => plan.get("numItineraries") === "1");
  await waitFor(() => expect(quick()).not.toEqual([]));
  expect(quick().every(regional)).toBe(true);

  // a shared link turns it on for someone else: no saved settings
  const other = await openPlan(`/${shared}`);
  await other.listed();
  await click(other.$(".options-toggle"));
  expect((screen.getByLabelText(LABEL) as HTMLInputElement).checked).toBe(true);
  expect(other.plans().every(regional)).toBe(true);
});

test("a shared transit link restores mode and 'arrive by' time", async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  onTestFinished(() => void vi.unstubAllEnvs());
  // next Monday 08:30 in Düsseldorf
  const at = new Date();
  at.setDate(at.getDate() + ((8 - at.getDay()) % 7 || 7));
  at.setHours(8, 30, 0, 0);
  const time = at.toISOString();
  const { plans, listed } = await openPlan(
    `${KOELN_DUESSELDORF}&at=${encodeURIComponent(time)}&arrive=1`,
  );
  const when = screen.getByLabelText("When") as HTMLSelectElement;
  expect(when.value).toBe("arrive");
  expect((screen.getByLabelText("Date and time") as HTMLInputElement).value).toMatch(/T08:30$/);
  await listed();
  const [plan] = plans();
  expect(plan?.get("arriveBy")).toBe("true");
  expect(plan?.get("time")).toBe(time);

  // switching to "leave now" drops the time from the URL and asks for a plan from now
  const before = plans().length;
  await change(when, "Leave now");
  await waitFor(() => expect(query().get("at")).toBeNull());
  await waitFor(() => expect(plans().length).toBeGreaterThan(before));
  expect(plans(before)[0]?.get("arriveBy")).not.toBe("true");
  await listed();
});

test("time to change and exclusions survive a reload, and a missing connection offers to lift just one", async () => {
  const routes = {
    ...driveRoutes,
    [PLAN]: (_: Request, url: URL) => {
      const modes = url.searchParams.get("transitModes")?.split(",");
      return modes && !modes.includes("REGIONAL_RAIL")
        ? { direct: [], itineraries: [] }
        : connections;
    },
  };
  const app = await openApp(KOELN_DUESSELDORF, { routes });
  await waitFor(() => expect(app.$(".itinerary-option")).not.toBeNull());
  await click(app.$(".options-toggle"));
  await change(screen.getByLabelText(/Extra time per transfer/), "5 min");
  await waitFor(() =>
    expect(app.asked(PLAN).at(-1)?.searchParams.get("additionalTransferTime")).toBe("5"),
  );
  await click(app.$(".modes-toggle"));
  await click(screen.getByRole("button", { name: "Bus" }));
  await click(screen.getByRole("button", { name: "Exclude Bus" }));
  expect(screen.getByRole("button", { name: "Bus" }).getAttribute("aria-pressed")).toBe("false");
  await click(screen.getByRole("button", { name: "Exclude Train" }));
  await waitFor(() => expect(screen.queryByText("Allow Train")).not.toBeNull());
  const again = await openApp(KOELN_DUESSELDORF, { routes, keepStorage: true });
  await waitFor(() => expect(screen.queryByText("Allow Train")).not.toBeNull());
  for (const url of again.asked(PLAN)) {
    expect(url.searchParams.get("additionalTransferTime")).toBe("5");
    expect(url.searchParams.get("transitModes")).not.toMatch(/BUS|RAIL/);
  }
  await click(screen.getByText("Allow Train"));
  await waitFor(() => expect(again.$(".itinerary-option")).not.toBeNull());
  expect(again.$(".legs")?.textContent).toContain("Change: 2 min");
  const modes = again.asked(PLAN).at(-1)?.searchParams.get("transitModes");
  expect(modes).toContain("REGIONAL_RAIL");
  expect(modes).not.toContain("BUS");
});

test("cycling to the first stop leaves the bike there and the ride includes parking time", async () => {
  const bike = structuredClone(connections);
  Object.assign(bike.itineraries[0]?.legs[0] ?? {}, { mode: "BIKE", duration: 600 });
  const app = await openApp(KOELN_DUESSELDORF, {
    routes: {
      ...driveRoutes,
      [PLAN]: (_, url) =>
        url.searchParams.get("preTransitModes") === "WALK,BIKE" ? bike : connections,
    },
  });
  await waitFor(() => expect(app.$(".itinerary-option")).not.toBeNull());
  await click(app.$(".options-toggle"));
  await click(screen.getByLabelText("Cycle to the station"));
  await waitFor(() => expect(app.$(".legs")?.textContent).toContain("Cycle to Köln Hbf and park"));
  await click(screen.getByLabelText("Take my bike along"));
  expect(screen.queryByLabelText("Cycle to the station")).toBeNull();
  await waitFor(() =>
    expect(app.asked(PLAN).at(-1)?.searchParams.has("preTransitModes")).toBe(false),
  );
});
