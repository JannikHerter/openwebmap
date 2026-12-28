// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test, vi } from "vitest";
import {
  act,
  box,
  button,
  click,
  fill,
  later,
  openApp,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";

const PATH = "/tiles/sky.json";
const LEVELS = [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72];
/** Two kinds of each: nothing in the way, and 72° high all around. */
const TWO = btoa("\0".repeat(8) + "\xff".repeat(8));
const SKY = {
  version: 1,
  levels: LEVELS,
  solid: TWO,
  trees: TWO,
  tiles: "sky-1a2b3c4d.pmtiles",
  bounds: [5.8, 50.3, 9.5, 52.6],
  credit: "Geobasis NRW (dl-de/zero-2-0); Elsewhere (CC BY 4.0)",
  credits: [
    { text: "Geobasis NRW (dl-de/zero-2-0)", tiles: ["266/169"] },
    { text: "Elsewhere (CC BY 4.0)", tiles: ["269/170"] },
  ],
};
const AT = "/#map=16/51.96/7.63";
const LAYERS = ["owm-sky-middle", "owm-sky-sides"];
/** The layer's own card: live traffic, down as well, may say the same in its card by then. */
const card = async () => within(await screen.findByRole("region", { name: "Sun and shade" }));

/** For each layer, which kinds the map draws in the shade, and which under trees. */
const drawn = (map: { getPaintProperty(id: string, name: string): unknown }) =>
  LAYERS.map((id) =>
    [
      ...JSON.stringify(map.getPaintProperty(id, "line-color")).matchAll(/"literal",(\[.*?\])/g),
    ].map((m) => JSON.parse(m[1] ?? "")),
  );
const WALLS_HIDE_IT = [
  [false, true],
  [false, true],
];

function clock(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
  return () => vi.useRealTimers();
}

test("a server without the tiles doesn't offer sun and shade", async () => {
  const app = await openApp(AT, { routes: { [PATH]: () => new Response(null, { status: 204 }) } });
  expect(app.asked(PATH)).toHaveLength(0);
  await click(button("Map layers"));
  await waitFor(() => expect(app.asked(PATH)).toHaveLength(1));
  await waitFor(() => expect(button("Air quality")).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Sun and shade" })).toBeNull();
});

test("sun and shade on the streets, now and later", async () => {
  const real = clock("2026-12-21T11:30:00Z");
  try {
    const app = await openApp(AT, { routes: { [PATH]: SKY } });
    await click(button("Map layers"));
    await click(await screen.findByRole("button", { name: "Sun and shade" }));
    await waitFor(() => expect(app.map.getLayer("owm-sky-sides")).toBeDefined());
    expect(drawn(app.map)).toEqual([WALLS_HIDE_IT, WALLS_HIDE_IT]);
    expect(app.map.getSource("owm-sky").url).toBe(
      "pmtiles://http://localhost:5173/tiles/sky-1a2b3c4d.pmtiles",
    );
    const bar = screen.getByRole("region", { name: "Sun and shade" });
    // under the live traffic's lines, which were there first (hidden now)
    const order = app.map.getLayersOrder();
    expect(order).toContain("owm-flow-line");
    for (const id of LAYERS)
      expect(order.indexOf(id)).toBeLessThan(order.indexOf("owm-flow-casing"));
    // what it isn't: clouds are not in it, and no line means not known
    expect(bar.textContent).toContain(
      "For a sky without clouds. Streets without a line: not known.",
    );
    expect(bar.querySelector("a")?.href).toBe("https://www.govdata.de/dl-de/zero-2-0");
    expect(bar.textContent).not.toContain("Elsewhere");

    // eight hours later the sun is down: no colours, and no legend for them
    const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Time for sun and shade" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Now");
    await fill(slider, "32");
    expect(bar.textContent).toContain("The sun is down.");
    expect(app.map.getLayoutProperty("owm-sky-sides", "visibility")).toBe("none");
    await fill(slider, "96");
    expect(app.map.getLayoutProperty("owm-sky-sides", "visibility")).toBe("visible");
    expect(slider.getAttribute("aria-valuetext")).toContain("Dec 22");

    // away from the data it says so, and further out why there are no lines
    await act(async () => app.map.jumpTo({ center: [13.4, 52.5], zoom: 16 }));
    expect(bar.textContent).toContain("No data for this area yet.");
    expect(bar.textContent).not.toContain("Heights");
    // also inside the bounds, where no state has streets
    await act(async () => app.map.jumpTo({ center: [8.7, 51.95], zoom: 16 }));
    expect(bar.textContent).toContain("No data for this area yet.");
    expect(bar.textContent).not.toContain("Heights");
    await act(async () => app.map.jumpTo({ center: [7.6, 52], zoom: 11 }));
    expect(bar.textContent).toContain("Zoom in to see this layer.");
    expect(bar.textContent).not.toContain("Heights");

    await click(button("Sun and shade"));
    await waitFor(() => expect(app.map.getSource("owm-sky")).toBeUndefined());
    expect(screen.queryByRole("region", { name: "Sun and shade" })).toBeNull();

    // switched on again hours later, "Now" is now
    vi.setSystemTime(new Date("2026-12-21T20:00:00Z"));
    await click(button("Sun and shade"));
    const again = await screen.findByRole("region", { name: "Sun and shade" });
    await act(async () => app.map.jumpTo({ center: [7.6, 52], zoom: 16 }));
    expect(again.textContent).toContain("The sun is down.");
  } finally {
    real();
  }
});

test("a town the data leaves out, inside its bounds: no legend without lines", async () => {
  const real = clock("2026-12-21T11:30:00Z");
  try {
    const app = await openApp(AT, {
      stored: { "map-layers": { sky: true } },
      routes: { [PATH]: SKY },
    });
    const bar = await screen.findByRole("region", { name: "Sun and shade" });
    const none = "No data for this area yet.";
    const line = {
      layer: { id: "owm-sky-middle" },
      properties: { c: 0, t: 0 },
      geometry: { type: "LineString", coordinates: [] },
    };
    const show = (features: (typeof line)[], lat: number, zoom = 16) =>
      act(async () => {
        app.map.features = features;
        const source = app.map.getSource("owm-sky"); // (switched off: none)
        if (source) source.tiles ??= []; // the archive's index is here
        app.map.jumpTo({ center: [7.63, lat], zoom });
      });
    await show([line], 51.961);
    expect(bar.textContent).not.toContain(none);
    await show([], 51.962);
    expect(bar.textContent).toContain(none);
    expect(bar.querySelector(".legend-key")).toBeNull();
    await show([line], 51.963);
    expect(bar.querySelector(".legend-key")).toBeTruthy();

    // zooming in to where there are lines: nothing is known until the map has drawn them
    await show([], 51.964, 11);
    const loading = vi.spyOn(app.map, "settle").mockReturnValue(undefined);
    await show([], 51.964);
    expect(bar.textContent).not.toContain(none);
    loading.mockRestore();

    // switched off in such a town and on again in another place
    await show([], 51.965);
    expect(bar.textContent).toContain(none);
    await click(button("Map layers"));
    await click(await screen.findByRole("button", { name: "Sun and shade" }));
    await show([line], 51.966);
    await click(button("Sun and shade"));
    await act(async () => app.map.settle());
    const again = await screen.findByRole("region", { name: "Sun and shade" });
    expect(again.textContent).not.toContain(none);
  } finally {
    real();
  }
});

test("not together with the live traffic, whose green looks like tree shade", async () => {
  const flow = "/api/traffic/v1/flow";
  const road = encodePolyline(
    [
      [7.62, 51.96],
      [7.64, 51.96],
    ],
    5,
  );
  const app = await openApp(AT, {
    routes: {
      [PATH]: SKY,
      [`${flow}/shapes`]: {
        epoch: "e",
        precision: 5,
        sources: ["ndw-speed"],
        features: [[1, 0, road]],
      },
      [`${flow}/speeds`]: { epoch: "e", speeds: [[1, 50, 50, 0]], measuredAt: {} },
    },
  });
  const traffic = () => button("Show live traffic").getAttribute("aria-pressed");
  const sky = () => screen.queryByRole("region", { name: "Sun and shade" });
  const lines = () => app.map.getLayoutProperty("owm-flow-line", "visibility");
  await waitFor(() => expect(lines()).toBe("visible"));
  expect(traffic()).toBe("true");

  await click(button("Map layers"));
  await click(await screen.findByRole("button", { name: "Sun and shade" }));
  await waitFor(() => expect(sky()).toBeTruthy());
  expect([traffic(), lines()]).toEqual(["false", "none"]);
  expect(sky()?.textContent).toContain("Live traffic is hidden meanwhile.");
  // off again: the traffic is back, as it was
  await click(button("Sun and shade"));
  expect([sky(), traffic(), lines()]).toEqual([null, "true", "visible"]);

  // asking for the traffic ends sun and shade
  await click(button("Sun and shade"));
  await waitFor(() => expect(traffic()).toBe("false"));
  await click(button("Show live traffic"));
  expect([sky(), traffic(), lines()]).toEqual([null, "true", "visible"]);

  // switched off before: still off afterwards, and nothing to say about it
  await click(button("Show live traffic"));
  await click(button("Map layers"));
  await click(button("Sun and shade"));
  await waitFor(() => expect(sky()).toBeTruthy());
  expect(sky()?.textContent).not.toContain("Live traffic");
  await click(button("Sun and shade"));
  expect([sky(), traffic(), lines()]).toEqual([null, "false", "none"]);
});

test("by bike there is no traffic to show: its button leaves sun and shade alone", async () => {
  await openApp("/?dir=7.612,51.95;7.624,51.95&names=A|B&mode=bicycle", {
    stored: { "map-layers": { sky: true } },
    routes: { [PATH]: SKY },
  });
  const bar = await screen.findByRole("region", { name: "Sun and shade" });
  expect(bar.textContent).not.toContain("Live traffic");
  await click(button("Show live traffic"));
  await click(button("Show live traffic"));
  expect(screen.getByRole("region", { name: "Sun and shade" })).toBe(bar);
});

test.each([
  [204, "No data for this area yet."],
  [503, "Can't be loaded right now."],
])("the layer left on, and the server answers %i: the traffic stays", async (status, text) => {
  const answer = later();
  await openApp(AT, {
    stored: { "map-layers": { sky: true } },
    routes: { [PATH]: () => answer.promise },
  });
  const traffic = () => button("Show live traffic").getAttribute("aria-pressed");
  expect(traffic()).toBe("true");
  await answer.resolve(new Response(null, { status }));
  await (await card()).findByText(text);
  expect(traffic()).toBe("true");
});

test("traffic asked for while the data is still loading stays when it arrives", async () => {
  const answer = later();
  await openApp(AT, {
    stored: { "map-layers": { sky: true } },
    routes: { [PATH]: () => answer.promise },
  });
  const traffic = () => button("Show live traffic").getAttribute("aria-pressed");
  await click(button("Show live traffic"));
  expect(traffic()).toBe("false");
  await click(button("Show live traffic"));
  await answer.resolve(Response.json(SKY));
  expect(traffic()).toBe("true");
  expect(screen.queryByRole("region", { name: "Sun and shade" })).toBeNull();
});

test("while navigating the traffic is there, as sun and shade isn't", async () => {
  const app = await openApp("/?dir=;6.7735,51.2277&names=|Düsseldorf&mode=auto", {
    position: [6.9603, 50.9375],
    stored: { "map-layers": { sky: true } },
    routes: { ...straightRoutes(), [PATH]: SKY },
  });
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  const bar = await screen.findByRole("region", { name: "Sun and shade" });
  expect(bar.textContent).toContain("Live traffic is hidden meanwhile.");
  await click(button("Start"));
  await waitFor(() =>
    expect(button("Show live traffic").getAttribute("aria-pressed")).toBe("true"),
  );
  expect(screen.queryByRole("region", { name: "Sun and shade" })).toBeNull();
});

test("a failed request can be tried again", async () => {
  let down = true;
  const app = await openApp(AT, {
    stored: { "map-layers": { sky: true } },
    routes: { [PATH]: () => (down ? new Response("", { status: 503 }) : Response.json(SKY)) },
  });
  const retry = await (await card()).findByRole("button", { name: "Try again" });
  down = false;
  await click(retry);
  await waitFor(() => expect(app.map.getLayer("owm-sky-middle")).toBeDefined());
});
