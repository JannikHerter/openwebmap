// @vitest-environment page
import { expect, test } from "vitest";
import {
  type AppOptions,
  act,
  box,
  button,
  click,
  type FakeFeature,
  fill,
  focused,
  later,
  openApp,
  press,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";

const CENTRE: [number, number] = [13.3777, 52.5163];
const BERLIN = `/#map=17/${CENTRE[1]}/${CENTRE[0]}`;

const drawn = (
  layer: string,
  at: [number, number],
  properties: Record<string, unknown>,
): FakeFeature => ({
  layer: { id: layer },
  geometry: { type: "Point", coordinates: at },
  properties,
});
/** Right of the panel, the café nearest to the middle of the rest of the map. */
const CAFE = drawn("pois", [13.3788, 52.5163], { name: "Café Einstein", kind: "cafe" });
const EMBASSY = drawn("pois", [13.3794, 52.5168], { name: "Botschaft", kind: "embassy" });
const PLACES = [EMBASSY, CAFE];
const JAM = drawn("owm-events-icon", [13.3788, 52.5163], {
  id: "jam",
  title: "Keyboard test jam",
  description: "[]",
  source: "autobahn",
});

/** The map with these things drawn on it, and the keyboard focus. */
async function tabToMap(features: FakeFeature[], options: AppOptions = {}) {
  const app = await openApp(BERLIN, { now: "2026-03-10T12:00:00Z", ...options });
  const { map } = app;
  const canvas = map.getCanvas();
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, map.width, map.height);
  map.features = features;
  await act(async () => canvas.focus());
  const announced = () => screen.getByTestId("map-announcement").textContent;
  // the words come after the instructions, which a screen reader reads first
  await tick(400);
  expect(announced()).toContain("Zoom 17.");
  const badges = () => app.$$(".map-badge").map((b) => b.textContent);
  return { ...app, map, canvas, announced, badges };
}

test("the map tells screen readers how to use it and hands them the keys", async () => {
  await openApp(BERLIN);
  const canvas = screen.getByRole("application", { description: /arrow keys.*Number keys 1 to 9/ });
  expect(canvas.className).toContain("maplibregl-canvas");
});

test("number keys open the places numbered on the map, Escape goes back to the map", async () => {
  const { canvas, announced, badges, $ } = await tabToMap(PLACES);
  expect(announced()).toBe("Zoom 17. 2 shown: 1: Café Einstein; 2: Botschaft, Embassy.");
  expect(badges()).toEqual(["1", "2"]);
  await press("1");
  await focused(() => $(".place-header h2") as Element);
  expect(document.activeElement?.textContent).toBe("Café Einstein");
  await press("Escape");
  await focused(() => canvas);
  expect($(".place-header")).toBeNull();
});

test("moving the map says what is in view afterwards", async () => {
  const { map, announced, badges } = await tabToMap(PLACES);
  map.features = [EMBASSY];
  await act(async () => void map.zoomOut());
  await waitFor(() => expect(announced()).toBe("Zoom 16. 1 shown: 1: Botschaft, Embassy."));
  expect(badges()).toEqual(["1"]);
});

test("i says it again, a number with nothing behind it says so", async () => {
  const { announced, $ } = await tabToMap(PLACES);
  const said = announced();
  await press("3");
  expect(announced()).toBe("Nothing with number 3 in view.");
  expect($(".place-header")).toBeNull();
  await press("i");
  expect(announced()).toBe(said);
});

test("the menu key opens the map menu at the centre, Enter shows what's there", async () => {
  const { canvas, $ } = await tabToMap([]);
  await press("ContextMenu");
  await focused(() => button("Directions from here"));
  await press("Escape");
  await focused(() => canvas);
  expect($(".context-menu")).toBeNull();
  await press("Enter");
  await focused(() => $(".place-header h2") as Element);
  expect(document.activeElement?.textContent).toBe("Dropped pin");
});

test("What's here from the keyboard menu opens a card that takes focus", async () => {
  // a slow address lookup: the card is there at once all the same
  const { canvas, $ } = await tabToMap([], {
    routes: { "/api/search/reverse": () => later().promise },
  });
  await press("ContextMenu");
  await act(async () => button("What's here?").focus());
  await press("Enter");
  await focused(() => $(".place-header h2") as Element);
  await press("Escape");
  await focused(() => canvas);
  expect($(".place-header")).toBeNull();
});

test("measuring from the keyboard menu keeps the map focused, ? and Escape leave it on", async () => {
  const { canvas } = await tabToMap([]);
  await press("ContextMenu");
  await act(async () => button("Measure distance").focus());
  await press("Enter");
  const bar = await screen.findByRole("status", { name: "Measure distance" });
  expect(document.activeElement).toBe(canvas);
  // while the shortcut list is open Escape is its own; the measuring goes on
  await press("?");
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  await press("Escape", dialog);
  expect(bar.isConnected).toBe(true);
  await click(within(dialog).getByRole("button", { name: "Close" }));
  await press("Escape", canvas);
  await waitFor(() => expect(bar.isConnected).toBe(false));
});

/** The report as the traffic service gives it; the popup loads it when it opens. */
const jam = {
  type: "Feature",
  id: "jam",
  geometry: { type: "Point", coordinates: [13.3788, 52.5163] },
  properties: {
    id: "jam",
    source: "autobahn",
    kind: "jam",
    title: "Keyboard test jam",
    description: ["Two lanes closed"],
    active: true,
    blocking: false,
    updatedAt: "2026-03-10T12:00:00Z",
  },
};

test("a traffic report gets a number and opens its popup by keyboard", async () => {
  const { canvas, announced, $ } = await tabToMap([JAM], {
    routes: { "/api/traffic/v1/events/jam": jam },
  });
  expect(announced()).toContain("1: Keyboard test jam, traffic report");
  expect($(".map-badge.event")?.textContent).toBe("1");
  await press("1");
  await waitFor(() => expect($(".maplibregl-popup")?.textContent).toContain("Two lanes closed"));
  // its ×, focused since the popup opened (the loaded report replaced only the text)
  expect(document.activeElement).toBe(button("Close"));
  await press("Escape");
  await focused(() => canvas);
  expect($(".maplibregl-popup")).toBeNull();
});

test("a report that loads late leaves focus where the user went meanwhile", async () => {
  const report = later();
  const { $ } = await tabToMap([JAM], {
    routes: { "/api/traffic/v1/events/jam": () => report.promise },
  });
  await press("1");
  expect($(".maplibregl-popup")?.textContent).toContain("Loading");
  const search = box("Search places and addresses");
  await fill(search, "Ber");
  await report.resolve(jam);
  await waitFor(() => expect($(".maplibregl-popup")?.textContent).toContain("Two lanes closed"));
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("Ber");
});

test("a mouse click on a place ends the keyboard's badges, its card takes no focus", async () => {
  const { map, canvas, badges, $ } = await tabToMap(PLACES);
  expect(badges()).toHaveLength(2);
  await click(canvas);
  await act(async () => map.pointer("click", [13.3788, 52.5163]));
  await waitFor(() => expect($(".place-header h2")?.textContent).toBe("Café Einstein"));
  expect(badges()).toEqual([]);
  await tick(200); // a card opened by a key has the focus by now
  expect(document.activeElement).toBe(canvas);
});

test("? lists the shortcuts and / goes to the search, from the map only", async () => {
  const { canvas, $ } = await tabToMap([]);
  // not on the page at large (WCAG 2.1.4)
  await press("?", document.body);
  expect($("dialog")).toBeNull();
  await press("?", canvas);
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  expect(await within(dialog).findByRole("row", { name: /1 – 9.*numbered place/ })).toBeTruthy();
  await click(within(dialog).getByRole("button", { name: "Close" }));
  await press("/", canvas);
  await focused(() => box("Search places and addresses"));
  await press("?");
  expect($("dialog")).toBeNull();
});

test("Escape cancels a / search and the numbered map works again", async () => {
  const { canvas, badges, $ } = await tabToMap(PLACES, {
    routes: { "/api/search/api": { features: [CAFE] } },
  });
  await press("/");
  const search = box("Search places and addresses");
  expect(document.activeElement).toBe(search);
  await fill(search, "Einstein");
  await screen.findByRole("option", { name: /Café Einstein/ });
  await press("Escape");
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(document.activeElement).toBe(canvas);
  expect(badges()).toEqual(["1", "2"]);
  await press("1");
  await focused(() => $(".place-header h2") as Element);
});

test("clicking in a / search or leaving the field ends the shortcut", async () => {
  const { canvas } = await tabToMap(PLACES);
  const search = box("Search places and addresses");
  await press("/");
  await click(search);
  await press("Escape");
  expect(document.activeElement).not.toBe(canvas);

  await act(async () => canvas.focus());
  await press("/");
  await act(async () => button("Saved places").focus());
  await act(async () => search.focus());
  await press("Escape");
  expect(document.activeElement).not.toBe(canvas);
});
