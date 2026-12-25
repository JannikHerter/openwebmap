// @vitest-environment page
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import {
  type App,
  type AppOptions,
  act,
  button,
  click,
  goBack,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { bodyOf, driveRoutes, recorded } from "../test/drive.ts";

const fixture = (name: string) =>
  new File([readFileSync(`${import.meta.dirname}/../importer/fixtures/${name}`)], basename(name));
const recording = () => fixture("drawings/recording.gpx");
const RIDGE = "Ridge & valley <img src=x onerror=alert(1)>";
const TRACE = "/api/route/trace_route";

/** Our terrain: these tiles were asked for; `down` = the server can't be reached. */
const terrain = { asked: [] as string[], down: false };
const tile = new Uint8Array(
  readFileSync(
    `${import.meta.dirname}/../../../../packages/shared/src/terrain/fixtures/webp/terrain-m4.webp`,
  ),
);
beforeEach(() => {
  Object.assign(terrain, { asked: [], down: false });
  vi.doMock("../map/pmtiles.ts", async (original) => ({
    ...(await original<object>()),
    pmtilesTile: async ({ url }: { url: string }) => {
      terrain.asked.push(url);
      if (terrain.down) throw new Error("offline");
      return { data: tile };
    },
  }));
});

/** Drops files on the page, as from the computer's file manager. */
const drop = (...files: File[]) =>
  act(async () => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { types: ["Files"], files } });
    window.dispatchEvent(event);
  });
async function openWith(file: File, options: AppOptions = {}, url = "/") {
  const app = await openApp(url, options);
  await drop(file);
  return app;
}
const panel = (name: string) => screen.findByRole("region", { name });
const drawn = ({ map }: App) => map.getSource("owm-file")?.data.features ?? [];
const lines = (app: App) =>
  drawn(app).filter((f: { geometry: { type: string } }) => f.geometry.type === "LineString");
const saved = () => JSON.parse(localStorage.getItem("owm:saved") ?? "[]") as { name: string }[];

test("a recording is drawn as it is, with length, climb and heights, and nothing is saved", async () => {
  const app = await openWith(recording());
  const shown = await panel("recording");
  expect(shown.textContent).toContain("2 tracks · 1 place");
  // two segments: two lines, and none across the gap
  expect(
    lines(app).map((f: { geometry: { coordinates: unknown[] } }) => f.geometry.coordinates),
  ).toEqual([
    [
      [6.5, 50.5],
      [6.501, 50.501],
      [6.502, 50.502],
    ],
    [
      [6.51, 50.51],
      [6.511, 50.511],
    ],
  ]);
  expect(app.map.moves.at(-2)).toMatchObject({
    kind: "fitBounds",
    options: { bounds: [6.5, 50.5, 6.6, 50.6] },
  });
  // the first track is selected: its length without the gap, the terrain's heights
  const track = within(within(shown).getByRole("region", { name: RIDGE }));
  track.getByText("400 m", { selector: "strong" });
  track.getByText("With 1 gap, not counted in the length");
  await track.findByText(/m up/);
  expect(terrain.asked.every((url) => url.includes("/tiles/terrain.pmtiles/12/"))).toBe(true);
  // the name is a text, whatever it looks like
  expect(shown.querySelector("img")).toBeNull();
  // nothing leaves the device, and nothing stays on it
  expect(app.requests.filter((r) => r.method !== "GET")).toEqual([]);
  expect(Object.values({ ...localStorage, ...sessionStorage }).join()).not.toContain("Ridge");
  expect(location.href).not.toMatch(/recording|Ridge/);
});

test("the heights are the terrain's or the file's, and it says which", async () => {
  await openWith(recording());
  const chip = (name: string) => screen.findByRole("button", { name, pressed: true });
  await chip("Heights: terrain model");
  await click(button("Heights: file"));
  await chip("Heights: file");
  expect(screen.getByText(/m up/).textContent).toBe("13 m up · 0 m down");
  // the server can't be reached: the file's, and a way to try again
  terrain.down = true;
  await openWith(recording());
  await screen.findByText("Heights: file");
  terrain.down = false;
  await click(button("Try again"));
  await chip("Heights: terrain model");
  // a file without any
  terrain.down = true;
  await openWith(fixture("drawings/entities.gpx"));
  await screen.findByText("The heights can’t be loaded at the moment.");
});

test("a second file has nothing of the first", async () => {
  await openWith(recording());
  await screen.findByRole("button", { name: "Heights: terrain model", pressed: true });
  await click(button("Save places…"));
  await screen.findByRole("dialog", { name: "Import places" });
  terrain.down = true;
  await drop(fixture("drawings/entities.gpx"));
  await panel("entities");
  // (its first track has the same number)
  await screen.findByText("The heights can’t be loaded at the moment.");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("another track is selected in the list or on the map", async () => {
  const app = await openWith(fixture("drawings/shapes.kml"));
  const shown = await panel("shapes");
  expect(shown.textContent).toContain("3 tracks · 1 area · 2 places");
  const row = (name: RegExp) => within(shown).getByRole("button", { name });
  expect(row(/^Path/).getAttribute("aria-pressed")).toBe("true");
  const source = app.map.getSource("owm-file");
  await click(row(/^Recorded/));
  expect(row(/^Recorded/).getAttribute("aria-pressed")).toBe("true");
  within(shown).getByRole("region", { name: "Recorded" });
  // an area has no length to follow
  await click(row(/^Lake with an island/));
  expect(within(shown).queryByRole("button", { name: "Walk" })).toBeNull();

  await click(button("Back"));
  // on the home screen it is still on the map, and a tap on its line leads back
  await screen.findByText("3 tracks · 1 area · 2 places");
  const way = lines(app).find((f: { properties: { shape: number } }) => f.properties.shape === 2);
  app.map.features = [{ ...way, layer: { id: "owm-file-line" } }];
  await act(async () => app.map.pointer("click", way.geometry.coordinates[0]));
  const again = await panel("shapes");
  within(again).getByRole("region", { name: "Way and gate" });
  // selecting draws nothing anew
  expect(app.map.getSource("owm-file")).toBe(source);
});

test("following goes by the roads near the track", async () => {
  const app = await openWith(fixture("drawings/entities.gpx"), {
    routes: { ...driveRoutes, [TRACE]: { trip: recorded.trip } },
  });
  await screen.findByText("Follow on roads and paths");
  await click(button("Bike"));
  await waitFor(() => expect(app.asked(TRACE).length).toBeGreaterThan(0));
  const body = await bodyOf(app.requests.find((r) => r.url.endsWith(TRACE)) as Request);
  expect(body).toMatchObject({
    costing: "bicycle",
    shape: [
      { lon: 6.5, lat: 50.5 },
      { lon: 6.6, lat: 50.6 },
    ],
  });
  // the track itself stays there to compare, under the route
  expect(lines(app)).toHaveLength(1);
  const order = app.map.getLayersOrder();
  expect(order.indexOf("owm-file-line")).toBeLessThan(order.indexOf("owm-route-alt"));
});

test("a track too long for the router says so, one across the 180° line is asked for as it knows it", async () => {
  const gpx = (points: [number, number][]) =>
    new File(
      [
        `<gpx><trk><trkseg>${points
          .map(([lon, lat]) => `<trkpt lat="${lat}" lon="${lon}"/>`)
          .join("")}</trkseg></trk></gpx>`,
      ],
      "x.gpx",
    );
  const app = await openWith(
    gpx([
      [6, 50],
      [6, 52],
    ]),
    { routes: driveRoutes },
  );
  await screen.findByText("Follow on roads and paths");
  await click(button("Walk"));
  await screen.findByText("Tracks up to 195 km can be followed.");
  await drop(fixture("drawings/date-line.gpx"));
  await panel("date-line");
  await click(button("Walk"));
  await waitFor(() => expect(app.asked(TRACE).length).toBeGreaterThan(0));
  const body = await bodyOf(app.requests.find((r) => r.url.endsWith(TRACE)) as Request);
  expect((body.shape as { lon: number }[]).map((p) => Number(p.lon.toFixed(2)))).toEqual([
    179.98, -179.99, 179.99,
  ]);
});

test("its places have their cards, and are saved only through the importer's review", async () => {
  await openWith(recording());
  const shown = await panel("recording");
  await click(within(shown).getByRole("button", { name: /^Hut/ }));
  await screen.findByRole("article", { name: "Hut" });
  await click(button("Back"));
  await panel("recording");
  expect(saved()).toEqual([]);
  await click(button("Save places…"));
  await click(await screen.findByRole("button", { name: "Import 1 place" }));
  await screen.findByText("1 place imported.");
  expect(saved()).toMatchObject([{ name: "Hut", lngLat: [6.501, 50.501] }]);
});

test("it is there until it is closed, or the app is opened again", async () => {
  const app = await openWith(recording());
  await panel("recording");
  await goBack();
  // back on the home screen, and with the map to the file again
  const fits = () => app.map.moves.filter((m) => m.kind === "fitBounds").length;
  const before = fits();
  await click(await screen.findByRole("button", { name: /^recording/ }));
  await panel("recording");
  expect(fits()).toBe(before + 1);
  await click(button("Close file"));
  await waitFor(() => expect(screen.queryByRole("region", { name: "recording" })).toBeNull());
  expect(app.map.getSource("owm-file")).toBeUndefined();
  expect(app.map.getLayersOrder().filter((id) => id.startsWith("owm-file"))).toEqual([]);
  expect(screen.queryByRole("button", { name: /^recording/ })).toBeNull();

  await drop(recording());
  await panel("recording");
  await click(within(await panel("recording")).getByRole("button", { name: /^Hut/ }));
  await screen.findByRole("article", { name: "Hut" });
  const again = await openApp(location.href, { keepStorage: true });
  expect(drawn(again)).toEqual([]);
  // back from its place leads past the page the file had, not to that one again and again
  const made = vi.spyOn(history, "pushState");
  await goBack();
  screen.getByRole("combobox");
  expect(screen.queryByRole("region", { name: "recording" })).toBeNull();
  expect(made).not.toHaveBeenCalled();
});

test("a missing place added over it leads back to it, and from there on", async () => {
  const { map } = await openWith(recording());
  await panel("recording");
  for (const leave of ["Cancel", "Back"]) {
    await act(async () => map.pointer("contextmenu", [6.5, 50.5]));
    await click(button("Add a missing place here"));
    await screen.findByRole("heading", { name: "Add a missing place" });
    await click(button(leave));
    await panel("recording");
  }
  await click(button("Close file"));
  await screen.findByRole("button", { name: "Saved places" });
  expect(screen.queryByRole("heading", { name: "Add a missing place" })).toBeNull();
});

test("a file that can't be shown says why, and what was open stays", async () => {
  const app = await openWith(recording());
  await panel("recording");
  const says = async (content: BlobPart, name: string, message: RegExp) => {
    await drop(new File([content], name));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(message);
    await click(within(alert).getByRole("button", { name: "Close" }));
  };
  await says("", "empty.gpx", /nothing in this file/);
  await says("%PDF-1.7", "form.pdf", /nothing in this file.*GPX, KML, KMZ and GeoJSON/);
  await says('{"type":"FeatureCollection","features":[', "x.geojson", /damaged/);
  await says(`<gpx>${" ".repeat(20_000_001)}</gpx>`, "x.gpx", /too big: up to 20 MB and 300,000/);
  expect(lines(app)).toHaveLength(2);

  // what there is of a recording that was cut off, and that it was
  await drop(fixture("drawings/cut-off.gpx"));
  const cut = await panel("cut-off");
  expect(cut.textContent).toContain("couldn’t be read completely");
  within(cut).getByText("13 km", { selector: "strong" });
});

test("the button on the saved places' page and the installed app open the same way", async () => {
  let launch: ((params: object) => void) | undefined;
  vi.stubGlobal("launchQueue", {
    setConsumer: (consumer: typeof launch) => {
      launch = consumer;
    },
  });
  const { $ } = await openApp();
  await act(async () => launch?.({ files: [{ getFile: async () => recording() }] }));
  await panel("recording");
  await click(button("Close file"));

  await click(await screen.findByRole("button", { name: "Saved places" }));
  const input = $('input[type="file"]') as HTMLInputElement;
  expect(button("Open a GPX, KML or GeoJSON file")).not.toBeNull();
  Object.defineProperty(input, "files", { configurable: true, value: [fixture("osmand.gpx")] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  // places alone are shown too
  expect((await panel("osmand")).textContent).toContain("2 places");
  // a list without positions can only be reviewed
  await drop(
    new File(
      ["Title,Note,URL\nA,,https://www.google.com/maps/place/A/data=!1s0x1:0x2\n"],
      "Food.csv",
    ),
  );
  await screen.findByRole("dialog", { name: "Import places" });
});

test("the importer shows a file with nothing but tracks instead of refusing it", async () => {
  await openApp();
  await click(button("Settings"));
  const pick = async (file: File) => {
    const input = screen.getByLabelText<HTMLInputElement>("Import places");
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  await pick(recording());
  const review = await screen.findByRole("dialog", { name: "Import places" });
  await click(within(review).getByRole("button", { name: "Show on the map" }));
  await panel("recording");
  expect(saved()).toEqual([]);
  await click(button("Back"));
  await pick(fixture("drawings/entities.gpx"));
  await panel("entities");
});

test("100,000 points are given to the map once, and few of them to the page", async () => {
  const points = Array.from(
    { length: 100_000 },
    (_, i) =>
      `<trkpt lat="${50 + (i % 7) / 1e5}" lon="${6 + i / 1e5}"><ele>${i % 90}</ele></trkpt>`,
  ).join("");
  const app = await openWith(
    new File([`<gpx><trk><trkseg>${points}</trkseg></trk></gpx>`], "long.gpx"),
  );
  await panel("long");
  await screen.findByText(/m up/);
  const [line] = lines(app);
  expect(line.geometry.coordinates).toHaveLength(100_000);
  // one drawing of it, by reference: nothing else on the map has its points
  const given = vi.spyOn(app.map.getSource("owm-file"), "setData");
  expect(terrain.asked.length).toBeLessThanOrEqual(40);
  const path = app.$(".elevation svg path")?.getAttribute("d") ?? "";
  expect(path.split(",").length).toBeLessThanOrEqual(610);
  await click(button("Heights: file"));
  await click(button("Back"));
  await click(await screen.findByRole("button", { name: /^long/ }));
  expect(given).not.toHaveBeenCalled();
  expect(app.$$("*").length).toBeLessThan(1500);
});
