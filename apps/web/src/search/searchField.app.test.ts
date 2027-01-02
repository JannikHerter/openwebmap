// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  type App,
  act,
  box,
  click,
  fill,
  later,
  openApp,
  press,
  type Routes,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { DRIVE, driveRoutes } from "../test/drive.ts";
import { DEBOUNCE_MS } from "./asYouType.ts";

const NOW = "2026-03-10T12:00:00Z";
const searchBox = () => box("Search places and addresses");

/** One key: `fill` enters a text at once, as pasting does. */
async function type(char: string | "Backspace") {
  const field = document.activeElement as HTMLInputElement;
  const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ?? {};
  const deletes = char === "Backspace";
  await act(async () => {
    set?.call(field, deletes ? field.value.slice(0, -1) : field.value + char);
    field.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: deletes ? "deleteContentBackward" : "insertText",
        data: deletes ? null : char,
      }),
    );
  });
}

/** Answers the search around the map (not its global and native-name variants) with one place. */
const searchRoute = (answer: (query: string) => string | Promise<string>): Routes => ({
  "/api/search/api": async (_, { searchParams }) => {
    const name = isLocal(searchParams) && (await answer(searchParams.get("q") ?? ""));
    const geometry = { type: "Point", coordinates: [13.3777, 52.5163] };
    return { features: name ? [{ geometry, properties: { name } }] : [] };
  },
});
const isLocal = (params: URLSearchParams) =>
  params.has("location_bias_scale") && params.get("lang") === "en";
const queries = ({ asked }: App) =>
  asked("/api/search/api").flatMap(({ searchParams }) =>
    isLocal(searchParams) ? [searchParams.get("q")] : [],
  );
const results = () =>
  [...document.querySelectorAll("[role=listbox] .result-name")].map((el) => el.textContent);

test("arrow keys don't point to an option when search shows only a status", async () => {
  const search = later();
  await openApp("/", { routes: { "/api/search/api": () => search.promise } });
  const field = searchBox();
  await fill(field, "Dom");
  await screen.findByText("Searching…");
  await press("ArrowUp");
  expect(field.getAttribute("aria-activedescendant")).toBeNull();

  await search.resolve(new Response("down", { status: 502 }));
  await screen.findByText("Search is not available right now.");
  expect(document.activeElement).toBe(field);
  expect(screen.queryByRole("option")).toBeNull();
  await press("ArrowDown");
  await press("ArrowUp");
  expect(field.getAttribute("aria-activedescendant")).toBeNull();
});

test("typing straight after choosing a start goes into the destination", async () => {
  await openApp("/?dir=;&mode=auto", {
    now: NOW,
    stored: { recent: [{ id: "dom", name: "Kölner Dom", lngLat: [6.958, 50.941] }] },
  });
  const [start, destination] = [box("Start"), box("Destination")];
  // A blur of Destination is still pending when choosing the recent place in Start.
  await act(async () => destination.focus());
  await act(async () => start.focus());
  await press("ArrowDown"); // Your location
  await press("ArrowDown"); // Kölner Dom
  expect(start.getAttribute("aria-activedescendant")).toBe(
    screen.getByRole("option", { name: "Kölner Dom", selected: true }).id,
  );
  await press("Enter");
  expect(start.value).toBe("Kölner Dom");
  expect(start.getAttribute("aria-activedescendant")).toBeNull();
  expect(document.activeElement).toBe(destination);
  await type("B");
  await tick(250);
  expect(document.activeElement).toBe(destination);
  expect(destination.value).toBe("B");
});

test("the empty result and missing-place offer wait for the text just typed", async () => {
  const answer = later<string>();
  const app = await openApp("/", {
    routes: searchRoute((query) => (query === "Ber" ? "Berg" : answer.promise)),
  });
  vi.spyOn(performance, "now").mockReturnValue(0);
  await type("B");
  expect(app.$(".place-results")).toBeNull();
  await fill(searchBox(), "Ber");
  await waitFor(() => expect(results()).toEqual(["Berg"]));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await type("l");
  expect(queries(app)).toEqual(["Ber"]);
  expect(app.$(".place-results")?.textContent).toBe("Searching…");
  await tick(DEBOUNCE_MS);
  expect(queries(app)).toEqual(["Ber", "Berl"]);
  expect(app.$(".place-results")?.textContent).toBe("Searching…");
  vi.useRealTimers();
  await answer.resolve("");
  screen.getByText("No results");
  screen.getByText("Can't find it? Add a missing place");
});

test("pasting, returning to cached suggestions and Enter skip the typing delay", async () => {
  const app = await openApp("/", {
    now: NOW,
    routes: searchRoute((query) => (query === "Be" ? "Berg" : "Berlin")),
  });
  const field = searchBox();
  await fill(field, "Be");
  await waitFor(() => expect(results()).toEqual(["Berg"]));
  // Confirming a character with an input method must leave the field open.
  const composed = (key: string) =>
    act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true }));
    });
  await composed("Enter");
  expect(document.activeElement).toBe(field);
  await fill(field, "Berl");
  expect(queries(app)).toEqual(["Be", "Berl"]);
  await waitFor(() => expect(results()).toEqual(["Berlin"]));
  await type("Backspace");
  await type("Backspace");
  await waitFor(() => expect(results()).toEqual(["Berg"]));
  expect(queries(app)).toEqual(["Be", "Berl"]);
  // "Berg" still matches "Ber". Enter must ask for "Ber" and use its own first result.
  await type("r");
  await composed("ArrowDown");
  await press("Enter");
  expect(queries(app)).toEqual(["Be", "Berl", "Ber"]);
  await screen.findByRole("article", { name: "Berlin" });
});

test("returning to a pending search and pressing Enter uses the same answer", async () => {
  const berlin = later<string>();
  const app = await openApp("/", {
    routes: searchRoute((query) => (query === "Ber" ? berlin.promise : "Berg")),
  });
  await fill(searchBox(), "Ber");
  await type("Backspace");
  await waitFor(() => expect(results()).toEqual(["Berg"]));
  await type("r");
  await press("Enter");
  await berlin.resolve("Berlin");
  await screen.findByRole("article", { name: "Berlin" });
  expect(queries(app).filter((query) => query === "Ber")).toHaveLength(1);
});

test("Escape dismisses suggestions without clearing a confirmed destination", async () => {
  const { $ } = await openApp(DRIVE, {
    now: NOW,
    routes: driveRoutes,
    // a recent place gives the unchanged field a matching suggestion
    stored: { recent: [{ id: "x", name: "Reutlingen", lngLat: [9.211414, 48.491951] }] },
  });
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  const route = location.search;
  const destination = box("Destination");
  await act(async () => destination.focus());
  expect(results()).toEqual(["Reutlingen"]);
  // (a browser's search field would clear itself on an Escape that isn't prevented)
  const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => void destination.dispatchEvent(key));
  expect(key.defaultPrevented).toBe(true);
  await tick(250);
  expect(results()).toEqual([]);
  expect(destination.value).toBe("Reutlingen");
  expect($(".route-summary")).not.toBeNull();
  expect(location.search).toBe(route);

  await fill(destination, "");
  await waitFor(() => expect($(".route-summary")).toBeNull());
  expect(destination.value).toBe("");
});

test("the home page opens ready to type, with the suggestions closed until asked for", async () => {
  const stored = { recent: [{ id: "dom", name: "Kölner Dom", lngLat: [6.958, 50.941] }] };
  await openApp("/", { stored });
  expect(document.activeElement).toBe(searchBox());
  expect(results()).toEqual([]);
  // Enter opens the list. It mustn't choose a row nobody has seen.
  await press("Enter");
  expect(results()).toEqual(["Kölner Dom"]);
  expect(screen.queryByRole("article")).toBeNull();

  await openApp("/", { stored });
  await type("d");
  await type("o");
  expect(searchBox().value).toBe("do");
  expect(results()).toEqual(["Kölner Dom"]);
});

test.each(["ArrowDown", "ArrowUp", "Enter", "click"])(
  "%s shows which recent place Enter will open on the home page",
  async (key) => {
    const recent = [
      { id: "park", name: "Rheinpark", lngLat: [6.98, 50.95] },
      { id: "tower", name: "KölnTriangle", lngLat: [6.97, 50.94] },
    ];
    await openApp("/", { stored: { recent } });
    const field = searchBox();
    if (key === "click") await click(field);
    else await press(key);
    const first = screen.getByRole("option", { name: "Rheinpark" });
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(first.classList.contains("active")).toBe(true);
    expect(field.getAttribute("aria-activedescendant")).toBe(first.id);
    await press("Enter");
    await screen.findByRole("article", { name: "Rheinpark" });
  },
);

test("a street offers its number: the cursor goes between the street and its town", async () => {
  const app = await openApp("/", {
    now: NOW,
    routes: {
      "/api/search/api": async (_, { searchParams }) => {
        const housenumber = /\d+(?=,)/.exec(searchParams.get("q") ?? "")?.[0];
        const town = { postcode: "10827", city: "Berlin", countrycode: "DE" };
        const properties = housenumber
          ? { ...town, type: "house", street: "Hauptstraße", housenumber }
          : { ...town, type: "street", name: "Hauptstraße" };
        const geometry = { type: "Point", coordinates: [13.35, 52.49] };
        return { features: [{ geometry, properties }] };
      },
    },
  });
  const field = searchBox() as HTMLInputElement;
  await fill(field, "Haupts");
  await waitFor(() => expect(results()).toEqual(["Hauptstraße", "Add street number"]));
  await press("ArrowDown");
  await press("Enter");
  expect(field.value).toBe("Hauptstraße , 10827 Berlin");
  expect(field.selectionStart).toBe("Hauptstraße ".length);
  expect(field.selectionEnd).toBe(field.selectionStart);
  expect(document.activeElement).toBe(field);
  await fill(field, "Hauptstraße 5, 10827 Berlin");
  await waitFor(() => expect(results()).toEqual(["Hauptstraße 5"]));
  expect(queries(app)).toContain("Hauptstraße 5, 10827 Berlin");
  await press("Enter");
  await screen.findByRole("article", { name: "Hauptstraße 5" });
});
