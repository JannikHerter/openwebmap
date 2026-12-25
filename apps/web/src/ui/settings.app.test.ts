// @vitest-environment page
import { expect, test } from "vitest";
import { MAX_SAVED } from "../place/saved.ts";
import {
  act,
  box,
  button,
  change,
  click,
  fill,
  goBack,
  openApp,
  option,
  screen,
  voice,
  waitFor,
  within,
} from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";

const saved = () => JSON.parse(localStorage.getItem("owm:saved") ?? "[]") as { name: string }[];

/** Picks a GPX file with these waypoints in the import field. */
async function importGpx(points: [name: string, lat: number, lon: number][]) {
  const input = screen.getByLabelText<HTMLInputElement>("Import places (GeoJSON, GPX, KML)");
  const wpt = points.map(
    ([name, lat, lon]) => `<wpt lat="${lat}" lon="${lon}"><name>${name}</name></wpt>`,
  );
  const file = new File([`<gpx>${wpt.join("")}</gpx>`], "from-another-app.gpx");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
}

test("settings offer only offline guidance voices and keep the one chosen", async () => {
  const group = () => within(screen.getByRole("group", { name: "Guidance voice" }));
  const picker = () => group().getByRole<HTMLSelectElement>("combobox");
  const online = voice("Online", "en-US", false);
  const chris = voice("Chris", "en-US");
  const voices = [online, voice("Anna", "de-DE"), chris, voice("Lou", "en-GB")];

  const { speech } = await openApp("/");
  await speech.load([online]);
  await click(button("Settings"));
  expect(group().getByText(/no offline voice for English/)).not.toBeNull();
  expect(group().queryByRole("button", { name: "Test voice" })).toBeNull();
  await speech.load(voices);
  expect([...picker().options].map((o) => o.text)).toEqual([
    "Automatic · Chris",
    "Chris (en-US)",
    "Lou (en-GB)",
  ]);
  await change(picker(), "Lou (en-GB)");
  await click(button("Test voice"));
  expect(speech.said).toEqual(["At the next junction, turn right."]);
  expect(speech.voices).toEqual(["Lou"]);

  const next = await openApp("/", { keepStorage: true });
  await next.speech.load(voices);
  await click(button("Settings"));
  expect(picker().selectedOptions[0]?.text).toBe("Lou (en-GB)");
  await next.speech.load([online, chris]);
  expect(group().getByText(/Using Automatic/)).not.toBeNull();
  await click(button("Test voice"));
  expect(next.speech.voices).toEqual(["Chris"]);
});

test("saved places can be exported and imported as files", async () => {
  await openApp("/", {
    now: "2026-05-04T12:00:00Z",
    stored: { saved: [{ id: "w1", name: "Früh am Dom", lngLat: [6.9578, 50.9405] }] },
  });
  await click(button("Settings"));
  const files = catchDownloads();
  await click(button("Export saved places (GPX)"));
  expect(files.map((f) => f.name)).toEqual(["openwebmap-places-2026-05-04.gpx"]);
  expect(await files[0]?.blob.text()).toContain("<name>Früh am Dom</name>");

  await importGpx([
    ["Amsterdam Centraal", 52.3791, 4.9003],
    ["Früh", 50.9405, 6.9578],
  ]);
  await screen.findByText("2 places imported.");
  expect(saved().map((p) => p.name)).toEqual(["Früh am Dom", "Amsterdam Centraal", "Früh"]);
});

test("a full list imports only the places that fit", async () => {
  await openApp("/", {
    stored: {
      saved: Array.from({ length: MAX_SAVED - 1 }, (_, i) => ({
        id: `n${i}`,
        name: `P${i}`,
        lngLat: [6.95, 50.94],
      })),
    },
  });
  await click(button("Settings"));
  await importGpx([
    ["A", 52.3791, 4.9003],
    ["B", 52.37, 4.9],
    ["C", 52.36, 4.9],
  ]);
  await screen.findByText("1 imported, no room for 2: you can save 3000 places at most.");
  expect(saved()).toHaveLength(MAX_SAVED);
});

test("the settings link to the coverage and legal pages in the language of the app", async () => {
  const links = (name: string) =>
    within(screen.getByRole("navigation", { name }))
      .getAllByRole("link")
      .map((a) => [a.textContent, a.getAttribute("href")]);
  await openApp("/");
  await click(button("Settings"));
  expect(links("About")).toEqual([
    ["What works where", "/coverage"],
    ["Legal notice", "/legal-notice"],
    ["Privacy", "/privacy"],
    ["Source code", "https://github.com/JannikHerter/openwebmap"],
    // written by the build (third-party-licenses.ts; scripts/ci/smoke-gateway.sh checks it's served)
    ["Open-source licences", "/third-party-licenses.txt"],
  ]);
  await openApp("/", { stored: { language: "de" } });
  await click(button("Einstellungen"));
  expect(links("Über").slice(0, 3)).toEqual([
    ["Was funktioniert wo?", "/de/coverage"],
    ["Impressum", "/impressum"],
    ["Datenschutz", "/datenschutz"],
  ]);
});

test("the settings show the date of the map's data, if the server tells it", async () => {
  const region = { countries: ["de"], bounds: [5, 47, 16, 56], roadLimitM: 1_000_000 };
  const about = () => screen.getByRole("navigation", { name: "About" }).textContent;
  await openApp("/", { routes: { "/tiles/region.json": region } });
  await click(button("Settings"));
  expect(about()).not.toContain("Map data");
  await openApp("/", { routes: { "/tiles/region.json": { ...region, version: "20261223" } } });
  await waitFor(() => expect(localStorage.getItem("owm:region")).toContain("2026-12-23"));
  await click(button("Settings"));
  expect(about()).toMatch(/Map data from (23 December|December 23,) 2026/);
});

test("the settings show the Android app's version and link to that exact APK", async () => {
  const url = "https://github.com/example/maps/releases/download/android-v1.2.3/maps.apk";
  await openApp("/", { routes: { "/api/places/v1/android/release": { version: "1.2.3", url } } });
  await click(button("Settings"));
  const link = await screen.findByRole("link", { name: "Download the app (APK)" });
  expect(link.getAttribute("href")).toBe(url);
  within(screen.getByRole("group", { name: "Android app 1.2.3" })).getByText("1.2.3");

  // no release known: the places service sends the browser on
  await openApp("/", {
    routes: { "/api/places/v1/android/release": new Response("", { status: 404 }) },
  });
  await click(button("Settings"));
  const fallback = await screen.findByRole("link", { name: "Download the app (APK)" });
  expect(fallback.getAttribute("href")).toBe("/api/places/v1/android/latest");
});

test("pausing recent places keeps earlier entries and still allows saving", async () => {
  const recent = () => JSON.parse(localStorage.getItem("owm:recent") ?? "[]") as { id: string }[];
  const remember = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Remember recent places" });
  const pick = async (coordinates: string) => {
    await fill(box("Search places and addresses"), coordinates);
    await click(await option(/Coordinates/));
    await screen.findByRole("article");
  };
  await openApp("/");
  await pick("50.941, 6.958");
  const earlier = recent();
  expect(earlier).toHaveLength(1);
  await goBack();
  await click(button("Settings"));
  expect(remember().checked).toBe(true);
  await click(remember());

  await openApp("/", { keepStorage: true });
  await pick("50.936, 6.941");
  await click(button("Save"));
  await screen.findByRole("button", { name: "Saved" });
  expect(recent()).toEqual(earlier);

  await goBack();
  await click(button("Settings"));
  expect(remember().checked).toBe(false);
  await click(remember());
  await pick("50.938, 6.950");
  expect(recent()).toHaveLength(2);
});

test("the parked car shows on the home screen and can be forgotten", async () => {
  const app = await openApp("/", {
    stored: { parking: { lngLat: [6.9578, 50.9405], at: "2026-05-04T12:00:00Z" } },
  });
  const car = () => screen.queryByRole("button", { name: /Parked car/ });
  await click(car());
  await waitFor(() => expect(app.$(".place-card h2")?.textContent).toBe("Parked car"));
  await click(button("Back"));
  await click(button("Forget parking spot"));
  expect(car()).toBeNull();
  expect(JSON.parse(localStorage.getItem("owm:parking") ?? "null")).toBeNull();
});
