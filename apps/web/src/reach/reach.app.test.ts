// @vitest-environment page
import { expect, test, vi } from "vitest";
import { box, button, click, fill, later, openApp, screen, waitFor } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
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
  await openApp(`/?reach=${DOM}&mode=bicycle&min=15`, {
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

const step = (contour: number, size: number) => ({
  type: "Feature",
  properties: { contour, label: [7, 51 + size] },
  geometry: {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [7 - size, 51 - size],
          [7 + size, 51 - size],
          [7, 51 + size],
          [7 - size, 51 - size],
        ],
      ],
    ],
  },
});
const transitArea = {
  type: "FeatureCollection",
  features: [step(60, 0.3), step(40, 0.2), step(20, 0.1)],
};
const REACH = "/api/transit/v1/reach";
const AT = "at=2027-01-13T08:00:00.000Z";
const asked = (app: Awaited<ReturnType<typeof openApp>>) =>
  app.requests
    .map((r) => new URL(r.url))
    .filter((u) => u.pathname === REACH)
    .map((u) => Object.fromEntries(u.searchParams));

test("the map drops the previous area and its labels while the new choice loads", async () => {
  const transit = later();
  const walk = later();
  const app = await openApp(`/?reach=${DOM}&mode=auto&min=60`, {
    routes: {
      [REACH]: () => transit.promise,
      "/api/route/isochrone": async (request) =>
        (await bodyOf(request)).costing === "auto" ? isochrone : walk.promise,
    },
  });
  const drawing = () => app.map.data("owm-reach");
  await waitFor(() => expect(drawing()).toEqual(isochrone.features));
  const fits = () => app.map.moves.filter((move) => move.kind === "fitBounds").length;
  const before = fits();
  await click(screen.getByRole("tab", { name: "Transit" }));
  await waitFor(() => expect(asked(app).at(-1)?.contours).toBe("20,40,60"));
  screen.getByText("Calculating area…");
  expect(drawing()).toEqual([]);
  expect(fits()).toBe(before);
  await transit.resolve(transitArea);
  await waitFor(() => expect(drawing()).toHaveLength(6));

  await click(screen.getByRole("tab", { name: "Walk" }));
  await click(button("10 min"));
  screen.getByRole("heading", { name: "Reachable in 10 min" });
  await waitFor(async () =>
    expect((await askedRouter(app, "isochrone")).at(-1)).toMatchObject({
      costing: "pedestrian",
      contours: [{ time: 10 }],
    }),
  );
  expect(drawing()).toEqual([]);
  await walk.resolve(new Response(null, { status: 500 }));
  await screen.findByText("Couldn't calculate the area.");
  expect(drawing()).toEqual([]);
});

test.each(["success", "failure"])(
  "a late %s reading the previous area's response cannot change the new one",
  async (outcome) => {
    // The headers have arrived, so fetch has already resolved when the mode changes.
    const bytes = later<string>();
    const drive = new Response(
      new ReadableStream({
        async start(stream) {
          stream.enqueue(new TextEncoder().encode(await bytes.promise));
          stream.close();
        },
      }),
    );
    const app = await openApp(`/?reach=${DOM}&mode=auto&min=60`, {
      routes: { [REACH]: transitArea, "/api/route/isochrone": drive },
    });
    await waitFor(() => expect(app.asked("/api/route/isochrone")).toHaveLength(1));
    await click(screen.getByRole("tab", { name: "Transit" }));
    await waitFor(() => expect(app.map.data("owm-reach")).toHaveLength(6));
    await bytes.resolve(outcome === "success" ? JSON.stringify(isochrone) : "");
    expect(app.map.data("owm-reach")).toHaveLength(6);
    expect(app.$(".reach .status")).toBeNull();
  },
);

test("by public transport: an area per time step for the hour chosen, kept in the link and for directions", async () => {
  const app = await openApp(`/?reach=${DOM}&mode=transit&min=60&${AT}`, {
    timeZone: "Europe/Berlin",
    routes: { ...routes, [REACH]: transitArea },
  });
  screen.getByRole("heading", { name: "Reachable in 60 min" });
  await waitFor(() => expect(app.map.data("owm-reach")).toHaveLength(6));
  expect(asked(app).at(-1)).toEqual({
    ...{ lat: "50.941300", lon: "6.958300", contours: "20,40,60" },
    time: String(Date.parse("2027-01-13T08:00:00Z")),
  });
  // each named on the map: not by colour alone
  expect(app.map.data("owm-reach").map((f) => f.properties)).toEqual([
    ...[{ step: "outer" }, { label: "60 min" }],
    ...[{ step: "inner" }, { label: "40 min" }],
    ...[{ step: "inner" }, { label: "20 min" }],
  ]);
  const hint = screen.getByText(/Leaving .*by the timetable/).textContent;
  expect(hint).toMatch(/Jan 13.*9:00.*10:00/);
  expect(hint).toContain("An estimate");
  screen.getByText(/Timetables:/);

  // typed: only the time it ends with is asked for
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await fill(screen.getByLabelText("Depart at"), "2027-01-13T02:30");
  await fill(screen.getByLabelText("Depart at"), "2027-01-13T22:30");
  expect(app.map.data("owm-reach")).toEqual([]);
  vi.advanceTimersByTime(500);
  vi.useRealTimers();
  await waitFor(() =>
    expect(asked(app).at(-1)?.time).toBe(String(Date.parse("2027-01-13T21:30:00Z"))),
  );
  expect(new Set(asked(app).map((q) => q.time)).size).toBe(2);
  await click(button("90 min"));
  await waitFor(() => expect(asked(app).at(-1)?.contours).toBe("30,60,90"));
  const link = new URLSearchParams(location.search);
  expect([link.get("mode"), link.get("min"), link.get("at")]).toEqual([
    ...["transit", "90", "2027-01-13T21:30:00.000Z"],
  ]);

  // the other modes' times have no 90
  await click(screen.getByRole("tab", { name: "Walk" }));
  screen.getByRole("heading", { name: "Reachable in 60 min" });
  await waitFor(() => expect(app.map.data("owm-reach")).toEqual(isochrone.features));
  expect(new URLSearchParams(location.search).get("at")).toBeNull();
  await click(screen.getByRole("tab", { name: "Transit" }));
  await click(button("Directions from here"));
  expect(screen.getByRole("tab", { name: /Transit/ }).getAttribute("aria-selected")).toBe("true");
});

test("by public transport: only with the modes of the ticket, and what isn't checked is said", async () => {
  const app = await openApp(`/?reach=${DOM}&mode=transit&min=30`, {
    stored: {
      "route-options": { regionalOnly: true, wheelchair: true, excludedModes: ["train"] },
    },
    now: "2027-01-13T08:02:00Z",
    routes: { ...routes, [REACH]: transitArea },
  });
  await waitFor(() => expect(asked(app)).not.toHaveLength(0));
  // now, rounded so that asking again gets the same answer
  expect(asked(app)[0]?.time).toBe(String(Date.parse("2027-01-13T08:05:00Z")));
  expect(asked(app)[0]?.transitModes).toMatch(/^TRAM,.*BUS/);
  expect(asked(app)[0]?.transitModes).toContain("SUBWAY");
  expect(asked(app)[0]?.transitModes).not.toMatch(/RAIL|SUBURBAN|METRO/);
  screen.getByText("Local and regional transport only");
  screen.getByText(/Steps and lifts aren't checked/);
});

test("by public transport: when only planes are allowed but the ticket is regional, skip the request", async () => {
  const excludedModes = ["train", "subway", "tram", "bus", "ferry", "cable"];
  const app = await openApp(`/?reach=${DOM}&mode=transit`, {
    stored: { "route-options": { regionalOnly: true, excludedModes } },
    routes: { ...routes, [REACH]: transitArea },
  });
  await screen.findByText(/Allow at least one mode/);
  expect(asked(app)).toEqual([]);
});

test("by public transport: no area without saying why", async () => {
  let answer: () => object = () => ({ type: "FeatureCollection", features: [], none: "no-stops" });
  const open = (place = DOM) =>
    openApp(`/?reach=${place}&mode=transit&min=60&${AT}`, {
      routes: { ...routes, [REACH]: () => answer() },
    });
  await open();
  await screen.findByText(/No stop within 20 min on foot/);
  // a country we have no timetables of
  await open("-0.1276,51.5072&name=London");
  await screen.findByText(/United Kingdom: public transport is not available yet/);
  answer = () => ({ type: "FeatureCollection", features: [], none: "no-departures" });
  await open();
  await screen.findByText(/nothing leaves near here in this hour/);
  answer = () => ({
    ...{ type: "FeatureCollection", features: [], none: "outside-timetable" },
    timetable: { from: Date.parse("2026-10-01"), until: Date.parse("2026-12-01") },
  });
  await open();
  await screen.findByText(/only go from .*October 1 to .*November 30/);
  // a server from before there was this; one with too much to do
  answer = () => new Response("Not found", { status: 404 });
  await open();
  await screen.findByText(/This server can't show the area for public transport yet/);
  answer = () => Response.json({ error: "busy" }, { status: 503 });
  await open();
  await screen.findByText(/Many trips are being planned right now/);
  answer = () => Response.json({ error: "too many requests" }, { status: 429 });
  await open();
  await screen.findByText(/too many requests from your connection/);
});

test("by public transport: a country with a part of the timetables says what is missing", async () => {
  await openApp(`/?reach=9.19,45.4642&name=Milano&mode=transit&min=60&${AT}`, {
    routes: { ...routes, [REACH]: transitArea },
  });
  await screen.findByText(/Italy: most trains and some cities' metros are missing here/);
});
