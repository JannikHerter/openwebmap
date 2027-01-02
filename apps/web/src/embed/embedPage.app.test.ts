// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { BUILT_IN_REGION, REGION_PATH } from "@openwebmap/shared/served-region";
import { expect, onTestFinished, test, vi } from "vitest";
import { LABELS_START_LAYER } from "../map/style.ts";
import { act, screen, waitFor } from "../test/app.tsx";
import { FakeMap, fakeMapLibre } from "../test/fakeMap.ts";

const EUROPE = [-24, 34, 46, 71];

/** The embeddable map (/embed): a page of its own, without the app (so not `openApp`). */
async function openEmbed(
  url: string,
  { dark = false, storage = true, region = {}, down = false } = {},
) {
  vi.resetModules();
  vi.doMock("maplibre-gl", () => fakeMapLibre);
  FakeMap.made = [];
  localStorage.clear();
  if (down) localStorage.setItem("owm:region", JSON.stringify({ ...BUILT_IN_REGION, ...region }));
  const { happyDOM } = window as unknown as { happyDOM: { setURL(url: string): void } };
  happyDOM.setURL(`http://localhost:5173${url}`);
  document.body.innerHTML = '<div id="embed"></div>';
  document.documentElement.removeAttribute("data-theme");
  const scheme = Object.assign(new EventTarget(), { matches: dark });
  vi.stubGlobal("matchMedia", () => scheme);
  const fetched = vi.fn(async (url: string) =>
    url === REGION_PATH && !down
      ? Response.json({ ...BUILT_IN_REGION, bounds: EUROPE, ...region })
      : new Response("", { status: 503 }),
  );
  vi.stubGlobal("fetch", fetched);
  const stored = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  onTestFinished(() => {
    if (stored) Object.defineProperty(globalThis, "localStorage", stored);
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });
  if (!storage)
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
  await import("./main.ts");
  await waitFor(() => expect(document.querySelector(".embed-map[data-ready]")).not.toBeNull());
  return {
    map: FakeMap.made[0] as FakeMap,
    fetched,
    title: () => document.querySelector(".embed-title")?.textContent,
    theme: () => document.documentElement.dataset.theme,
    setDark: (matches: boolean) =>
      act(async () => {
        Object.assign(scheme, { matches }).dispatchEvent(new Event("change"));
      }),
  };
}

const linkTo = (name: string) => screen.getByRole<HTMLAnchorElement>("link", { name });
const href = (name: string) => new URL(linkTo(name).href);
const DOM = "/embed?place=6.958300,50.941300&name=K%C3%B6lner%20Dom&osm=w4532022";
const LINE: [number, number][] = [
  [6.9603, 50.9375],
  [6.9, 51.05],
  [6.8, 51.15],
  // The road ends just short of the chosen destination.
  [6.774, 51.2273],
];
const ROUTE = `/embed?dir=6.9603,50.9375;6.7735,51.2277&names=K%C3%B6ln|D%C3%BCsseldorf&mode=auto&shape=${encodeURIComponent(encodePolyline(LINE, 5))}`;

test("tiles by address only from the server's own answer, not as the app remembers them", async () => {
  const basemap = { path: "/tiles/basemap/1a2b", minzoom: 0, maxzoom: 15 };
  const named = async () =>
    (await import("../map/pmtiles.ts")).namedTiles("http://localhost:5173/tiles/basemap.pmtiles");
  const region = { tiles: { basemap } };
  await openEmbed(DOM, { region });
  await expect.poll(named).toEqual(basemap);

  const { fetched } = await openEmbed(DOM, { region, down: true });
  await waitFor(() => expect(fetched).toHaveBeenCalledWith(REGION_PATH, expect.anything()));
  expect((await import("../lib/servedRegion.ts")).servedTiles()).toEqual(region.tiles);
  expect(await (await import("../lib/servedRegion.ts")).refreshRegion()).toBe(false);
  expect(await named()).toBeUndefined();
});

test("a place: its pin, its name, links into the app, and nothing stored", async () => {
  const { map, title } = await openEmbed(DOM);
  expect(title()).toBe("Kölner Dom");
  expect(document.querySelectorAll(".marker.pin")).toHaveLength(1);
  // none of the app: no search, no panels
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(document.querySelector(".panel, .sheet")).toBeNull();

  expect(linkTo("View larger map").target).toBe("_blank");
  const larger = href("View larger map");
  expect(larger.pathname).toBe("/");
  expect(larger.searchParams.get("place")).toBe("6.958300,50.941300");
  expect(larger.searchParams.get("osm")).toBe("w4532022");
  expect(href("Directions").searchParams.get("dir")).toBe(";6.958300,50.941300");
  // opens where the visitor looks
  map.jumpTo({ center: [6.97, 50.95], zoom: 13 });
  expect(href("View larger map").hash).toMatch(/^#map=13(\.0+)?\/50\.950*\/6\.970*$/);
  // the server's region holds here too, without being kept
  await waitFor(() => expect(map.maxBounds?.getEast()).toBeGreaterThan(46));
  expect(localStorage).toHaveLength(0);
});

test("an embedded rough place warns and opens directions to an approximate destination", async () => {
  const { title } = await openEmbed("/embed?place=6.9,50.9&name=Caf%C3%A9&approx=1");
  expect(title()).toContain("Approximate position");
  expect(href("Directions").searchParams.get("approx")).toBe("1");
});

test("a route draws the line from its link without asking the router", async () => {
  const { map, title, fetched } = await openEmbed(ROUTE);
  expect(title()).toBe("Köln → Düsseldorf");
  expect(document.querySelectorAll(".marker.start, .marker.pin.end")).toHaveLength(2);
  expect(map.getSource("embed-route").data.geometry.coordinates).toEqual(LINE);
  expect(map.getCenter().lng).toBeCloseTo((6.9603 + 6.7735) / 2, 6);
  expect(map.getCenter().lat).toBeCloseTo((50.9375 + 51.2277) / 2, 6);
  const larger = href("View larger map");
  expect(larger.searchParams.get("dir")).toBe("6.9603,50.9375;6.7735,51.2277");
  expect(larger.searchParams.has("shape")).toBe(false);
  // the app fits the whole trip itself, wherever the visitor looks
  map.jumpTo({ zoom: 13 });
  expect(href("View larger map").hash).toBe("");
  expect(fetched.mock.calls.filter(([url]) => url !== REGION_PATH)).toEqual([]);
});

test("resizing a route keeps the view the visitor picked or the link specified", async () => {
  const { map } = await openEmbed(ROUTE);
  map.zoomIn({}, { originalEvent: new MouseEvent("click") });
  const zoom = map.getZoom();
  map.height = 300;
  map.resize();
  expect(map.getZoom()).toBe(zoom);

  const { map: linked } = await openEmbed(`${ROUTE}#map=12/51/6.9`);
  linked.height = 300;
  linked.resize();
  expect(linked.getZoom()).toBe(12);
  expect(linked.getCenter().toArray()).toEqual([6.9, 51]);
});

test("the route stays below the labels when the visitor's colour scheme changes", async () => {
  const { map, setDark, theme } = await openEmbed(ROUTE);
  const background = () => JSON.stringify(map.layers[0]?.paint);
  const lineBelowLabels = () => {
    const [line, labels] = ["embed-route-line", LABELS_START_LAYER].map((id) =>
      map.getLayersOrder().indexOf(id),
    ) as [number, number];
    return line >= 0 && line < labels;
  };
  const light = background();
  expect(theme()).toBe("light");
  expect(lineBelowLabels()).toBe(true);
  await setDark(true);
  expect(theme()).toBe("dark");
  expect(background()).not.toBe(light);
  expect(lineBelowLabels()).toBe(true);
});

test("the snippet can set the colours, whatever the visitor's are", async () => {
  const { theme, setDark } = await openEmbed(`${DOM}&theme=dark`);
  expect(theme()).toBe("dark");
  await setDark(false);
  expect(theme()).toBe("dark");
});

test("loads when the browser blocks its storage (third-party cookies off)", async () => {
  const { title } = await openEmbed(DOM, { storage: false });
  expect(() => localStorage.length).toThrow();
  expect(title()).toBe("Kölner Dom");
  linkTo("View larger map");
});
