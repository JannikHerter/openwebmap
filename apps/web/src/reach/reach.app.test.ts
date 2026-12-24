// @vitest-environment page
import { expect, test } from "vitest";
import { box, button, click, fill, openApp, screen, waitFor } from "../test/app.tsx";
import { askedRouter, straightRoutes } from "../test/router.ts";

const isochrone = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [6.9, 50.9],
            [7, 50.9],
            [7, 51],
            [6.9, 50.9],
          ],
        ],
      },
    },
  ],
};
const routes = { ...straightRoutes(), "/api/route/isochrone": isochrone };
const DOM = "6.958300,50.941300&name=Kölner Dom";

test("reachable within: switches minutes and plans from the place in the shown mode", async () => {
  const app = await openApp(`/?reach=${DOM}&mode=bicycle&min=15`, { routes });
  screen.getByRole("heading", { name: "Reachable in 15 min" });
  await waitFor(() => expect(app.map.data("owm-reach")).toEqual(isochrone.features));
  // the whole area in view
  expect(app.map.moves.at(-2)?.options.bounds).toEqual([6.9, 50.9, 7, 51]);
  await click(button("30 min"));
  screen.getByRole("heading", { name: "Reachable in 30 min" });
  expect(new URLSearchParams(location.search).get("min")).toBe("30");
  await waitFor(async () =>
    expect((await askedRouter(app, "isochrone")).at(-1)).toMatchObject({
      locations: [{ lon: 6.9583, lat: 50.9413 }],
      costing: "bicycle",
      contours: [{ time: 30 }],
    }),
  );
  await waitFor(() => expect(app.$(".reach .status")).toBeNull());

  await click(button("Directions from here"));
  expect(box("Start").value).toBe("Kölner Dom");
  expect(box("Destination").value).toBe("");
  expect(screen.getByRole("tab", { name: "Bike" }).getAttribute("aria-selected")).toBe("true");
  expect(app.map.getSource("owm-reach")).toBeUndefined();
});

test("a place's card opens the reachable view, Back returns to it; a failure is said", async () => {
  const app = await openApp(`/?place=${DOM}`, {
    routes: { "/api/route/isochrone": Response.json({ error: "down" }, { status: 500 }) },
  });
  await click(await screen.findByRole("button", { name: "Reachable within" }));
  await waitFor(() => expect(app.$(".reach .status.error")).not.toBeNull());
  await click(app.$(".search-bar button[aria-label=Back]"));
  screen.getByRole("article", { name: "Kölner Dom" });
});

test("too many requests from here: the panel says so, not that the service is down", async () => {
  const refused = () => Response.json({ error: "too many requests, try later" }, { status: 429 });
  const app = await openApp(`/?reach=${DOM}&mode=bicycle&min=15`, {
    routes: {
      "/api/route/isochrone": refused,
      "/api/route/route": refused,
      "/api/search/api": refused,
    },
  });
  const said = /too many requests from your connection/;
  expect((await screen.findByText(said)).closest(".reach")).not.toBeNull();
  await click(button("Directions from here"));
  await fill(box("Destination"), "Bonn");
  expect((await screen.findByRole("alert")).textContent).toMatch(said);
  await openApp("/?dir=6.958300,50.941300;7.1,50.73&mode=auto", {
    routes: { "/api/route/route": refused },
  });
  expect((await screen.findByRole("alert")).textContent).toMatch(/too many.*Try again/s);
});
