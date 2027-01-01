// @vitest-environment page
import type {
  AirQualityResponse,
  AirSensor,
  AirStation,
  AirStationsResponse,
} from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { formatDateTimeAt, formatTime, formatTimeAt } from "../lib/format.ts";
import { act, button, click, openApp, press, screen, tick, waitFor } from "../test/app.tsx";

const station = (
  id: string,
  name: string,
  lon: number,
  lat: number,
  index: number,
): AirStation => ({
  ...{ id, name, lon, lat, index },
  measuredAt: new Date(Date.now() - 3600_000).toISOString(),
  components: [{ code: "NO2", value: 61, unit: "µg/m³" }],
  source: "Umweltbundesamt",
  license: "dl-de/by-2-0",
});

const airPath = "/api/places/v1/air";
const dom = "/?place=6.95830,50.94130&name=Kölner+Dom";
const cologne = {
  index: 1,
  measuredAt: "2026-12-29T09:00:00.000Z",
  station: "Köln Turiner Straße",
  distanceM: 669,
  components: [{ code: "NO2", unit: "µg/m³", value: 22 }],
  source: "Umweltbundesamt",
  license: "dl-de/by-2-0",
};

async function openCard(now = "2026-12-29T11:00:15Z", air = cologne) {
  let reply: AirQualityResponse | Response = { air };
  const { $, asked } = await openApp(dom, {
    now,
    routes: { [airPath]: () => reply },
  });
  const summary = () => $(".air-quality:not(.sun-outside) summary");
  await waitFor(() => expect(summary()?.textContent).toContain("Air quality: Good"));
  const initial = asked(airPath).length;
  return {
    $,
    summary,
    refreshes: () => asked(airPath).length - initial,
    answer: (next: typeof reply) => {
      reply = next;
    },
    layerRequests: () => asked(`${airPath}/stations`),
  };
}

test("the open card follows the station without the map layer and stops when closed", async () => {
  const { $, summary, refreshes, answer, layerRequests } = await openCard();
  await click(summary());
  expect($(".air-quality")?.textContent).toContain("NO2 22");
  answer({
    air: {
      ...cologne,
      index: 2,
      measuredAt: "2026-12-29T10:00:00Z",
      components: [{ code: "NO2", value: 49, unit: "µg/m³" }],
    },
  });
  await tick(14 * 60_000);
  expect(refreshes()).toBe(0);
  await tick(2 * 60_000);
  expect(summary()?.textContent).toContain("Air quality: Moderate");
  expect($(".air-quality[open]")?.textContent).toContain("NO2 49");
  expect(refreshes()).toBe(1);
  answer(new Response("", { status: 503 }));
  await tick(15 * 60_000);
  expect(summary()?.textContent).toContain("Air quality: Moderate");
  answer({});
  await tick(15 * 60_000);
  expect(summary()).toBeNull();
  await press("Escape");
  await tick(16 * 60_000);
  expect(refreshes()).toBe(3);
  expect(layerRequests()).toHaveLength(0);
});

test("returning to the same place after a night away retires yesterday's reading", async () => {
  const { summary, refreshes, answer } = await openCard();
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (visible: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!visible);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await show(false);
  await tick(16 * 60_000);
  expect(refreshes()).toBe(0);
  vi.setSystemTime(new Date("2026-12-30T08:30:00Z"));
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await show(true);
  expect(summary()).toBeNull();
  expect(refreshes()).toBe(0);
  answer({ air: { ...cologne, measuredAt: "2026-12-30T07:00:00Z" } });
  online.mockReturnValue(true);
  await act(async () => void window.dispatchEvent(new Event("online")));
  expect(summary()?.textContent).toContain("Air quality: Good");
  await show(false);
  await show(true);
  expect(refreshes()).toBe(1);
});

test("an hour measured before midnight has a date and expires even while cached", async () => {
  const air = { ...cologne, measuredAt: "2026-12-29T20:00:00Z" };
  const { summary, refreshes } = await openCard("2026-12-29T23:57:00Z", air);
  expect(summary()?.textContent).toContain(formatDateTimeAt(air.measuredAt, "Europe/Berlin"));
  await tick(4 * 60_000);
  expect(summary()).toBeNull();
  expect(refreshes()).toBe(0);
  await tick(12 * 60_000);
  expect(refreshes()).toBe(1);
  expect(summary()).toBeNull();
});

test("air quality layer: a dot per station, a legend, and what was measured on click", async () => {
  const { map, $ } = await openApp("/#map=12/50.9413/6.9583", {
    routes: {
      "/api/places/v1/air/stations": {
        stations: [
          station("uba:1", "Köln Turiner Straße", 6.9583, 50.9413, 2),
          station("uba:2", "Köln-Chorweiler", 6.8869, 51.0193, 0),
        ],
      } satisfies AirStationsResponse,
    },
  });
  await click(button("Map layers"));
  await click(button("Air quality"));
  await waitFor(() => expect(map.data("owm-air")).toHaveLength(2));
  expect(map.getLayer("owm-air-stations")).toMatchObject({ type: "circle", source: "owm-air" });
  const legend = screen.getByRole("region", { name: "Air quality" }).textContent;
  expect(legend).toContain("Very good");
  expect(legend).toContain("Very poor");
  expect(legend).toContain("Nothing is estimated between them");
  const credit = map.getSource("owm-air").attribution;
  expect(credit).toContain("IRCEL-CELINE");
  expect(credit).toContain('href="https://www.govdata.de/dl-de/by-2-0"');

  await press("Escape"); // the layer picker
  // a click on a dot, as the app put it on the map
  const dot = map.data("owm-air").find((f) => f.properties.index === 2);
  map.features = [{ ...dot, layer: { id: "owm-air-stations" } }];
  await act(async () => map.pointer("click", [6.9583, 50.9413]));
  const popup = $(".air-popup");
  expect(popup?.textContent).toContain("Air quality: Moderate");
  expect(popup?.textContent).toContain("Köln Turiner Straße");
  expect(popup?.textContent).toContain("NO2 61 µg/m³");
  expect(popup?.textContent).toContain("Umweltbundesamt");
  // the licence's name links to its text, as CC BY and Datenlizenz Deutschland ask
  expect(popup?.querySelector("a")?.href).toBe("https://www.govdata.de/dl-de/by-2-0");
  // the click is the station's, not a dropped pin
  expect(location.search).toBe("");
  expect($(".place-card")).toBeNull();

  await click(button("Map layers"));
  await click(button("Air quality"));
  await waitFor(() => expect(map.getSource("owm-air")).toBeUndefined());
  expect(map.getLayer("owm-air-stations")).toBeUndefined();
  expect(screen.queryByRole("region", { name: "Air quality" })).toBeNull();
  expect($(".air-popup")).toBeNull();
});

test("the open station follows its dot when the tab wakes and when a refresh fails", async () => {
  const first = {
    ...station("uba:1", "Köln Turiner Straße", 6.9583, 50.9413, 2),
    measuredAt: "2026-12-29T10:00:00Z",
  };
  let reply: AirStationsResponse | Response = { stations: [first] };
  const { map, $ } = await openApp("/#map=12/50.9413/6.9583", {
    now: "2026-12-29T11:00:15Z",
    stored: { "map-layers": { air: true } },
    routes: { [`${airPath}/stations`]: () => reply },
  });
  await waitFor(() => expect(map.data("owm-air")).toHaveLength(1));
  map.features = [{ ...map.data("owm-air")[0], layer: { id: "owm-air-stations" } }];
  await act(async () => map.pointer("click", [first.lon, first.lat]));
  expect($(".air-popup")?.textContent).toContain("Air quality: Moderate");
  expect(document.activeElement).toBe($(".air-popup a"));

  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  vi.setSystemTime(new Date("2026-12-29T12:05:15Z"));
  const next = {
    ...first,
    measuredAt: "2026-12-29T11:00:00Z",
    index: 4,
    components: [{ code: "NO2", value: 118, unit: "µg/m³" }],
  };
  reply = { stations: [next] };
  hidden.mockReturnValue(false);
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  expect(map.data("owm-air")[0].properties.index).toBe(4);
  expect($(".air-popup")?.textContent).toContain("Air quality: Very poor");
  expect($(".air-popup")?.textContent).toContain("NO2 118");
  expect(document.activeElement).toBe($(".air-popup a"));

  await act(async () => button("Map layers").focus());
  // The minute timer started before the wake. Let the first tick past 15 minutes run.
  await tick(16 * 60_000);
  expect(document.activeElement).toBe(button("Map layers"));

  reply = new Response("", { status: 503 });
  await tick(15 * 60_000);
  expect($(".air-popup")?.textContent).toContain("NO2 118");
  reply = { stations: [] };
  await tick(15 * 60_000);
  expect(map.data("owm-air")).toHaveLength(0);
  expect($(".air-popup")).toBeNull();
});

test("EEA measurements are provisional and credit both publishers on the card and the map", async () => {
  const eea = {
    ...station("eea:LU0102A", "Esch/Alzette", 5.97694, 49.50504, 1),
    source: "EEA",
    license: "CC BY 4.0",
    provisional: true,
  };
  const { map, $, asked } = await openApp("/?place=5.97694,49.50504&name=Esch", {
    routes: {
      "/api/places/v1/air": { air: { ...eea, station: eea.name, distanceM: 0 } },
      "/api/places/v1/air/stations": { stations: [eea] },
    },
  });
  await waitFor(() => expect($(".air-quality summary")?.textContent).toContain("Provisional"));
  expect(asked("/api/places/v1/air")[0]?.searchParams.get("eea")).toBe("1");
  expect($(".air-quality")?.textContent).toContain("European Environment Agency");
  expect($(".air-quality")?.textContent).not.toContain("Umweltbundesamt");
  await press("Escape");
  await click(button("Map layers"));
  await click(button("Air quality"));
  await waitFor(() => expect(map.data("owm-air")).toHaveLength(1));
  expect(asked("/api/places/v1/air/stations")[0]?.searchParams.get("eea")).toBe("1");
  expect(map.getSource("owm-air").attribution).toContain("European Commission");
  await press("Escape");
  map.features = [{ ...map.data("owm-air")[0], layer: { id: "owm-air-stations" } }];
  await act(async () => map.pointer("click", [eea.lon, eea.lat]));
  expect($(".air-popup")?.textContent).toContain("Provisional");
  expect($(".air-popup")?.textContent).toContain("European Commission");
  expect($(".air-popup a")?.getAttribute("href")).toContain("creativecommons.org/licenses/by/4.0");
});

test("a national reading links the publisher and licence, and the map links the full credits", async () => {
  const air = {
    ...station("air-no:NO0059A", "Danmarks plass", 5.34, 60.37, 0),
    station: "Danmarks plass",
    distanceM: 10,
    source: "Miljødirektoratet",
    license: "NLOD 2.0",
    provisional: true,
  };
  const uk = {
    ...station("air-gb:Belfast Centre", "Belfast Centre", -5.93, 54.6, 1),
    source:
      "© Crown 2026 copyright Defra via uk-air.defra.gov.uk, licenced under the Open Government Licence (OGL)",
    license: "OGL 3.0",
    provisional: true,
  };
  const { map, $, asked } = await openApp("/?place=5.34,60.37&name=Bergen", {
    routes: {
      "/api/places/v1/air": { air },
      "/api/places/v1/air/stations": { stations: [air, uk] },
    },
  });
  await waitFor(() => expect($(".air-quality")?.textContent).toContain("Miljødirektoratet"));
  expect(asked("/api/places/v1/air")[0]?.searchParams.get("national")).toBe("1");
  expect($(".air-quality")?.textContent).toContain("OpenWebMap rounds");
  expect($(".air-quality a")?.getAttribute("href")).toContain(
    "api-luftmalinger.miljodirektoratet.no",
  );
  expect($(".air-quality a:last-child")?.getAttribute("href")).toBe(
    "https://data.norge.no/nlod/en/2.0",
  );
  await press("Escape");
  await click(button("Map layers"));
  await click(button("Air quality"));
  await waitFor(() => expect(map.data("owm-air")).toHaveLength(2));
  expect(asked("/api/places/v1/air/stations")[0]?.searchParams.get("national")).toBe("1");
  expect(map.getSource("owm-air").attribution).toContain("/legal-notice#air");
  await press("Escape");
  map.features = [{ ...map.data("owm-air")[1], layer: { id: "owm-air-stations" } }];
  await act(async () => map.pointer("click", [uk.lon, uk.lat]));
  expect($(".air-popup")?.textContent).toContain(uk.source);
  expect($(".air-popup a")?.getAttribute("href")).toBe(
    "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
  );
});

test.each([false, true])(
  "latest visible air reading across the Channel (readings tied: %s)",
  async (tied) => {
    vi.stubEnv("TZ", "Europe/Berlin");
    const measuredAt = "2026-12-30T10:00:00.000Z";
    const london = { ...station("gb", "London Bloomsbury", -0.125, 51.522, 1), measuredAt };
    const { map, $ } = await openApp("/#map=7/51/0.8", {
      now: "2026-12-30T11:00:00Z",
      routes: {
        "/api/places/v1/air/stations": {
          stations: [
            {
              ...station("fr", "Calais", 1.86, 50.95, 0),
              measuredAt: tied ? measuredAt : "2026-12-30T09:00:00.000Z",
            },
            london,
            // Newer, but outside the view.
            { ...station("de", "Köln", 6.96, 50.94, 2), measuredAt: "2026-12-30T11:00:00.000Z" },
          ],
        },
      },
    });
    await click(button("Map layers"));
    await click(button("Air quality"));
    await waitFor(() => expect(map.data("owm-air")).toHaveLength(3));
    await press("Escape");
    map.features = [{ ...map.data("owm-air")[1], layer: { id: "owm-air-stations" } }];
    await act(async () => map.pointer("click", [london.lon, london.lat]));
    const at = Date.parse(measuredAt);
    const clock = formatTimeAt(at, "Europe/London");
    expect($(".air-popup")?.textContent).toContain(`Measured ${clock}`);
    const latest = tied ? `${formatTime(at)} your time` : clock;
    expect($(".air-legend")?.textContent).toContain(`Latest reading ${latest}`);
  },
);

test("an indicative PM2.5 sensor has its own key, hourly value and contributor, never an index", async () => {
  const sensor: AirSensor = {
    id: "airgradient:42",
    monitorId: 42,
    name: "Test monitor",
    lon: 43.85, // Gyumri, where the time-zone grid alone guesses the wrong clock
    lat: 40.79,
    measuredAt: new Date().toISOString(),
    source: "AirGradient",
    license: "CC BY-SA 4.0",
    contributor: "<img src=x>",
    components: [{ code: "PM2.5", value: 12.8, unit: "µg/m³" }],
  };
  let reply: AirStationsResponse | Response = { stations: [], sensors: [sensor] };
  const { map, $, asked } = await openApp("/#map=12/40.79/43.85", {
    now: sensor.measuredAt,
    routes: { "/api/places/v1/air/stations": () => reply },
  });
  await click(button("Map layers"));
  await click(button("Air quality"));
  await waitFor(() => expect(map.data("owm-air")).toHaveLength(1));
  expect(asked("/api/places/v1/air/stations")[0]?.searchParams.get("sensors")).toBe("1");
  const dot = map.data("owm-air")[0];
  expect(dot.properties).not.toHaveProperty("index");
  expect(dot.properties.color).toBe("#805ad5");
  const legend = screen.getByRole("region", { name: "Air quality" });
  expect(legend.textContent).toContain("Indicative PM2.5 sensor");
  expect(legend.textContent).not.toContain("Very good");
  await press("Escape");
  map.features = [{ ...dot, layer: { id: "owm-air-stations" } }];
  await act(async () => map.pointer("click", [sensor.lon, sensor.lat]));
  const popup = $(".air-popup");
  for (const label of [
    "Indicative PM2.5 sensor",
    "Hour ending",
    "PM2.5 12.8 µg/m³",
    "AirGradient",
    "<img src=x>",
    "Filtered by OpenWebMap",
  ])
    expect(popup?.textContent).toContain(label);
  const clock = formatTimeAt(Date.parse(sensor.measuredAt), "Asia/Yerevan");
  expect(popup?.textContent).toContain(`Hour ending at ${clock}`);
  expect(legend.textContent).toContain(`Latest reading ${clock}`);
  expect(popup?.querySelector("img")).toBeNull();
  expect(popup?.querySelector("a")?.href).toBe("https://www.airgradient.com/map/locations/42");
  expect(popup?.querySelector("a[rel~=license]")?.getAttribute("href")).toBe(
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  expect(popup?.textContent).not.toContain("calculates the index");

  reply = new Response("", { status: 503 });
  await tick(15 * 60_000);
  expect(map.data("owm-air")).toHaveLength(0);
  expect($(".air-popup")).toBeNull();
  // A click can still arrive from the old map tiles while the dots redraw.
  await act(async () => map.pointer("click", [sensor.lon, sensor.lat]));
  expect($(".air-popup")).toBeNull();
});
