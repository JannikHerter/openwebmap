// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { click, openApp, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";

test("public transport in Belgium says why there is no connection, or not all of them", async () => {
  const BRUSSELS_ANTWERP =
    "/?dir=4.3517,50.8503;4.4025,51.2194&names=Brussels|Antwerp&mode=transit";
  await openApp(BRUSSELS_ANTWERP, { routes: driveRoutes });
  expect(await screen.findByText(/Public transport in Belgium is not available yet/)).toBeTruthy();
  // only cross-border trains from the neighbours' timetables
  const { $ } = await openApp(BRUSSELS_ANTWERP, {
    routes: { ...driveRoutes, [PLAN]: connections },
  });
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(screen.getByText(/Belgian buses, trams and trains aren't included yet/)).toBeTruthy();
});

test("step-free walks are asked for, kept in the link and explained", async () => {
  const { $, asked } = await openApp(
    "/?dir=6.9583,50.9413;6.7942,51.2199&names=Kölner Dom|Düsseldorf Hbf&mode=transit",
    { routes: { ...driveRoutes, [PLAN]: connections } },
  );
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  const profiles = () => asked(PLAN).map((url) => url.searchParams.get("pedestrianProfile"));
  expect(profiles()).not.toContain("WHEELCHAIR");
  await click($(".options-toggle"));
  await click(screen.getByLabelText("Wheelchair – prefer step-free walks"));
  expect(screen.getByText(/We still show trips with steps or unchecked walks/)).toBeTruthy();
  await waitFor(() => expect(profiles().at(-1)).toBe("WHEELCHAIR"));
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(new URLSearchParams(location.search).get("wc")).toBe("1");
});
