// @vitest-environment page
import type { WeatherMapResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import fixture from "../../../../packages/shared/src/fixtures/forecast-map.json" with {
  type: "json",
};
import { act, button, click, fill, openApp, screen, tick, waitFor } from "../test/app.tsx";

const API = "/api/places/v1/weather-map";
const NOW = Date.parse("2026-12-25T16:00:00Z");
const hours = [3, 6, 9].map((ahead) => ({
  id: `2026122512-00${ahead}`,
  time: new Date(Date.parse("2026-12-25T12:00:00Z") + ahead * 3600_000).toISOString(),
}));
const answer: WeatherMapResponse = {
  run: "2026-12-25T12:00:00.000Z",
  hours,
  bounds: fixture.bounds as WeatherMapResponse["bounds"],
  colors: {
    temperature: [
      [-30, "#000080"],
      [40, "#800000"],
    ],
    wind: [
      [0, "#ffffff"],
      [30, "#000000"],
    ],
  },
};
const png = (base64: string) => () =>
  new Response(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
const pictures = Object.fromEntries(
  hours.flatMap(({ id }) =>
    (["temperature", "wind", "direction"] as const).map((f) => [
      `${API}/${id}/${f}`,
      png(fixture[f]),
    ]),
  ),
);
const open = (options: Parameters<typeof openApp>[1] = {}) =>
  openApp("/#map=8/49/6", {
    now: NOW,
    ...options,
    routes: { [API]: answer, ...pictures, ...options.routes },
  });
const card = (name: string) => screen.queryByRole("region", { name });
const texts = (map: Awaited<ReturnType<typeof openApp>>["map"]) =>
  map.data("owm-forecast-numbers").map((f) => f.properties.text);

test("temperature: colours under the roads, numbers under the names, and one time for both", async () => {
  const { map } = await open();
  await click(button("Map layers"));
  await click(button("Temperature"));
  await waitFor(() => expect(texts(map).length).toBeGreaterThan(5));
  expect(texts(map)).toContain("8°");
  const picture = () => map.getSource("owm-forecast");
  expect(picture().url).toContain(`${API}/2026122512-003/temperature`);
  expect(picture().attribution).toContain("Deutscher Wetterdienst");
  const ids = map.getStyle().layers.map((l: { id: string }) => l.id);
  const firstRoad = ids.findIndex((id: string) => id.startsWith("roads"));
  expect(ids.indexOf("owm-forecast")).toBeLessThan(firstRoad);
  expect(ids.indexOf("owm-forecast-numbers")).toBe(ids.indexOf("water_waterway_label") - 1);

  // the value in the middle in words, how old the forecast is, and whose
  const text = () => card("Temperature")?.textContent;
  expect(text()).toMatch(/In the middle of the map: \d+ °C/);
  expect(text()).toContain("Computed 4 h ago by the model ICON-EU");
  expect(text()).toContain("Based on data from Deutscher Wetterdienst (CC BY 4.0)");

  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Time of the forecast" });
  await fill(slider, slider.max);
  await waitFor(() => expect(picture().url).toContain("2026122512-009/temperature"));
  expect(slider.getAttribute("aria-valuetext")).toMatch(/Dec 25.*(10|22):00/);
});

test("wind takes the temperature's place, with arrows and the unit of the settings", async () => {
  const { map } = await open({
    stored: { "map-layers": { temperature: true }, distanceUnits: "miles" },
  });
  await waitFor(() => expect(texts(map)).toContain("8°"));
  await click(button("Map layers"));
  await click(button("Wind"));
  expect(button("Temperature").getAttribute("aria-pressed")).toBe("false");
  // 7 m/s: 16 mph
  await waitFor(() => expect(texts(map)).toContain("16"));
  const numbers = map.data("owm-forecast-numbers");
  // to where it blows; none where it is calm
  expect(numbers.some((f) => f.properties.to !== undefined)).toBe(true);
  expect(
    numbers.filter((f) => f.properties.text === "0").every((f) => !("to" in f.properties)),
  ).toBe(true);
  expect(card("Wind")?.textContent).toMatch(/\d+ mph from the [a-z-]+/);

  await click(button("Wind"));
  await waitFor(() => expect(map.getSource("owm-forecast")).toBeUndefined());
  expect(map.getLayer("owm-forecast-numbers")).toBeUndefined();
  expect(card("Wind")).toBeNull();
});

test("plays the hours one after the other, and from the start again", async () => {
  const { map } = await open({ stored: { "map-layers": { wind: true } } });
  const url = () => map.getSource("owm-forecast")?.url ?? "";
  await waitFor(() => expect(url()).toContain("-003/wind"));
  await click(button("Play the forecast"));
  for (const next of ["-006/wind", "-009/wind", "-003/wind"]) {
    await tick(1100);
    await waitFor(() => expect(url()).toContain(next));
  }
  await click(button("Pause the forecast"));
  await tick(3000);
  expect(url()).toContain("-003/wind");
});

test("says when it can't be loaded, is old, or has nothing here", async () => {
  let down = true;
  let listDown = false;
  const { map } = await open({
    stored: { "map-layers": { temperature: true } },
    routes: {
      [API]: () => (listDown ? new Response("", { status: 503 }) : Response.json(answer)),
      [`${API}/2026122512-003/temperature`]: () =>
        down ? new Response("", { status: 503 }) : png(fixture.temperature)(),
    },
  });
  const text = () => card("Temperature")?.textContent;
  await waitFor(() => expect(text()).toContain("Can't be loaded right now."));
  // (offline neither the hours nor their pictures come)
  listDown = true;
  await click(button("Try again"));
  await tick(100);
  await waitFor(() => expect(text()).toContain("Can't be loaded right now."));
  down = listDown = false;
  await click(button("Try again"));
  await waitFor(() => expect(texts(map)).toContain("8°"));
  expect(text()).not.toContain("Can't be loaded");
  await act(async () => void map.jumpTo({ center: [30, 49] }));
  await waitFor(() => expect(text()).toContain("No data for this area"));
  await act(async () => void map.jumpTo({ center: [6, 49] }));
  await tick(12 * 3600_000);
  await waitFor(() => expect(text()).toContain("out of date"));
});
