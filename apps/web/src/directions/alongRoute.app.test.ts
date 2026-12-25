// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { type App, box, click, openApp, screen, waitFor, within } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const START: LngLat = [13.413636, 52.521981];
const END: LngLat = [13.369661, 52.524945];
/** On the straight line between the two. */
const HALFWAY: LngLat = [(START[0] + END[0]) / 2, (START[1] + END[1]) / 2];
const TRIP = `/?dir=${START};${END}&names=Alexanderplatz|Berlin+Hauptbahnhof`;

const place = (id: number, name: string, tag: string, at: LngLat) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: at },
  properties: {
    ...{ osm_type: "N", osm_id: id, osm_key: tag.split(":")[0], osm_value: tag.split(":")[1] },
    name,
  },
});
/** Both on the way, and one 5 km off it. Every search point of the route finds all three. */
const places = (tag: string) => ({
  "/api/search/reverse": (_: Request, { searchParams }: URL) => ({
    type: "FeatureCollection",
    features: searchParams.getAll("osm_tag").includes(tag)
      ? [
          place(1, "Near the end", tag, END),
          place(2, "Halfway", tag, HALFWAY),
          place(3, "Far off", tag, [HALFWAY[0], HALFWAY[1] + 0.05]),
        ]
      : [],
  }),
});

const along = () => screen.findByRole("region", { name: "Along the route" });
const names = ({ $$ }: App) => $$(".along-list .result-name").map((row) => row.textContent);

test("places along the route come in its order, and one can be added as a stop", async () => {
  const app = await openApp(`${TRIP}&mode=auto`, {
    routes: { ...straightRoutes(), ...places("amenity:fuel") },
  });
  await click(within(await along()).getByRole("button", { name: "Gas stations" }));
  await waitFor(() => expect(names(app)).toEqual(["Halfway", "Near the end"]));
  await click(within(await along()).getByRole("button", { name: "Add as stop: Halfway" }));
  // the station becomes the stop between start and destination
  const { searchParams } = new URL(location.href);
  expect(searchParams.get("names")).toBe("Alexanderplatz|Halfway|Berlin Hauptbahnhof");
  await waitFor(async () =>
    expect(stopsOf((await askedRouter(app)).at(-1))).toEqual([START, HALFWAY, END]),
  );
});

test("says when there were too many requests, instead of no places", async () => {
  await openApp(`${TRIP}&mode=auto`, {
    routes: { ...straightRoutes(), "/api/search/reverse": () => new Response("", { status: 429 }) },
  });
  await click(within(await along()).getByRole("button", { name: "Gas stations" }));
  await within(await along()).findByText(/too many requests from your connection/);
});

test.each([
  ["on a phone", true],
  ["on a big screen", false],
])("closing a place along the route returns to the chosen walk, %s", async (_, mobile) => {
  const app = await openApp(`${TRIP}&mode=pedestrian`, {
    mobile,
    routes: {
      ...straightRoutes(),
      ...places("amenity:cafe"),
      // the straight way, and one round the north
      "/api/route/route": async (request) => {
        const body = await bodyOf(request);
        const north: LngLat = [HALFWAY[0], HALFWAY[1] + 0.005];
        return {
          trip: straightTrip(stopsOf(body)),
          ...(body.alternates && {
            alternates: [{ trip: straightTrip(stopsOf(body), { lines: [[START, north, END]] }) }],
          }),
        };
      },
    },
  });
  const chosen = () =>
    app.$$(".route-option").map((option) => option.getAttribute("aria-pressed") === "true");
  await waitFor(() => expect(chosen()).toEqual([true, false]));
  await click(app.$$(".route-option")[1]);
  await click(within(await along()).getByRole("button", { name: "Cafés" }));
  await waitFor(() => expect(names(app)).not.toEqual([]));
  const searches = async () => (await askedRouter(app)).filter((b) => b.alternates).length;
  const before = await searches();
  await click(screen.getByText("Halfway"));
  await waitFor(() => expect(app.$(".place-card h2")?.textContent).toBe("Halfway"));
  // a phone's card covers the directions, a big screen's is beside them
  expect(app.$$(".route-option")).toHaveLength(mobile ? 0 : 2);
  await click(app.$(mobile ? ".search-bar button[aria-label=Back]" : ".trip-card .icon-button"));
  await waitFor(() => expect(app.$(".place-card")).toBeNull());
  await waitFor(() => expect(box("Start").value).toBe("Alexanderplatz"));
  expect(box("Destination").value).toBe("Berlin Hauptbahnhof");
  screen.getByRole("tab", { name: /Walk/, selected: true });
  // the same routes, not asked for again (the first one would be chosen then)
  expect(chosen()).toEqual([false, true]);
  expect(await searches()).toBe(before);
  // the trip is back in view, after the card moved the map to the café
  expect(app.map.getBounds().contains(START) && app.map.getBounds().contains(END)).toBe(true);
  expect(app.$$(".marker.start, .marker.end")).toHaveLength(2);
});
