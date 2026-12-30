// @vitest-environment page
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { toGeoJSON } from "../lib/exchange.ts";
import { MAX_SAVED, type SavedPlace } from "../place/saved.ts";
import {
  type AppOptions,
  act,
  box,
  button,
  change,
  click,
  fill,
  openApp,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";
import { followTrace } from "../test/router.ts";

const fixture = (name: string) =>
  new File([readFileSync(`${import.meta.dirname}/fixtures/${name}`)], name);
const sharedFile = (name: string) =>
  new File(
    [
      readFileSync(
        `${import.meta.dirname}/../../../android/app/src/test/resources/fixtures/${name}`,
      ),
    ],
    name,
  );
const saved = () => JSON.parse(localStorage.getItem("owm:saved") ?? "[]") as { name: string }[];

/** Opens the settings and picks these files for the import. */
async function pick(files: File[], options: AppOptions = {}) {
  const app = await openApp("/", options);
  await click(button("Settings"));
  await choose(files);
  return app;
}
async function choose(files: File[]) {
  const input = screen.getByLabelText<HTMLInputElement>("Import places");
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
}
const review = () => screen.findByRole("dialog", { name: "Import places" });
const heading = (dialog: HTMLElement) =>
  within(dialog)
    .queryAllByRole("heading", { level: 3 })
    .map((h) => h.textContent);

const hit = (name: string, coordinates: [number, number], osm_id: number, more = {}) => ({
  geometry: { type: "Point", coordinates },
  properties: { name, osm_type: "N", osm_id, osm_key: "amenity", osm_value: "cafe", ...more },
});
const CAFE = hit("Café Beispiel, West", [-8.485, 39.012], 7, { extra: { opening_hours: "24/7" } });

test("a Google list is reviewed, and looked up only when the user says so", async () => {
  const app = await pick([fixture("Lisbon trip.csv")], {
    routes: {
      "/api/search/api": (_: Request, url: URL) => ({
        features: url.searchParams.get("q")?.startsWith("Café") ? [CAFE] : [],
      }),
    },
  });
  const dialog = await review();
  expect(heading(dialog)).toEqual([
    "1 entry with coordinates",
    "1 place only roughly known",
    "2 places without a position",
  ]);
  expect(dialog.textContent).toContain("Google is not asked");
  expect(app.asked("/api/search/*")).toEqual([]);
  expect(dialog.querySelector("details li, details input")).toBeNull();
  await click(within(dialog).getByText("2 places"));
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["Miradouro Inventado", "Short link"]);

  await click(within(dialog).getByRole("button", { name: "Look up positions" }));
  await waitFor(() => expect(heading(dialog)[0]).toBe("2 entries with coordinates"));
  // the name and the rough area: no note, no list
  expect(app.asked("/api/search/*").map((url) => url.searchParams.get("q"))).toEqual([
    "Café Beispiel, West",
  ]);
  expect(saved()).toEqual([]);
  await click(within(dialog).getByRole("button", { name: "Import 2 places" }));
  await screen.findByText("2 places imported.");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(saved()).toMatchObject([
    { id: "N7", list: "Lisbon trip", note: expect.stringContaining("window seat") },
    { name: "Dropped pin", lngLat: [-9.1, 38.7], list: "Lisbon trip" },
  ]);
});

test("a rough Takeout pin warns without offering the warning as a copyable address", async () => {
  const app = await pick([fixture("Lisbon trip.csv")], {
    routes: { "/api/search/api": { features: [] } },
  });
  const dialog = await review();
  await click(within(dialog).getByRole("checkbox", { name: "Select all" }));
  await click(button("Import 2 places"));
  await screen.findByText("2 places imported.");
  expect(app.asked("/api/search/*")).toEqual([]);
  await click(button("Back"));
  await click((await screen.findAllByRole("button", { name: "Saved places" }))[0]);
  await click(await screen.findByRole("button", { name: /^Lisbon trip/ }));
  await click(await screen.findByRole("button", { name: /^Café Beispiel/ }));
  const card = within(await screen.findByRole("article", { name: "Café Beispiel, West" }));
  expect(card.getByText("Approximate position")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Copy address" })).toBeNull();
  expect(card.getByRole("button", { name: "Copy plus code" })).toBeTruthy();

  // The recipient gets the warning in their language, without the list or note.
  const share = vi.fn<Navigator["share"]>().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.create(navigator, { share: { value: share } }));
  await click(card.getByRole("button", { name: "Share" }));
  const url = new URL(share.mock.calls[0]?.[0]?.url ?? "");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    place: "-8.484247,39.011902",
    name: "Café Beispiel, West",
    approx: "1",
  });
  expect(new URL(location.href).searchParams.get("approx")).toBe("1");

  await fill(box("Search places and addresses"), "Café Beispiel");
  expect((await option(/Café Beispiel/)).textContent).toContain("Approximate position");

  await openApp(url.href, { stored: { language: "de" } });
  const received = within(await screen.findByRole("article", { name: "Café Beispiel, West" }));
  received.getByText("Ungefähre Position");
  await click(received.getByRole("button", { name: "Route" }));
  const destination = () =>
    screen.findByRole("combobox", { name: "Ziel", description: "Ungefähre Position" });
  await destination();
  await openApp(location.href, { keepStorage: true });
  await destination();
});

test("a warning saved in another language is still a warning", async () => {
  const pin = {
    id: "pin:6.500000,50.500000",
    name: "Landhaus",
    label: "home",
    lngLat: [6.5, 50.5],
    address: "Ungefähre Position",
  };
  await openApp("/", { stored: { saved: [pin] } });
  expect(button(/^Home Approximate position/)).toBeTruthy();
  await click(button(/^Landhaus Approximate position/));
  const card = within(await screen.findByRole("article", { name: "Landhaus" }));
  expect(card.getByText("Approximate position")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Copy address" })).toBeNull();
});

test("a place appears on each list but counts once and keeps only the checked lists", async () => {
  const cathedral: SavedPlace = {
    id: "w4532022",
    osm: { type: "way", id: 4532022 },
    name: "Kölner Dom",
    lngLat: [6.9583, 50.9413],
    list: "Sightseeing",
    note: "Meet at 11",
    ownLabel: "Meeting point",
  };
  const backup = toGeoJSON([
    { ...cathedral, moreLists: ["Weekend"] },
    {
      id: "n7",
      osm: { type: "node", id: 7 },
      name: "Café",
      lngLat: [6.96, 50.94],
      list: "Weekend",
    },
  ]);
  await pick([new File([backup], "places.geojson")]);
  const dialog = await review();
  const tick = (name: string) => click(within(dialog).getByRole("checkbox", { name }));
  expect(heading(dialog)).toEqual(["2 entries with coordinates"]);
  await click(within(dialog).getByText("2 places"));
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual(["Kölner Dom", "Café"]);
  expect(button("Import 2 places")).toBeTruthy();
  await tick("Sightseeing");
  expect(button("Import 2 places")).toBeTruthy();
  await tick("Weekend");
  expect(button("Import 0 places").hasAttribute("disabled")).toBe(true);
  await tick("Sightseeing");
  await click(button("Import 1 place"));
  await screen.findByText("1 place imported.");
  expect(saved()).toEqual([cathedral]);
});

test("overlapping CSV lists count each change once and a repeat offers no changes", async () => {
  const start = "name,lat,lon\nStation,52.3779,4.8971\n";
  const west = new File([`${start}Viewpoint,52.38,4.90`], "West.csv");
  const east = new File([`${start}Pier,52.3822,4.9002`], "East.csv");
  await pick([west, east]);
  const dialog = await review();
  expect(heading(dialog)).toEqual(["4 entries with coordinates"]);
  await click(button("Import 3 places"));
  await screen.findByText("3 places imported.");
  expect(saved()).toMatchObject([
    { name: "Station", list: "West", moreLists: ["East"] },
    { name: "Viewpoint", list: "West" },
    { name: "Pier", list: "East" },
  ]);
  await choose([west]);
  expect((await review()).textContent).toContain("All selected places are already saved.");
  expect(button("Import 0 places").hasAttribute("disabled")).toBe(true);
});

test("a full collection still accepts list changes and keeps local notes and labels", async () => {
  const prior: SavedPlace = {
    id: "N123",
    osm: { type: "node", id: 123 },
    name: "Station",
    lngLat: [4.8971, 52.3779],
    label: "work",
    note: "Local",
  };
  const full = Array.from({ length: MAX_SAVED - 1 }, (_, i) => ({
    id: `pin-${i}`,
    name: `Pin ${i}`,
    lngLat: [5, 50],
  }));
  const file = toGeoJSON([
    { ...prior, label: "home", note: "Backup", list: "West" },
    { id: "pier", name: "Pier", lngLat: [4.9002, 52.3822], list: "East" },
  ]);
  await pick([new File([file], "places.geojson")], { stored: { saved: [prior, ...full] } });
  const dialog = await review();
  const west = within(dialog).getByRole("checkbox", { name: "West" });
  await click(west);
  expect(button("Import 0 places").hasAttribute("disabled")).toBe(true);
  expect(dialog.textContent).toContain("No room for 1");
  expect(dialog.textContent).not.toContain("already saved");
  await click(west);
  await click(button("Import 1 place"));
  await screen.findByText(/1 imported, no room for 1/);
  expect(saved()[0]).toEqual({ ...prior, list: "West" });
});

test("a list that is never first can be imported without replacing local lists or notes", async () => {
  const prior = {
    id: "N123",
    osm: { type: "node", id: 123 },
    name: "Café",
    lngLat: [6.5, 50.5],
    list: "Food",
    note: "My note",
  };
  await pick([fixture("openwebmap.gpx")], { stored: { saved: [prior] } });
  const dialog = await review();
  for (const name of ["🏖️ Holiday", "Food", "Not on a list"])
    await click(within(dialog).getByRole("checkbox", { name }));
  await click(button("Import 1 place"));
  await screen.findByText("1 place imported.");
  expect(saved()).toEqual([{ ...prior, moreLists: ["Friends"] }]);
});

test("rough places are imported only if ticked, and lists can be left out", async () => {
  await pick([fixture("Lisbon trip.csv"), fixture("my-maps.kml")]);
  const dialog = await review();
  const tick = (name: string) => click(within(dialog).getByRole("checkbox", { name }));
  expect(dialog.textContent).toContain("Lines, tracks and areas in the file can’t be saved");
  expect(button("Import 3 places")).not.toBeNull();
  await tick("Lisbon trip");
  await tick("Road trip");
  const rough = within(dialog).getByText("1 place only roughly known").closest("section");
  await click(rough?.querySelector("summary"));
  await tick("Café Beispiel, West");
  await click(rough?.querySelector("summary"));
  expect(rough?.querySelector("details input")).toBeNull();
  await click(button("Import 2 places"));
  await screen.findByText("2 places imported.");
  expect(saved()).toMatchObject([
    { name: "Bistro Muster", list: "Food & drink" },
    { name: "Café Beispiel, West", approximate: true },
  ]);
  expect(saved()[1]).not.toHaveProperty("address");
  expect(saved()[1]).not.toHaveProperty("list");
});

test("cancelling saves nothing, and a file without places says so", async () => {
  await pick([fixture("osmand.gpx")]);
  await click(within(await review()).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(saved()).toEqual([]);
  await pick([new File(["%PDF-1.7"], "places.pdf")]);
  await screen.findByText("No new places found in this file.");
});

test("when lookup fails, Select all includes rough places beyond the first page", async () => {
  const file = "Title,Note,URL\n".concat(
    ...Array.from(
      { length: 60 },
      (_, i) =>
        `P${i},,https://www.google.com/maps/place/P${i}/data=!1s0xd19000000000001:0x${i + 1}\n`,
    ),
  );
  await pick([new File([file], "Food.csv")], {
    routes: { "/api/search/*": () => new Response("", { status: 503 }) },
  });
  const dialog = await review();
  await click(within(dialog).getByRole("button", { name: "Look up positions" }));
  await screen.findByText("The search can’t be reached at the moment.");
  await click(within(dialog).getByRole("checkbox", { name: "Select all" }));
  expect(button("Import 60 places")).not.toBeNull();
  expect(dialog.querySelector("details input")).toBeNull();
  await click(within(dialog).getByText("60 places"));
  expect(dialog.querySelectorAll("details input")).toHaveLength(50);
  await click(button("Show more (10)"));
  const next = within(dialog).getByRole<HTMLInputElement>("checkbox", { name: "P50" });
  expect(document.activeElement).toBe(next);
  expect(next.checked).toBe(true);
  await click(next);
  await click(button("Import 59 places"));
  await screen.findByText("59 places imported.");
  const names = saved().map((place) => place.name);
  expect(names).toHaveLength(59);
  expect(names).not.toContain("P50");
});

test("an imported place becomes the one of the index when its card opens", async () => {
  const pin = { id: "pin:6.500000,50.500000", name: "Café Muster", lngLat: [6.5, 50.5] };
  const other = { id: "pin:6.600000,50.600000", name: "Granny", lngLat: [6.6, 50.6] };
  const cafe = hit("Café Muster", [6.5001, 50.5], 9, { extra: { opening_hours: "24/7" } });
  await openApp("/", {
    stored: { saved: [{ ...pin, note: "nice", list: "Food" }, other] },
    routes: { "/api/search/api": { features: [cafe] } },
  });
  await click(screen.getAllByRole("button", { name: "Saved places" })[0]);
  await click(await screen.findByRole("button", { name: /^Food/ }));
  await click(await screen.findByRole("button", { name: /^Café Muster/ }));
  await waitFor(() =>
    expect(saved()).toMatchObject([{ id: "N9", note: "nice", list: "Food" }, other]),
  );
  await screen.findByRole("button", { name: "Saved" });
  // the same card: closed, it leads back to the list
  await click(screen.getAllByRole("button", { name: "Back" })[0]);
  await screen.findByRole("button", { name: "Rename" });
});

test("a GPX without places offers its tracks and routes only the one chosen", async () => {
  const trace = "/api/route/trace_route";
  const { asked, requests, $ } = await pick([sharedFile("two-tracks.gpx")], {
    routes: { ...driveRoutes, [trace]: followTrace() },
  });
  const preview = await screen.findByRole("region", { name: "Original GPX track" });
  expect(asked(trace)).toEqual([]);
  await click(within(preview).getByRole("button", { name: "Directions" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose a track to follow" });
  expect(dialog.textContent).toContain("The route may differ from the original GPX.");
  expect(button(/South/)).toBeTruthy();
  expect(asked(trace)).toEqual([]);
  await change(within(dialog).getByRole("combobox", { name: "Travel mode" }), "Walk");
  await click(button(/North/));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect(await bodyOf(requests.find((r) => r.url.endsWith(trace)) as Request)).toMatchObject({
    costing: "pedestrian",
    shape: [
      { lat: 50.9413, lon: 6.9583 },
      { lat: 50.936596, lon: 6.940605 },
    ],
  });
  expect(saved()).toEqual([]);
});

test("the original GPX keeps every segment, including backwards sections, without routing", async () => {
  const lines = [
    [48, 48.5, 49.1],
    [48, 47.99],
    [47, 47.99],
  ];
  const segment = (line: number[]) =>
    `<trkseg>${line.map((lat) => `<trkpt lat="${lat}" lon="9"/>`).join("")}</trkseg>`;
  const gpx = `<gpx><trk>${segment(lines[0] ?? [])}</trk><trk>${lines.slice(1).map(segment).join("")}</trk></gpx>`;
  const { asked, map } = await pick([new File([gpx], "walk.gpx")]);
  const preview = await screen.findByRole("region", { name: "Original GPX track" });
  await waitFor(() =>
    expect(map.data("owm-routes").map((f) => f.geometry.coordinates)).toEqual(
      lines.map((line) => line.map((lat) => [9, lat])),
    ),
  );
  expect(asked("/api/route/*")).toEqual([]);
  await click(within(preview).getByRole("button", { name: "Directions" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose a track to follow" });
  await click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(map.data("owm-routes")).toHaveLength(3);
  await click(within(preview).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(map.data("owm-routes")).toEqual([]));
  expect(asked("/api/route/*")).toEqual([]);
});

test("Takeout preview, cancel, storage failure and retry preserve earlier places", async () => {
  const prior = { id: "N1", name: "Home", lngLat: [7.1, 50.1], note: "Keep me" };
  const file = sharedFile("takeout.zip");
  const app = await pick([file], { stored: { saved: [prior] } });
  const preview = await review();
  expect(heading(preview)).toEqual(["2 entries with coordinates"]);
  expect(preview.textContent).toContain("Ausflüge");
  expect(preview.textContent).not.toContain("Broken");
  await click(within(preview).getByRole("button", { name: "Cancel" }));
  expect(saved()).toEqual([prior]);

  async function reopen() {
    await choose([file]);
    return within(await review()).getByRole("button", { name: "Import 1 place" });
  }
  const save = await reopen();
  const write = localStorage.setItem.bind(localStorage);
  const full = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === "owm:saved") throw new DOMException("full", "QuotaExceededError");
    write(key, value);
  });
  try {
    await click(save);
    expect(screen.getByRole("alert").textContent).toContain("this browser's storage is full");
    expect(saved()).toEqual([prior]);
  } finally {
    full.mockRestore();
  }
  await click(await reopen());
  await screen.findByText("1 place imported.");
  expect(saved()).toHaveLength(2);
  expect(saved()).toContainEqual(prior);
  expect(saved()).toContainEqual(
    expect.objectContaining({ name: "Café", list: "Ausflüge", lngLat: [7, 50] }),
  );
  expect(app.asked("/api/search/*")).toEqual([]);
});

test("Trip tools lets the user choose the first GPX track without joining it to the second", async () => {
  const trace = "/api/route/trace_route";
  const { $, requests, asked } = await openApp("/?dir=;&mode=bicycle", {
    routes: { ...driveRoutes, [trace]: followTrace() },
  });
  await click(button("Trip tools"));
  const file = $('.trip-tools input[type="file"]') as HTMLInputElement;
  Object.defineProperty(file, "files", { value: [sharedFile("two-tracks.gpx")] });
  await act(async () => void file.dispatchEvent(new Event("change", { bubbles: true })));
  const dialog = await screen.findByRole("dialog", { name: "Choose a track to follow" });
  expect(dialog.textContent).toContain("North");
  expect(asked(trace)).toHaveLength(0);
  await click(within(dialog).getByRole("button", { name: /South/ }));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect(asked(trace)).toHaveLength(1);
  expect(await bodyOf(requests.find((r) => r.url.endsWith(trace)) as Request)).toMatchObject({
    costing: "bicycle",
    shape: [
      { lat: 48, lon: 9 },
      { lat: 48.01, lon: 9 },
    ],
  });
  expect(saved()).toEqual([]);
});
