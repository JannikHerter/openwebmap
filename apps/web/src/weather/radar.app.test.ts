// @vitest-environment page
import type { RadarFramesResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { act, button, click, fill, openApp, screen, tick, waitFor } from "../test/app.tsx";

const START = Date.parse("2026-11-24T15:00:00Z");
const FRAMES = "/api/places/v1/radar/frames";

/** `count` frames a quarter of an hour apart, the fifth (or the last) is now. */
function radar(count: number): RadarFramesResponse {
  const now = Math.min(4, count - 1);
  const frames = Array.from({ length: count }, (_, i) => {
    const time = new Date(START + (i - now) * 15 * 60_000).toISOString();
    return { id: time.slice(0, 16).replace(/[-:T]/g, ""), time, forecast: i > now };
  });
  return {
    frames,
    now: "202611241500",
    minZoom: 4,
    maxZoom: 10,
    bounds: [1.5, 45.5, 18.5, 56],
  };
}
const API = "http://localhost:5173/api/places/v1/radar";
/** The image of a frame, naming the products it credits: they're drawn in only then. */
const image = (id: string) => `${API}/${id}/image?sources=meteoswiss,geosphere,opera`;
/** A forecast's: another address, as the same frame is measured later. */
const forecast = (id: string) => image(id).replace("?", "?forecast=1&");

test("rain radar shows one DWD image per frame with a time slider", async () => {
  const app = await openApp("/#map=8/51.0/7.0", {
    now: START,
    routes: { [FRAMES]: radar(13) },
  });
  const source = () => app.map.getSource("owm-radar");
  const time = () => app.$(".radar-time")?.textContent;
  await click(button("Map layers"));
  await click(button("Rain radar"));
  await waitFor(() => expect(app.map.getLayer("owm-radar")).toBeDefined());
  expect(source()).toMatchObject({
    type: "image",
    url: image("202611241500"),
    coordinates: [
      [1.5, 56],
      [18.5, 56],
      [18.5, 45.5],
      [1.5, 45.5],
    ],
  });
  // Switzerland's and Austria's products are drawn into the frames: credited with DWD
  const credit = document.createElement("div");
  credit.innerHTML = source().attribution;
  expect(credit.textContent).toContain(
    "Deutscher Wetterdienst (CC BY 4.0), MeteoSwiss (CC BY 4.0), GeoSphere Austria (CC BY 4.0), EUMETNET OPERA (CC BY 4.0)",
  );
  expect(credit.querySelector("a")?.href).toBe("https://creativecommons.org/licenses/by/4.0/");

  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Radar time" });
  expect(time()).toContain("Now");
  await fill(slider, slider.max);
  expect(time()).toContain("forecast");
  await waitFor(() => expect(source().url).toBe(forecast("202611241700")));
  // a server without the rest of Europe: no image around, and no word about where the forecast is
  expect(app.map.getSource("owm-radar-around")).toBeUndefined();
  expect(time()).toBe(slider.getAttribute("aria-valuetext"));
  await fill(slider, "4");
  expect(time()).toContain("Now");
  await waitFor(() => expect(source().url).toBe(image("202611241500")));
  await click(button("Rain radar"));
  await waitFor(() => expect(source()).toBeUndefined());
  expect(app.map.getLayer("owm-radar")).toBeUndefined();
  expect(screen.queryByRole("slider", { name: "Radar time" })).toBeNull();
});

test("rain radar shows the rest of Europe around DWD's image, and says where the forecast is", async () => {
  const around: [number, number, number, number] = [-12.2, 36.5, 31.9, 64.4];
  const app = await openApp("/#map=5/48.0/2.0", {
    routes: { [FRAMES]: { ...radar(13), around: { bounds: around } } },
  });
  const url = () => app.map.getSource("owm-radar-around")?.url;
  await click(button("Map layers"));
  await click(button("Rain radar"));
  await waitFor(() => expect(url()).toBe(`${API}/202611241500/around?sources=opera,dpc`));
  const credit = document.createElement("div");
  credit.innerHTML = app.map.getSource("owm-radar").attribution;
  expect(credit.textContent).toContain(
    "OPERA + Radar-DPC (reprojected and recoloured, CC BY-SA 4.0)",
  );
  expect(
    credit.querySelector("a[href='https://creativecommons.org/licenses/by-sa/4.0/']"),
  ).toBeTruthy();
  expect(app.map.getSource("owm-radar-around").coordinates[0]).toEqual([-12.2, 64.4]);
  // both under the labels, and its pixels end where DWD's image starts
  const ids = app.map.getStyle().layers.map((l: { id: string }) => l.id);
  expect(ids.indexOf("owm-radar")).toBe(ids.indexOf("owm-radar-around") + 1);
  expect(app.map.getLayer("owm-radar-around").paint["raster-resampling"]).toBe("nearest");

  // nobody forecasts there: one grey image around all forecast frames, and the time says so
  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Radar time" });
  expect(app.$(".radar-time")?.textContent).not.toContain("central Europe");
  await fill(slider, slider.max);
  await waitFor(() => expect(url()).toBe(`${API}/forecast/around?sources=opera`));
  expect(app.map.getSource("owm-radar").url).toBe(forecast("202611241700"));
  expect(app.$(".radar-time")?.textContent).toContain("central Europe only");
  expect(slider.getAttribute("aria-valuetext")).toContain("forecast, central Europe only");

  await click(button("Rain radar"));
  await waitFor(() => expect(url()).toBeUndefined());
  expect(app.map.getLayer("owm-radar-around")).toBeUndefined();
});

test("panning changes the clock on the radar slider without changing the selected image", async () => {
  const app = await openApp("/#map=8/51.5/-0.12", {
    now: START,
    timeZone: "Europe/Berlin",
    stored: { "map-layers": { radar: true } },
    routes: { [FRAMES]: { ...radar(13), around: { bounds: [-12.2, 36.5, 31.9, 64.4] } } },
  });
  const time = () => app.$(".radar-time")?.textContent;
  await waitFor(() => expect(time()).toBe("Now · 3:00 PM local time"));
  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Radar time" });
  await fill(slider, "3");
  expect(time()).toBe("2:45 PM local time");
  await act(async () => void app.map.jumpTo({ center: [24.94, 60.17] }));
  await tick(1000);
  expect(time()).toBe("4:45 PM local time");
  expect(slider.getAttribute("aria-valuetext")).toBe(time());
  expect(app.map.getSource("owm-radar-around").url).toContain("/202611241445/around");
  await act(async () => void app.map.jumpTo({ center: [13.4, 52.52] }));
  await tick(1000);
  expect(time()).toBe("3:45 PM");
});

test("rain radar says when its newest image is old, and where it has none", async () => {
  const app = await openApp("/#map=8/51.0/7.0", {
    now: START + 60 * 60_000,
    routes: { [FRAMES]: radar(5) },
  });
  await click(button("Map layers"));
  await click(button("Rain radar"));
  await waitFor(() =>
    expect(app.$(".radar-time")?.textContent).toContain("out of date, updated 1 h ago"),
  );
  // Madrid is outside the images, and the whole of Europe is too far out for them
  const card = () => screen.queryByRole("region", { name: "Rain radar" })?.textContent;
  await act(async () => void app.map.jumpTo({ center: [-3.7, 40.4] }));
  await waitFor(() => expect(card()).toContain("No data for this area"));
  await act(async () => void app.map.jumpTo({ center: [7, 51], zoom: 3 }));
  await waitFor(() => expect(card()).toContain("Zoom in to see this layer"));
});

test("rain radar asks again for a frame that loaded slowly", async () => {
  // the server gives the Swiss and Austrian data 6 s, then answers with DWD's image alone and
  // draws them in afterwards: a slow first answer is asked for again after 15 and 60 s (any
  // frame in the radar's first minute is too; radar-again.test.ts tells the two rules apart)
  const app = await openApp("/#map=8/51.0/7.0", {
    now: START,
    routes: { [FRAMES]: radar(1) },
  });
  let loaded = false;
  app.map.isSourceLoaded = () => loaded;
  await click(button("Map layers"));
  await click(button("Rain radar"));
  const url = () => app.map.getSource("owm-radar")?.url;
  const first = image("202611241500");
  await waitFor(() => expect(url()).toBe(first));
  // nothing to draw in yet: no second request while the first is on its way
  await tick(16_000);
  expect(url()).toBe(first);
  loaded = true;
  await act(async () => void app.map.fire("sourcedata", { sourceId: "owm-radar" }));
  await tick(14_000);
  expect(url()).toBe(first);
  await tick(1_500);
  expect(url()).toBe(`${first}&again=1`);
  await tick(43_000);
  expect(url()).toBe(`${first}&again=1`);
  await tick(2_000);
  expect(url()).toBe(`${first}&again=2`);
});
