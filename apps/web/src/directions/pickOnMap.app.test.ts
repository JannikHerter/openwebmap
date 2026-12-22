// @vitest-environment happy-dom
import { expect, test } from "vitest";
import {
  type App,
  act,
  box,
  button,
  click,
  later,
  openApp,
  screen,
  waitFor,
} from "../test/app.tsx";
import { askedRouter, straightRoutes } from "../test/router.ts";

const TRIP =
  "/?dir=13.38,52.51;13.4,52.53;13.41,52.54&names=Origin|Via|Destination#map=15/52.517/13.39";
const PIN = "Click on the map to choose";

const address = (name: string) => ({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [13.391, 52.517] },
      properties: { osm_type: "N", osm_id: 1, osm_key: "place", osm_value: "house", name },
    },
  ],
});

/** Opens the trip; each address looked up waits for the test's answer (`lookups`, in order). */
async function openTrip() {
  const lookups: ReturnType<typeof later<object>>[] = [];
  const app = await openApp(TRIP, {
    routes: {
      "/api/search/reverse": () => {
        const answer = later<object>();
        lookups.push(answer);
        return answer.promise;
      },
      ...straightRoutes(),
    },
  });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  return { ...app, map: app.map, lookups };
}
const pin = () => screen.getAllByRole("button", { name: PIN }).at(-1) as HTMLElement;
const cursor = ({ map }: Pick<App, "map">) => map.getCanvas().style.cursor;
const clickMap = ({ map }: Pick<App, "map">) =>
  act(async () => map.pointer("click", [13.391, 52.517]));

test("choosing the same stop again ignores the cancelled map click", async () => {
  const app = await openTrip();
  const { lookups } = app;
  await click(pin());
  expect(cursor(app)).toBe("crosshair");
  await clickMap(app);
  await waitFor(() => expect(lookups).toHaveLength(1));
  // Cancel and start again while the first click is still waiting for its address.
  await click(pin());
  expect(pin().getAttribute("aria-pressed")).toBe("false");
  await click(pin());
  await lookups[0]?.resolve(address("Cancelled pick"));
  expect(box("Destination").value).toBe("Destination");
  expect(pin().getAttribute("aria-pressed")).toBe("true");
  expect(cursor(app)).toBe("crosshair");

  await clickMap(app);
  await waitFor(() => expect(lookups).toHaveLength(2));
  await lookups[1]?.resolve(address("Fresh pick"));
  await waitFor(() => expect(box("Destination").value).toBe("Fresh pick"));
  expect(pin().getAttribute("aria-pressed")).toBe("false");
  expect(cursor(app)).toBe("");
});

test("starting navigation cancels the map pick and its lookup", async () => {
  const app = await openTrip();
  const { lookups, $ } = app;
  await click(pin());
  await clickMap(app);
  await waitFor(() => expect(lookups).toHaveLength(1));
  await click(button("Start"));
  await waitFor(() => expect($(".navigation")).not.toBeNull());
  expect(cursor(app)).toBe("");
  // a tap on the map while driving looks nothing up, and the held answer changes no stop
  await clickMap(app);
  await lookups[0]?.resolve(address("Late pick"));
  expect(lookups).toHaveLength(1);
  for (const { locations } of await askedRouter(app))
    expect(locations.at(-1)).toMatchObject({ lon: 13.41, lat: 52.54 });
  await click(button("End"));
  expect(box("Destination").value).toBe("Destination");
});
