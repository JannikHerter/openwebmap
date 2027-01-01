// @vitest-environment page
import type { AirQualityResponse, WarningsResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { act, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { DRIVE, driveRoutes } from "../test/drive.ts";

const DOM = "/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom";
const WARNINGS = "/api/places/v1/warnings";
const ice = {
  id: "w1",
  group: "SLIPPERINESS",
  severity: "severe",
  headline: "Amtliche UNWETTERWARNUNG vor GLATTEIS",
  onset: "2026-12-03T18:00:00Z",
  expires: "2026-12-03T21:00:00Z",
  source: "dwd",
} satisfies WarningsResponse["warnings"][number];
const icy = {
  warnings: [{ ...ice, expires: "2099-01-01T08:00:00Z" }],
} satisfies WarningsResponse;

test.each([
  [{ warnings: [], coverage: ["covered"] }, "No weather warnings reported here."],
  [{ warnings: [], coverage: ["none"] }, "Weather warning data unavailable."],
  [{ warnings: [], coverage: ["old"] }, "Weather warnings may be out of date."],
  [{ warnings: [], coverage: ["areas"] }, "Some weather warnings may be missing."],
  [{ warnings: [] }, "Weather warning data unavailable."],
  [{ warnings: [], coverage: ["covered", "covered"] }, "Weather warning data unavailable."],
  [new Response("", { status: 503 }), "Weather warning data unavailable."],
] as const)("a place with an empty answer shows %s as %s", async (answer, message) => {
  await openApp(DOM, { routes: { [WARNINGS]: answer } });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toBe(message);
});

test("an empty route answer speaks only for the points checked", async () => {
  const answer = { warnings: [], coverage: Array(60).fill("covered") };
  await openApp(DRIVE, { routes: { ...driveRoutes, [WARNINGS]: answer } });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toBe("No weather warnings reported at the points checked.");
});

test("a route keeps the warning and flags a stale sample among fresh ones", async () => {
  const coverage = Array(60).fill("covered");
  coverage[32] = "old";
  await openApp(DRIVE, { routes: { ...driveRoutes, [WARNINGS]: { ...icy, coverage } } });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toContain("Severe weather warning: icy roads");
  expect(card.textContent).toContain("Weather warnings may be out of date.");
});

test("a place card shows the weather warnings there, in the user's language", async () => {
  const { asked } = await openApp(DOM, { routes: { [WARNINGS]: icy } });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toMatch(/Severe weather warning: icy roads · until .*2099/);
  // the publisher's text is German: not in an English app
  expect(card.textContent).not.toContain("GLATTEIS");
  expect(asked(WARNINGS).at(-1)?.searchParams.get("points")).toBe("6.9583,50.9413");
});

test("a route shows the warnings along it, asked for at 60 points and not its whole line", async () => {
  const { asked } = await openApp(DRIVE, { routes: { ...driveRoutes, [WARNINGS]: icy } });
  const along = await screen.findByRole("region", { name: "Weather warnings" });
  expect(along.textContent).toContain("Severe weather warning: icy roads");
  const points = asked(WARNINGS).map((at) => at.searchParams.get("points")?.split(";") ?? []);
  expect(points.at(-1)).toHaveLength(60);
  // from the start to the end of the drive
  expect(points.at(-1)?.[0]).toMatch(/^9\.40\d+,48\.23\d+$/);
  expect(points.at(-1)?.[59]).toMatch(/^9\.21\d+,48\.49\d+$/);
});

const now = "2026-12-03T20:45:00Z";

test("a new warning survives a failed refresh until its cancellation reaches the open place", async () => {
  const clear: WarningsResponse = { warnings: [], coverage: ["covered"] };
  let answer: WarningsResponse | Response = clear;
  const { asked } = await openApp(DOM, { now, routes: { [WARNINGS]: () => answer } });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toBe("No weather warnings reported here.");
  const first = asked(WARNINGS).length;
  answer = { ...clear, warnings: [ice] };
  await tick(4 * 60_000);
  expect(card.isConnected).toBe(true);
  expect(card.textContent).toContain("icy roads");
  answer = new Response("", { status: 503 });
  await tick(4 * 60_000);
  expect(card.textContent).toContain("icy roads");
  expect(card.textContent).toContain("Some weather warnings may be missing.");
  answer = clear;
  await tick(4 * 60_000);
  expect(card.textContent).toBe("No weather warnings reported here.");
  expect(asked(WARNINGS)).toHaveLength(first + 3);
});

test("a route catches up once on return, without polling a hidden tab or routing again", async () => {
  const answer: WarningsResponse = { warnings: [ice], coverage: Array(60).fill("covered") };
  const { asked } = await openApp(DRIVE, {
    now,
    routes: { ...driveRoutes, [WARNINGS]: () => answer },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toContain("icy roads");
  const first = asked(WARNINGS);
  const routes = asked("/api/route/route").length;
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (visible: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!visible);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await show(false);
  answer.warnings = [{ ...ice, id: "w2", group: "WIND", expires: "2026-12-03T22:00:00Z" }];
  await tick(18 * 60_000);
  expect(asked(WARNINGS)).toHaveLength(first.length);
  await show(true);
  expect(card.isConnected).toBe(true);
  expect(card.textContent).toContain("strong winds");
  expect(card.textContent).not.toContain("icy roads");
  await show(false);
  await show(true);
  expect(asked(WARNINGS)).toHaveLength(first.length + 1);
  expect(asked(WARNINGS).at(-1)?.href).toBe(first.at(-1)?.href);
  expect(asked("/api/route/route")).toHaveLength(routes);
});

test("a warning expires between refreshes without asking the server again", async () => {
  const ending = { ...ice, expires: "2026-12-03T20:47:00Z" };
  const rain = { ...ice, id: "w2", group: "RAIN" };
  const { asked } = await openApp(DOM, {
    now,
    routes: { [WARNINGS]: { warnings: [ending, rain] } },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toContain("icy roads");
  const first = asked(WARNINGS).length;
  await tick(2 * 60_000);
  expect(card.textContent).not.toContain("icy roads");
  expect(card.textContent).toContain("heavy rain");
  expect(asked(WARNINGS)).toHaveLength(first);
});

/** A warning of MeteoSwiss through MeteoAlarm, with markup in a text. */
const meteoalarm = {
  id: "meteoalarm:x:0",
  group: "SNOW_ICE",
  severity: "moderate",
  headline: "Strassenglättegefahr",
  lang: "de",
  translations: {
    en: {
      headline: "Danger of road icing",
      description: "- <b>slippery</b> icy roads",
      instruction: "Stay informed.",
    },
  },
  expires: "2099-01-01T08:00:00Z",
  source: "meteoalarm",
  issuer: "MeteoSwiss",
  issued: "2098-12-31T11:31:33Z",
} satisfies WarningsResponse["warnings"][number];

test("a warning from MeteoAlarm names its service, time of issue, link and disclaimer", async () => {
  const { asked } = await openApp("/?place=7.447,46.948&name=Bern", {
    routes: { [WARNINGS]: { warnings: [meteoalarm] } satisfies WarningsResponse },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(asked(WARNINGS).at(-1)?.searchParams.get("sources")).toContain("meteoalarm");
  // both without opening it
  const row = card.querySelector("summary");
  expect(row?.textContent).toMatch(
    /Weather warning: snow or ice · until .*MeteoSwiss, issued .*20/,
  );
  expect(card.textContent).toContain("Danger of road icing");
  // the feed's texts are text
  expect(card.textContent).toContain("- <b>slippery</b> icy roads");
  expect(card.textContent).toContain("Stay informed.");
  expect(card.textContent).toContain("Source: EUMETNET – MeteoAlarm");
  expect(card.textContent).toContain(
    "Time delays between this website and the www.meteoalarm.org website are possible.",
  );
  const links = [...card.querySelectorAll("a")].map((a) => [a.textContent, a.href]);
  expect(links).toEqual([
    ["CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
    ["www.meteoalarm.org", "https://meteoalarm.org/en/live/"],
    ["www.meteoalarm.org", "https://meteoalarm.org/en/live/"],
  ]);
});

test("a warning with an outline from OSM says so, with the area in the service's words", async () => {
  const poznan = { ...meteoalarm, issuer: "IMGW-PIB", osmArea: "powiat <b>poznański</b>" };
  await openApp("/?place=17.08,52.41&name=Swarz%C4%99dz", {
    routes: { [WARNINGS]: { warnings: [poznan] } satisfies WarningsResponse },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toContain(
    "Area in the warning: powiat <b>poznański</b>. Outline from OpenStreetMap.",
  );
  expect(card.textContent).not.toContain("Not all areas");
});

test("a warning of which only some areas have an outline says that it holds for all", async () => {
  const cahul = { ...meteoalarm, osmArea: "Cahul, Comrat", areasMissing: true } as const;
  await openApp("/?place=28.19,45.91&name=Cahul", {
    routes: { [WARNINGS]: { warnings: [cahul] } satisfies WarningsResponse },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(card.textContent).toContain(
    "Cahul, Comrat. Outline from OpenStreetMap. The warning also holds for areas that are not on the map.",
  );
});

test("the notes about a warning's areas stand alone", async () => {
  const unnamed = { ...meteoalarm, id: "meteoalarm:a:0", osmArea: "" };
  const polygon = { ...meteoalarm, id: "meteoalarm:b:0", areasMissing: true } as const;
  await openApp("/?place=17.08,52.41&name=Swarz%C4%99dz", {
    routes: { [WARNINGS]: { warnings: [unnamed, polygon] } satisfies WarningsResponse },
  });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  const [first, second] = [...card.querySelectorAll("details")].map((d) => d.textContent);
  expect(first).toContain("Outline from OpenStreetMap.");
  expect(first).not.toMatch(/Area in the warning|also holds for areas/);
  expect(second).toContain("The warning also holds for areas that are not on the map");
  expect(second).not.toContain("OpenStreetMap");
});

test("a MeteoAlarm warning without the UI's language or English shows its own text", async () => {
  const { translations: _, ...only } = meteoalarm;
  await openApp("/?place=7.447,46.948&name=Bern", {
    routes: { [WARNINGS]: { warnings: [only] } satisfies WarningsResponse },
  });
  const text = await screen.findByText("Strassenglättegefahr");
  expect(text.parentElement?.lang).toBe("de");
});

test("a place card shows the air quality at the nearest station, credited", async () => {
  const { $ } = await openApp(DOM, {
    now: "2026-11-24T15:00:00Z",
    routes: {
      "/api/places/v1/air": {
        air: {
          index: 1,
          measuredAt: "2026-11-24T14:00:00.000Z",
          station: "Köln Turiner Straße",
          distanceM: 665,
          components: [{ code: "NO2", value: 21, unit: "µg/m³" }],
          source: "Umweltbundesamt",
          license: "dl-de/by-2-0",
        },
      } satisfies AirQualityResponse,
    },
  });
  await waitFor(() => expect($(".air-quality")?.textContent).toContain("Air quality: Good"));
  expect($(".air-quality")?.textContent).toContain("NO2 21 µg/m³");
  expect($(".air-quality")?.textContent).toMatch(/Köln Turiner Straße.*650 m/);
  expect(screen.getByRole("link", { name: "dl-de/by-2-0" }).getAttribute("href")).toBe(
    "https://www.govdata.de/dl-de/by-2-0",
  );
});

test("the new warning sources keep their own credits, original text and licence links", async () => {
  const warnings = [
    { ...meteoalarm, source: "fmi", group: "ROAD", issuer: "Finnish Meteorological Institute" },
    { ...meteoalarm, id: "hr", source: "dhmz", issuer: "DHMZ" },
    {
      ...meteoalarm,
      id: "es",
      source: "aemet",
      issuer: "Fuente: AEMET",
      lang: "es",
      headline: "Costeros",
      translations: {},
    },
  ] satisfies WarningsResponse["warnings"];
  const { asked } = await openApp(DOM, { routes: { [WARNINGS]: { warnings } } });
  const card = await screen.findByRole("region", { name: "Weather warnings" });
  expect(asked(WARNINGS).at(-1)?.searchParams.get("sources")?.split(",")).toEqual(
    expect.arrayContaining(["aemet", "fmi", "dhmz", "anm"]),
  );
  expect(card.textContent).toContain("hazardous driving conditions");
  expect(card.textContent).toContain("Costeros");
  expect(card.textContent).toContain("Sea areas adapted from DHMZ");
  const links = [...card.querySelectorAll("a")].map((a) => a.href);
  expect(links).toEqual(
    expect.arrayContaining([
      "https://www.aemet.es/es/nota_legal",
      "https://alerts.fmi.fi/cap/feed/atom_fi-FI.xml",
      "https://data.gov.hr/otvorena-dozvola",
      "https://meteo.hr/upozorenja/Croatia_Sea_Regions.tar",
    ]),
  );
});
