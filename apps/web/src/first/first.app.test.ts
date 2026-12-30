// @vitest-environment page
import { readFileSync } from "node:fs";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { asText, startApp } from "../../first-plugin.ts";
import { SEARCH_BOX } from "../../scripts/speed/page.ts";
import { type AppOptions, act, openApp, waitFor } from "../test/app.tsx";
import { FakeMap } from "../test/fakeMap.ts";
import { ROOM } from "./gestures.ts";
import { firstStyle } from "./style.ts";

const file = (path: string) => readFileSync(new URL(path, import.meta.url));
const markup = /<div id="first"[\s\S]*?\n {4}<\/div>/.exec(
  file("../../index.html").toString(),
)?.[0];
const tile = asText(file("overview.mvt"));
const texts = Object.fromEntries(
  ["en", "de", "ar"].map((id) => [id, JSON.parse(file(`../lib/locales/${id}.json`).toString())]),
);
const styles = { light: firstStyle(false), dark: firstStyle(true) };

/** What the canvas was asked to do. There is none here. */
let drawn: string[] = [];
beforeEach(() => {
  drawn = [];
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      lineTo() {}
      closePath() {}
    },
  );
  const context = new Proxy({} as Record<string, unknown>, {
    get: (own, name: string) =>
      name in own
        ? own[name]
        : (...args: unknown[]) => {
            drawn.push(name === "fillText" ? `text ${args[0]}` : name);
            return name === "measureText" ? { width: String(args[0]).length * 7 } : undefined;
          },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
});

interface Start extends Pick<AppOptions, "stored"> {
  url?: string;
  width?: number;
}

/** The page as the server sends it, before any file of the app has arrived. */
async function openPage({ url = "/", width = 412, stored = {} }: Start = {}) {
  localStorage.clear();
  for (const [key, value] of Object.entries(stored))
    localStorage.setItem(`owm:${key}`, JSON.stringify(value));
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void; setViewport(size: object): void };
  };
  happyDOM.setViewport({ width, height: 839 });
  happyDOM.setURL(new URL(url, "http://localhost:5173").href);
  document.getElementById("first")?.remove();
  document.body.insertAdjacentHTML("afterbegin", markup as string);
  onTestFinished(() => window.__owmFirst?.remove());
  const element = document.getElementById("first-map") as HTMLElement;
  // no layout here. It reaches 10 px past the screen on every side
  Object.defineProperties(element, {
    clientWidth: { get: () => width + 20 },
    clientHeight: { get: () => 839 + 20 },
  });
  vi.stubGlobal("FIRST_STYLE", styles);
  vi.stubGlobal("FIRST_TEXTS", texts);
  vi.resetModules();
  await import("./first.ts");
  window.__owmFirstData?.(tile);
  return element;
}
const camera = () => window.__owmFirst?.camera() as { center: [number, number]; zoom: number };

/** A finger scrolls the sheet, as the browser does it. */
function scroll(element: HTMLElement, x: number, y: number) {
  element.scrollLeft += x;
  element.scrollTop += y;
  element.dispatchEvent(new Event("scroll"));
}
const touch = (element: HTMLElement, type: string, ...at: Array<[number, number]>) =>
  element.dispatchEvent(
    Object.assign(new Event(type), {
      touches: at.map(([clientX, clientY]) => ({ clientX, clientY })),
    }),
  );

test("draws the default view with its names in the device's language", async () => {
  await openPage({ stored: { language: "de" } });
  await waitFor(() => expect(window.__owmFirst?.painted).toBe(true));
  expect(camera().zoom).toBeCloseTo(5.6);
  expect(camera().center[0]).toBeCloseTo(8.6);
  expect(camera().center[1]).toBeCloseTo(51.3);
  expect(drawn).toContain("text Köln");
  expect(document.documentElement.lang).toBe("de");
  expect(document.querySelector(SEARCH_BOX)).toBe(field());
});

test.each([
  ["a shared place", { url: "/?place=6.95,50.94" }],
  ["a view elsewhere", { url: "/#map=15/50.94/6.95" }],
  ["a turned map", { url: "/#map=5.6/51.3/8.6/40" }],
  ["a view of the world", { url: "/#map=2/50.94/6.95" }],
  ["a wide screen", { width: 1280 }],
  ["aerial images", { stored: { "map-layers": { base: "satellite" } } }],
] as Array<[string, Start]>)("leaves %s to the app", async (_, start) => {
  await openPage(start);
  expect(window.__owmFirst).toBeUndefined();
  expect(drawn).toEqual([]);
  // `speed` and `bench` time when a search box can be seen: not this hidden one
  expect(field()).not.toBeNull();
  expect(document.querySelector(SEARCH_BOX)).toBeNull();
});

test("reopens near the default view where it was left", async () => {
  await openPage({ url: "/#map=6.1/51.6/9.1" });
  expect(camera().zoom).toBeCloseTo(6.1);
  expect(camera().center[0]).toBeCloseTo(9.1);
  expect(camera().center[1]).toBeCloseTo(51.6);
});

test("follows a finger, and draws anew with room on every side when it rests", async () => {
  const element = await openPage();
  expect([element.scrollLeft, element.scrollTop]).toEqual([ROOM, ROOM]);
  drawn = [];
  touch(element, "touchstart", [300, 400]);
  scroll(element, 100, 0);
  // 100 px at this zoom, exactly: the app's map must not jump
  const degrees = (100 / (512 * 2 ** 5.6)) * 360;
  expect(camera().center[0]).toBeCloseTo(8.6 + degrees, 6);
  expect(window.__owmFirst?.active()).toBe(true);
  touch(element, "touchend");
  element.dispatchEvent(new Event("scrollend"));
  expect(window.__owmFirst?.active()).toBe(false);
  expect([element.scrollLeft, element.scrollTop]).toEqual([ROOM, ROOM]);
  expect(camera().center[0]).toBeCloseTo(8.6 + degrees, 6);
  // the picture is pushed along, and what is new gets drawn after that
  expect(drawn).toContain("drawImage");
  await waitFor(() => expect(drawn).toContain("fill"));
});

test("zooms around the middle of two fingers", async () => {
  const element = await openPage();
  touch(element, "touchstart", [100, 419.5], [312, 419.5]);
  touch(element, "touchmove", [47, 419.5], [365, 419.5]);
  touch(element, "touchend");
  expect(camera().zoom).toBeCloseTo(5.6 + Math.log2(318 / 212));
  // around the screen's middle: the centre stays
  expect(camera().center[0]).toBeCloseTo(8.6);
});

const COLOGNE = {
  type: "FeatureCollection",
  features: [
    {
      geometry: { type: "Point", coordinates: [6.9, 50.9] },
      type: "Feature",
      properties: {
        name: "Köln",
        country: "Deutschland",
        osm_type: "R",
        osm_id: 62578,
        osm_key: "place",
        osm_value: "city",
        extent: [6.77, 51.08, 7.16, 50.83],
      },
    },
  ],
};
/** Holds the start page's clock: how long the app takes to open must not count as a pause. */
function holdClock() {
  let time = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  return {
    pass(ms: number) {
      time += ms;
    },
  };
}
const field = () => document.querySelector<HTMLInputElement>("#first-search input");
function type(text: string) {
  const input = field() as HTMLInputElement;
  input.focus();
  input.value = text;
  input.setSelectionRange(text.length, text.length);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("finds a place before the app is there, and opens it with the app", async () => {
  await openPage();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return Response.json(COLOGNE);
  });
  type("Köln");
  const option = await waitFor(() => {
    const found = document.querySelector<HTMLElement>("#first-list [role=option]");
    expect(found?.textContent).toBe("KölnDeutschland");
    return found as HTMLElement;
  });
  expect(asked).toHaveLength(1);
  // no more of where somebody looks than the app sends for this
  expect(new URLSearchParams(asked[0]?.split("?")[1]).get("lon")).toBe("8.6");
  option.click();
  expect(location.search).toContain("place=6.9%2C50.9");
  expect(location.search).toContain("osm=r62578");
});

test("the first box opens the station once, even when its historic listing comes first", async () => {
  await openPage();
  const extra = { wikidata: "Q704354" };
  const features = [
    {
      geometry: { coordinates: [13.731467, 51.040393] },
      properties: {
        name: "Dresden Hauptbahnhof",
        osm_type: "W",
        osm_id: 22764481,
        osm_key: "historic",
        osm_value: "railway_station",
        extra,
      },
    },
    {
      geometry: { coordinates: [13.732077, 51.040245] },
      properties: {
        name: "Dresden Hbf",
        osm_type: "N",
        osm_id: 25397500,
        osm_key: "railway",
        osm_value: "station",
        extra,
      },
    },
  ];
  vi.stubGlobal("fetch", async () => Response.json({ features }));
  type("Dresden Hauptbahnhof");
  const rows = () => document.querySelectorAll<HTMLElement>("#first-list [role=option]");
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]?.textContent).toBe("Dresden Hbf");
  rows()[0]?.click();
  expect(location.search).toContain("osm=n25397500");
  expect(location.search).toContain("cat=railway%3Dstation");
});

test("Enter before the results opens the best one for what is typed", async () => {
  await openPage();
  const answers: Array<() => void> = [];
  vi.stubGlobal("fetch", (url: string) => {
    const name = new URLSearchParams(url.split("?")[1]).get("q") as string;
    const [feature] = COLOGNE.features;
    const found = { ...feature, properties: { ...feature?.properties, name } };
    return new Promise((resolve) =>
      answers.push(() => resolve(Response.json({ features: [found] }))),
    );
  });
  type("Kö");
  await waitFor(() => expect(answers).toHaveLength(1));
  answers[0]?.();
  await waitFor(() => expect(document.querySelector("#first-list [role=option]")).not.toBeNull());
  type("Köln");
  document.querySelector("#first-search")?.dispatchEvent(new Event("submit"));
  expect(location.search).toBe("");
  expect(answers).toHaveLength(2);
  answers[1]?.();
  await waitFor(() => expect(location.search).toContain("name=K%C3%B6ln"));

  // Enter while the request is already on its way: asked once
  type("Bonn");
  await waitFor(() => expect(answers).toHaveLength(3));
  document.querySelector("#first-search")?.dispatchEvent(new Event("submit"));
  expect(answers).toHaveLength(3);
  answers[2]?.();
  await waitFor(() => expect(location.search).toContain("name=Bonn"));
});

test("Enter on a named railway station waits for the app's city lookup", async () => {
  await openPage();
  holdClock();
  const early = vi.fn(async () => Response.json(COLOGNE));
  vi.stubGlobal("fetch", early);
  type("Varna railway station");
  document.querySelector("#first-search")?.dispatchEvent(new Event("submit"));
  expect(early).not.toHaveBeenCalled();
  const station = {
    geometry: { type: "Point", coordinates: [27.912, 43.198] },
    properties: {
      name: "Varna",
      osm_type: "N",
      osm_id: 1,
      osm_key: "railway",
      osm_value: "station",
    },
  };
  const app = await openApp("/", {
    mobile: true,
    routes: {
      "/api/search/*": (r) => {
        const params = new URL(r.url).searchParams;
        return { features: params.get("osm_tag") === "railway:station" ? [station] : [] };
      },
    },
  });
  await waitFor(() => expect(app.$(".place-card")?.textContent).toContain("Varna"));
  expect(location.search).toContain("osm=n1");
});

test("an answer that comes after the choice brings no list", async () => {
  await openPage();
  const answers: Array<(found: unknown) => void> = [];
  const json = vi.fn(async () => COLOGNE);
  vi.stubGlobal("fetch", () => new Promise((resolve) => answers.push(resolve)));
  const option = () => document.querySelector<HTMLElement>("#first-list [role=option]");
  type("Köl");
  await waitFor(() => expect(answers).toHaveLength(1));
  answers[0]?.({ json });
  await waitFor(() => expect(option()).not.toBeNull());
  type("Köln");
  await waitFor(() => expect(answers).toHaveLength(2));
  option()?.click();
  expect(option()).toBeNull();
  answers[1]?.({ json });
  await waitFor(() => expect(json).toHaveBeenCalledTimes(2));
  await new Promise((done) => setImmediate(done));
  expect(option()).toBeNull();
});

test("without a connection the old list goes, so the app can say what is wrong", async () => {
  await openPage();
  vi.stubGlobal("fetch", async () => Response.json(COLOGNE));
  const options = () => document.querySelectorAll("#first-list [role=option]").length;
  type("Köl");
  await waitFor(() => expect(options()).toBe(1));
  vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
  type("Köln");
  await waitFor(() => expect(options()).toBe(0));
});

test("a place chosen in the old list opens in the app that has arrived meanwhile", async () => {
  await openPage();
  const clock = holdClock();
  type("Köln");
  const app = await openApp("/", { mobile: true, routes: { "/api/search/*": COLOGNE } });
  const option = await waitFor(() => {
    const found = document.querySelector<HTMLElement>("#first-list [role=option]");
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  // the list stays while somebody may be about to tap it, however long ago they typed
  clock.pass(10_000);
  const change = vi.fn();
  window.__owmFirst?.search.whenQuiet(change);
  expect(change).not.toHaveBeenCalled();
  await act(async () => option.click());
  await waitFor(() => expect(app.$(".place-card")?.textContent).toContain("Köln"));
  await waitFor(() => expect(app.map.getCenter().lng).toBeCloseTo(6.95, 0));
  await waitFor(() => expect(location.search).not.toContain("extent"));
  // all of the town, as from the app's own list
  expect(app.map.moves.map(({ kind }) => kind)).toContain("fitBounds");
  await waitFor(() => expect(app.$("#first-search")).toBeNull());
});

test("a keyboard that opens doesn't bring the app's map before it has drawn", async () => {
  await openPage();
  vi.spyOn(FakeMap.prototype, "settle").mockImplementation(() => {});
  const app = await openApp("/", { mobile: true });
  const shown = () => app.$(".map")?.dataset.shown !== undefined;
  await act(async () => void app.map.resize());
  expect(shown()).toBe(false);
  // but what the app itself shows is seen at once
  await act(async () => void app.map.jumpTo({ center: [13.4, 52.5], zoom: 12 }));
  expect(shown()).toBe(true);
  await waitFor(() => expect(window.__owmFirst).toBeUndefined());
});

test.each([
  ["just now", 0],
  ["long ago, on a slow phone", 10_000],
])("the app's map takes over the view, its search box what was typed %s", async (_, ago) => {
  const element = await openPage();
  touch(element, "touchstart", [300, 400]);
  scroll(element, 60, 0);
  const seen = camera();
  const clock = holdClock();
  type("Kö");
  clock.pass(ago);
  const fades = vi.spyOn(Element.prototype, "animate");
  // the start page's box finds nothing: it has no list to stay for
  const answer = (request: Request) => (request.url.includes("limit=5") ? {} : COLOGNE);
  const app = await openApp("/", { mobile: true, routes: { "/api/search/*": answer } });
  const { lng, lat } = app.map.getCenter();
  expect(lng).toBeCloseTo(seen.center[0], 6);
  expect(lat).toBeCloseTo(seen.center[1], 6);
  if (!ago) {
    // while somebody types the keyboard stays with its box: a phone's loses a key as it changes
    expect(document.activeElement).toBe(field());
    clock.pass(2000);
  }
  await waitFor(() => expect(app.$<HTMLInputElement>(".search-bar input")?.value).toBe("Kö"));
  expect(document.activeElement).toBe(app.$(".search-bar input"));
  await waitFor(() => expect(app.$(".place-results [role=option]")).not.toBeNull());
  await waitFor(() => expect(app.$("#first-search")).toBeNull());

  // the finger is still down: it moves the app's map too, which is shown by now
  expect(window.__owmFirst).toBeDefined();
  expect(app.$(".map")?.dataset.shown).toBeDefined();
  // at once: in a fade the names of both would be seen, a little apart
  expect(fades.mock.contexts).not.toContain(app.$(".map"));
  await act(async () => scroll(element, 40, 0));
  expect(app.map.getCenter().lng).toBeCloseTo(camera().center[0], 6);
  await act(async () => {
    touch(element, "touchend");
    element.dispatchEvent(new Event("scrollend"));
  });
  await waitFor(() => expect(window.__owmFirst).toBeUndefined());
  expect(app.$("#first-map")).toBeNull();
});

test.each([
  ["Settings", ".settings-group"],
  ["Saved places", ".saved-panel"],
  ["Directions", ".directions"],
])("%s pressed before the app is there opens it with the app", async (name, view) => {
  await openPage();
  const buttons = [...document.querySelectorAll<HTMLElement>("#first-bar button")];
  const button = buttons.find((b) => b.ariaLabel === name);
  expect(button).toBeDefined();
  button?.click();
  const app = await openApp("/", { mobile: true });
  await waitFor(() => expect(app.$(view)).not.toBeNull());
});

test("without WebGL the start map goes: it couldn't follow what the app shows", async () => {
  await openPage();
  vi.spyOn(FakeMap.prototype, "setStyle").mockImplementation(() => {
    throw new Error("Failed to initialize WebGL");
  });
  const app = await openApp("/", { mobile: true });
  await waitFor(() => expect(app.$("[role=alert]")?.textContent).toContain("WebGL"));
  expect(window.__owmFirst).toBeUndefined();
  expect(app.$("#first-map")).toBeNull();
});

test("the app starts once the start map has been on the screen", async () => {
  const load = vi.fn();
  const run = new Function("load", startApp("/assets/main-A.js").replace("import(", "load("));
  // no start map: at once
  run(load);
  expect(load).toHaveBeenCalledWith("/assets/main-A.js");
  load.mockClear();
  await openPage();
  run(load);
  expect(load).not.toHaveBeenCalled();
  await waitFor(() => expect(load).toHaveBeenCalled());
});
