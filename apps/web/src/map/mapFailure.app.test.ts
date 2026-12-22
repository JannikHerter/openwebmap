// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import {
  act,
  box,
  click,
  fill,
  openApp,
  option,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { FakeMap } from "../test/fakeMap.ts";
import { BASEMAP_SOURCE } from "./style.ts";

const alert = () => screen.queryByRole("alert")?.textContent;
const FAILED = expect.stringContaining("The map can't be loaded right now");

test("a failing basemap says so until it loads, and offers to try again", async () => {
  const { map } = await openApp("/#map=12/50.94/6.96");
  expect(alert()).toBeUndefined();
  const tell = (type: string, data: object) =>
    act(async () => void map.fire(type, { sourceId: BASEMAP_SOURCE, ...data }));
  await tell("error", {});
  expect(alert()).toEqual(FAILED);
  // in the map's own alert: the traffic layer, down as well, may offer the same by now
  within(screen.getByRole("alert")).getByRole("button", { name: "Try again" });
  // After a fast 503 MapLibre still reports the source as loaded when layers become visible.
  await tell("sourcedata", { isSourceLoaded: true, sourceDataType: "visibility" });
  expect(alert()).toEqual(FAILED);
  await tell("sourcedata", { isSourceLoaded: true });
  expect(alert()).toBeUndefined();
  // another source's trouble is not the map's
  await tell("error", { sourceId: "overlays" });
  expect(alert()).toBeUndefined();
});

test("a basemap that never answers says so after a while", async () => {
  // the tile server hangs: neither an error nor data ever comes
  vi.spyOn(FakeMap.prototype, "settle").mockImplementation(() => {});
  await openApp("/#map=12/50.94/6.96", { now: "2026-03-10T12:00:00Z" });
  await tick(2_000);
  expect(screen.getByText("Loading the map…")).toBeTruthy();
  await tick(17_000);
  expect(alert()).toBeUndefined();
  await tick(1_500);
  expect(alert()).toEqual(FAILED);
});

test("without WebGL the map says so and search still works", async () => {
  // MapLibre throws when it gets no context
  vi.spyOn(FakeMap.prototype, "setStyle").mockImplementation(() => {
    throw new Error("Failed to initialize WebGL");
  });
  // (openApp waits for a map that is there)
  vi.spyOn(FakeMap.prototype, "remove").mockImplementation(() => {});
  const { $ } = await openApp("/", {
    routes: {
      "/api/search/api": {
        features: [
          {
            geometry: { coordinates: [4.9, 52.37] },
            properties: { osm_type: "R", osm_id: 271110, name: "Amsterdam", type: "city" },
          },
        ],
      },
    },
  });
  expect(alert()).toContain("WebGL");
  await fill(box("Search places and addresses"), "Amsterdam");
  await click(await option(/Amsterdam/));
  await waitFor(() => expect($(".place-card h2")?.textContent).toBe("Amsterdam"));
});
