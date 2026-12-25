// @vitest-environment page
import type { FiresResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import fixture from "../../../../packages/shared/src/fixtures/fires.json" with { type: "json" };
import { act, button, click, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";

const FIRES = "/api/places/v1/fires";
const answer = fixture.answer as FiresResponse;
const open = (url: string, routes = {}) =>
  openApp(url, {
    now: fixture.now,
    stored: { "map-layers": { fires: true } },
    routes: { [FIRES]: answer, ...routes },
  });
const legend = () => screen.getByRole("region", { name: "Wildfires" }).textContent;
const tap = (map: Awaited<ReturnType<typeof openApp>>["map"], at: [number, number]) =>
  act(async () => map.pointer("click", at));

test("draws heat and burnt land apart, credits EFFIS, and goes when it is switched off", async () => {
  const { map } = await open("/#map=8/40/10");
  await waitFor(() => expect(map.data("owm-fires-spots")).toHaveLength(6));
  expect(map.data("owm-fires-burnt")).toHaveLength(1);
  expect(map.getLayer("owm-fires-burnt").paint["fill-pattern"]).toBe("owm-fires-burnt-light");
  const credit = map.getSource("owm-fires-spots").attribution;
  expect(credit).toContain('href="https://creativecommons.org/licenses/by/4.0/"');
  await waitFor(() => expect(legend()).toContain("Heat seen in the last 6 hours"));
  expect(legend()).toContain("Newest image, anywhere in Europe: 1 h ago.");
  expect(legend()).toContain("call 112");
  expect(legend()).not.toContain("No satellite saw");
  await click(button("Map layers"));
  await click(button("Wildfires"));
  await waitFor(() => expect(map.getSource("owm-fires-spots")).toBeUndefined());
  expect(map.getLayer("owm-fires-burnt")).toBeUndefined();
});

test("a view without a dot never looks like a safe place", async () => {
  await open("/#map=8/51/1");
  await waitFor(() => expect(legend()).toContain("There can still be one."));
  expect(legend()).toContain("an empty map doesn't mean that you are safe");
  expect(legend()).toContain("call 112");
  expect(legend()).not.toContain("Nothing in this part");
});

test("a tap says when a satellite saw the heat, and what burnt; elsewhere it puts a pin", async () => {
  const { map, $ } = await open("/#map=11/40/10");
  await waitFor(() => expect(map.data("owm-fires-spots")).toHaveLength(6));
  await tap(map, [10.001, 40.001]);
  const popup = () => $(".fires-popup")?.textContent;
  expect(popup()).toContain("A satellite saw heat here");
  expect(popup()).toContain("1 h ago · NOAA-21");
  expect(popup()).toContain("exact to about 1 km");
  expect($(".place-card")).toBeNull();

  await act(async () => map.jumpTo({ center: [20, 45], zoom: 11 }));
  await tap(map, [20, 45]);
  expect(popup()).toContain("probably a factory");
  await tap(map, [11.05, 41.05]);
  expect(popup()).toContain("Burnt area, about 1,250 hectares");
  expect(popup()).toContain("Seen burning: Aug 19 – Aug 21. Mapped: Aug 24.");

  await tap(map, [5, 50]);
  await waitFor(() => expect($(".place-card")).toBeTruthy());
  expect(popup()).toBeUndefined();
});

test("a trip's fields are filled first", async () => {
  const { map, $ } = await open("/?dir=;12.8,50.8&names=|Destination&mode=auto#map=11/40/10", {
    ...straightRoutes(),
  });
  await waitFor(() => expect(map.data("owm-fires-spots")).toHaveLength(6));
  await tap(map, [10, 40]);
  await waitFor(() => expect($(".route-summary")).toBeTruthy());
  expect($(".fires-popup")).toBeNull();
});

test("old data says so, then nothing is shown and the layer doesn't know", async () => {
  let up = true;
  const { map, asked } = await open("/#map=8/40/10", {
    [FIRES]: () => (up ? answer : new Response("", { status: 502 })),
  });
  await waitFor(() => expect(map.data("owm-fires-spots")).toHaveLength(6));
  // folded, it comes back when the map can't be trusted
  await click(button("Hide the legend: Wildfires"));
  expect(screen.queryByRole("region", { name: "Wildfires" })).toBeNull();
  up = false;
  const before = asked(FIRES).length;
  await tick(4 * 3_600_000);
  expect(asked(FIRES).length).toBeGreaterThan(before + 10);
  expect(legend()).toContain("May be out of date, updated 4 h ago.");
  expect(map.data("owm-fires-spots")).not.toEqual([]);
  await tick(12 * 3_600_000);
  expect(legend()).toContain("We don't know what is burning");
  expect(map.data("owm-fires-spots")).toEqual([]);
  // (burnt land stays burnt)
  expect(map.data("owm-fires-burnt")).toHaveLength(1);
});

test("a server without the layer: it says that it can't be loaded", async () => {
  let up = false;
  const { map } = await open("/#map=8/40/10", {
    [FIRES]: () => (up ? answer : new Response("", { status: 404 })),
  });
  await waitFor(() => expect(legend()).toContain("Can't be loaded right now."));
  expect(legend()).toContain("call 112");
  up = true;
  await click(button("Try again"));
  await waitFor(() => expect(map.data("owm-fires-spots")).toHaveLength(6));
});
