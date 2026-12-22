// @vitest-environment happy-dom
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { type App, button, click, focused, later, openApp, press, waitFor } from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes, recorded } from "../test/drive.ts";

const [leg] = recorded.trip.legs;
if (!leg) throw new Error("the recorded drive has a leg");
const total = leg.maneuvers.length;
const shape = decodePolyline(leg.shape, 6);
/** Where a step starts, counted from 0. */
const startOf = (step: number) => shape[leg.maneuvers[step]?.begin_shape_index ?? -1];

/** The preview's own: the panel it covers has one too, hidden by CSS only. */
const back = () => document.querySelector(".turn-preview [aria-label=Back]") as HTMLElement;

/** Opens a step from the list under the route. */
async function openStep({ $$ }: App, step: number) {
  await waitFor(() => expect($$(".maneuvers button")).toHaveLength(total));
  const row = $$(".maneuvers button")[step];
  await click(row);
  return row as HTMLElement;
}

test("a turn from the list opens on the map with its photos, and Back returns to its row", async () => {
  const app = await openApp(DRIVE, {
    stored: { distanceUnits: "miles" },
    routes: { ...driveRoutes, "/api/places/v1/street": { picture: null } },
  });
  const { $, $$, asked } = app;
  await waitFor(() => expect($$(".maneuvers button")).toHaveLength(total));
  const camera = () => [app.map.getCenter().toArray(), app.map.getZoom(), app.map.getBearing()];
  const before = camera();
  const row = await openStep(app, 2);
  await focused(back);
  expect($(".turn-preview h1")?.textContent).toBe(`Step 3 of ${total}`);
  expect($(".turn-details bdi")?.textContent).toBe(row.querySelector("bdi")?.textContent);
  const distance = row.querySelector(".muted")?.textContent;
  expect(distance).toMatch(/\d (ft|mi)$/);
  expect($(".turn-details")?.textContent).toContain(`Continue for ${distance}`);
  expect(app.map.getCenter().toArray()).toEqual(startOf(2));

  await click(button("Next step"));
  expect($(".turn-preview h1")?.textContent).toBe(`Step 4 of ${total}`);
  expect(app.map.getCenter().toArray()).toEqual(startOf(3));
  expect($$(".turn-marker")).toHaveLength(1);

  // The photos are asked for only once someone wants them.
  expect(asked("/api/places/v1/street")).toHaveLength(0);
  await click(button("Street photos"));
  await waitFor(() => expect($(".street-dialog")?.textContent).toContain("No street photos"));
  const [lon, lat] = startOf(3) ?? [];
  const [photos] = asked("/api/places/v1/street");
  expect(photos?.searchParams.get("lon")).toBe(lon?.toFixed(6));
  expect(photos?.searchParams.get("lat")).toBe(lat?.toFixed(6));
  await click($(".street-dialog")?.querySelector("[aria-label=Close]"));
  await waitFor(() => expect($(".street-dialog")).toBeNull());

  // Escape is Back too
  await press("Escape");
  expect($(".turn-preview")).toBeNull();
  expect($$(".turn-marker")).toHaveLength(0);
  await focused(() => row);
  expect(camera()).toEqual(before);
});

test("a faster route found late leaves the previewed turn open", async () => {
  const { trip, trochtelfingen } = recorded;
  const faster = later<object>();
  const app = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/api/route/route": async (request) =>
        (await bodyOf(request)).exclude_locations
          ? faster.promise
          : { trip: { ...trip, summary: { ...trip.summary, time: 3900 } } },
    },
  });
  const { $, $$ } = app;
  const row = await openStep(app, 2);
  await faster.resolve(trochtelfingen);
  const cards = () => $$(".route-option");
  await waitFor(() => expect(cards()).toHaveLength(2));
  expect(cards()[1]?.textContent).toContain("Fastest");
  expect(cards()[0]?.getAttribute("aria-pressed")).toBe("true");
  expect($(".turn-preview h1")?.textContent).toBe(`Step 3 of ${total}`);
  expect(app.map.getCenter().toArray()).toEqual(startOf(2));
  await click(back());
  await focused(() => row);
});
