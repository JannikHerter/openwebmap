// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { click, openApp, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import type { MotisLeg } from "./motis.ts";

const PLAN = "/api/transit/v6/plan";

test("public transport can use shared bikes (GBFS through the transit service)", async () => {
  const plan = structuredClone(connections);
  const [first] = plan.itineraries;
  if (!first) throw new Error("no connection in the fixture");
  const walk = first.legs.at(-1) as unknown as MotisLeg;
  Object.assign(walk, {
    mode: "RENTAL",
    distance: 1200,
    duration: 300,
    rental: {
      systemName: "nextbike Köln",
      formFactor: "BICYCLE",
      fromStationName: "Düsseldorf Hbf",
      rentalUriWeb: "https://nextbike.example/42",
    },
  } satisfies Partial<MotisLeg>);
  const app = await openApp(
    "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit&rent=1",
    { routes: { ...driveRoutes, [PLAN]: plan } },
  );
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  // (the Transit tab's time is a plan of its own)
  const modes = app.asked(PLAN).map((url) => url.searchParams.get("preTransitModes"));
  expect(modes).toContain("WALK,RENTAL");
  // one option on: the Options button says so
  expect(app.$(".options-toggle .chip-value")?.textContent).toBe("1");
  await click(app.$(".options-toggle"));
  const option = screen.getByLabelText<HTMLInputElement>("Shared bikes and scooters");
  expect(option.checked).toBe(true);

  const chips = app.$$(".rental-chip");
  expect(chips).toHaveLength(1);
  await click(chips[0]?.closest(".itinerary-option"));
  const leg = app.$(".rental-leg");
  expect(leg?.textContent).toContain("nextbike Köln");
  expect(leg?.textContent).toContain("1.2 km");
  expect(leg?.querySelector("a")?.href).toBe("https://nextbike.example/42");
  expect(app.$(".transit-attribution")?.textContent).toMatch(/nextbike|MobiData BW/);

  await click(option);
  await waitFor(() =>
    expect(app.asked(PLAN).at(-1)?.searchParams.get("preTransitModes")).not.toBe("WALK,RENTAL"),
  );
});
