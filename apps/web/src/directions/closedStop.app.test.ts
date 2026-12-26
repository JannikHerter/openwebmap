// @vitest-environment page
import { expect, test } from "vitest";
import { openApp, screen } from "../test/app.tsx";

const REGION = { countries: ["am"], bounds: [43.4, 38.8, 46.7, 41.4], roadLimitM: 1_500_000 };

test("two stops in an enclave get no walk by public transport, and no track ends there", async () => {
  const { asked } = await openApp("/?dir=44.955,39.79;44.956,39.791&names=A|B&mode=transit", {
    stored: { region: REGION },
    routes: { "/tiles/region.json": REGION },
  });
  await screen.findByText("A stop is outside the area where OpenWebMap can plan routes.");
  const { fetchTrackRoute, DEFAULT_ROUTE_OPTIONS } = await import("./valhalla.ts");
  await expect(
    fetchTrackRoute(
      [
        [45.33, 39.76],
        [44.955, 39.79],
      ],
      "auto",
      DEFAULT_ROUTE_OPTIONS,
    ),
  ).rejects.toMatchObject({ noRoute: true });
  expect(asked("/api/transit/v6/plan")).toHaveLength(0);
  expect(asked("/api/route/trace_route")).toHaveLength(0);
});
