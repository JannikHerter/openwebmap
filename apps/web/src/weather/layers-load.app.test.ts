// @vitest-environment page
import { afterEach, expect, test, vi } from "vitest";
import { button, click, openApp, screen, waitFor } from "../test/app.tsx";

const FRAMES = "/api/places/v1/radar/frames";
const frames = {
  frames: [{ id: "202611241500", time: "2026-11-24T15:00:00Z", forecast: false }],
  now: "202611241500",
  minZoom: 4,
  maxZoom: 10,
  bounds: [1.5, 45.5, 18.5, 56],
};

afterEach(() => {
  vi.doUnmock("./mapLayers.ts");
  vi.restoreAllMocks();
});

test("rain radar left on is there after the start", async () => {
  const app = await openApp("/#map=8/51.0/7.0", {
    routes: { [FRAMES]: frames },
    stored: { "map-layers": { radar: true } },
  });
  await waitFor(() => expect(app.map.getLayer("owm-radar")).toBeDefined());
});

test("a layer whose code can't be loaded says so until it is switched off, then tries again", async () => {
  let offline = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => !offline);
  vi.doMock("./mapLayers.ts", async (original) => {
    const real = await original<typeof import("./mapLayers.ts")>();
    return {
      AirQualityLayer: real.AirQualityLayer,
      WarningsLayer: real.WarningsLayer,
      ForecastLayer: real.ForecastLayer,
      get RadarLayer() {
        if (offline) throw new Error("Failed to fetch dynamically imported module");
        return real.RadarLayer;
      },
    };
  });
  const app = await openApp("/#map=8/51.0/7.0", { routes: { [FRAMES]: frames } });
  // the failed view is logged, and openApp fails a test for that
  vi.spyOn(console, "error").mockImplementation(() => {});
  const message = () => screen.queryByText("This part of the app couldn't be loaded.");
  await click(button("Map layers"));
  await click(button("Rain radar"));
  await waitFor(() => expect(message()).not.toBeNull());
  await click(button("Rain radar"));
  expect(message()).toBeNull();
  offline = false;
  await click(button("Rain radar"));
  await waitFor(() => expect(app.map.getLayer("owm-radar")).toBeDefined());
  expect(message()).toBeNull();
});
