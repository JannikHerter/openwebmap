/**
 * The start map: runs from the page itself, before any file of the app has arrived, and draws the
 * view most visits begin with. It can be moved at once. The app's own map takes over from it
 * (handover.ts) when it has drawn the same view.
 *
 * Built into index.html by first-plugin.ts, so every byte here is one before the first picture.
 */
import { savesData } from "../lib/http.ts";
import { DEFAULT_VIEW } from "../map/defaultView.ts";
import { loadApp } from "./app.ts";
import type { Ranges } from "./archive.ts";
import { type Camera, Drawing, type FirstLayer, WORLD } from "./draw.ts";
import { type Gestures, listen } from "./gestures.ts";
import { type FirstSearch, startSearch } from "./search.ts";
import { sheetOn } from "./sheet.ts";
import { tilesOf } from "./tiles.ts";

/** Put here by the build. */
declare const FIRST_STYLE: { light: FirstLayer[]; dark: FirstLayer[] };

export interface FirstMap {
  /** A frame with the map has been on the screen. */
  painted: boolean;
  camera(): { center: [lon: number, lat: number]; zoom: number };
  /** A finger is on the map, or it still glides. */
  active(): boolean;
  /** Calls this whenever the camera has moved, and when a movement is over. */
  follow(moved: () => void, ended: () => void): void;
  /** The app's map covers this one: only the gestures go on. */
  hide(): void;
  /** The search box removes itself. */
  remove(): void;
  search: FirstSearch;
  /** What it has downloaded of the basemap, for the app. */
  ranges: Ranges;
}

const stored = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(`owm:${key}`) ?? "null");
  } catch {
    return null;
  }
};

/** The tile that covers what is drawn (scripts/first-map.ts). */
const OVERVIEW = [3, 4, 2] as const;
/** … and its part with something in it, in the world's square. */
const AREA = { left: 16.23 / 32, top: 9.81 / 32, right: 17.3 / 32, bottom: 11.53 / 32 };
/** How long the app's files wait for the first tile. */
const PATIENCE_MS = 1500;
/** The zooms its detail is enough for: the app's map has more from 6 on. */
const ZOOMS = [DEFAULT_VIEW.zoom - 0.4, 6.6] as const;

const mercatorY = (lat: number) =>
  0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);

/** The view the page opens with. A turned or tilted map waits for the app. */
function firstView(): Camera | undefined {
  let { zoom } = DEFAULT_VIEW;
  let [lon, lat] = DEFAULT_VIEW.center;
  if (location.hash) {
    const [, z, y, x] = /^#map=([\d.]+)\/(-?[\d.]+)\/(-?[\d.]+)$/.exec(location.hash) ?? [];
    if (!z) return;
    [zoom, lat, lon] = [Number(z), Number(y), Number(x)];
  }
  return { x: lon / 360 + 0.5, y: mercatorY(lat), zoom };
}

/** The app's files are on the device: its own map comes a moment later. */
function appIsHere(): boolean {
  const [visit] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return visit?.type === "reload" || !!navigator.serviceWorker?.controller;
}

/** The page brings all of this view with it: the default one, or one near it. */
function isBrought(camera: Camera): boolean {
  const limited = { ...camera };
  limit(limited);
  const world = WORLD(camera.zoom);
  return (
    camera.zoom <= ZOOMS[1] &&
    limited.zoom === camera.zoom &&
    Math.abs(limited.x - camera.x) * world < 1 &&
    Math.abs(limited.y - camera.y) * world < 1
  );
}

/** Keeps the screen where the page brings something to draw. */
function limit(camera: Camera): void {
  camera.zoom = Math.max(ZOOMS[0], Math.min(DEFAULT_VIEW.zoom + 3, camera.zoom));
  const world = WORLD(camera.zoom);
  const [x, y] = [innerWidth / 2 / world, innerHeight / 2 / world];
  camera.x = Math.max(AREA.left + x, Math.min(AREA.right - x, camera.x));
  camera.y = Math.max(AREA.top + y, Math.min(AREA.bottom - y, camera.y));
}

export interface Texts {
  searchPlaceholder: string;
  settings: string;
  directions: string;
}

function start(texts: Record<string, Texts>) {
  const html = document.documentElement;
  const element = document.getElementById("first-map");
  // on a phone, without a place or a route to show. Those wait for the app, as before
  const layers = stored("map-layers") as Record<string, unknown> | null;
  const camera = firstView();
  if (
    !element ||
    !camera ||
    location.search ||
    innerWidth >= 768 ||
    innerHeight > 1024 ||
    (layers && (layers.globe || layers.terrain || (layers.base ?? "map") !== "map"))
  )
    return loadApp();
  const brought = isBrought(camera);
  const here = appIsHere();
  // the same as map/startup.ts asks before it downloads ahead. And with the app on the device its
  // own map is there before this one would be
  if (!brought && (camera.zoom < 5 || !navigator.onLine || savesData() || here)) return loadApp();

  const theme = stored("theme");
  const dark =
    theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  const chosen = stored("language");
  const language =
    [chosen, ...navigator.languages]
      .map((l) => String(l).toLowerCase().split("-")[0] ?? "")
      .find((l) => texts[l]) ?? "en";
  html.dataset.theme = dark ? "dark" : "light";
  html.lang = language;
  html.dir = language === "ar" ? "rtl" : "ltr";

  const drawing = new Drawing(
    FIRST_STYLE[dark ? "dark" : "light"],
    language,
    '"Noto Sans", Roboto, system-ui, sans-serif',
  );
  let moved = () => {};
  let ended = () => {};
  let gestures: Gestures | undefined;
  // until there is something to draw. A canvas would be black
  element.style.background = drawing.background;
  const ranges: Ranges = new Map();
  const sheet = sheetOn(drawing, element, !brought ? "now" : here ? "finger" : "idle");
  const resized = () => gestures?.resized();
  const first: FirstMap = {
    painted: false,
    camera: () => ({
      center: [
        (camera.x - 0.5) * 360,
        (Math.atan(Math.sinh((0.5 - camera.y) * 2 * Math.PI)) * 180) / Math.PI,
      ],
      zoom: camera.zoom,
    }),
    active: () => gestures?.active ?? false,
    follow(onMove, onEnd) {
      moved = onMove;
      ended = onEnd;
    },
    hide: sheet.stop,
    remove() {
      // once, though React's StrictMode starts two maps that take over
      if (window.__owmFirst !== first) return;
      removeEventListener("resize", resized);
      gestures?.stop();
      sheet.stop();
      tiles?.stop();
      // not the search box: somebody may be typing in it (handover.ts)
      element.remove();
      document.getElementById("first-credit")?.remove();
      delete html.dataset.first;
      delete window.__owmFirst;
      delete window.__owmFirstData;
    },
    ranges,
    search: startSearch(texts[language] as Texts, language, () => first.camera()),
  };
  window.__owmFirst = first;
  // only now: this hides the page's boot screen and the app's map until it takes over
  html.dataset.first = "";
  document.getElementById("first")?.classList.add("on");
  const begin = () => {
    const { zoom } = camera;
    gestures = listen({
      element,
      camera,
      limit: brought
        ? limit
        : (c) => {
            c.zoom = Math.max(zoom - 1, Math.min(zoom + 1.5, c.zoom));
          },
      draw: sheet.draw,
      stretch: sheet.stretch,
      moved() {
        sheet.hurry();
        moved();
      },
      ended() {
        tiles?.load().catch(() => {});
        ended();
      },
    });
    // the frame with it, and then the task after that
    requestAnimationFrame(() => {
      setTimeout(() => {
        first.painted = true;
      });
    });
  };
  const tiles = brought
    ? undefined
    : tilesOf(ranges, camera, element, (z, x, y, bytes) => {
        const size = drawing.add(bytes, z, x, y, Math.floor(camera.zoom));
        if (gestures) sheet.refresh(x * size, y * size, size);
        else {
          begin();
          loadApp();
        }
      });
  if (tiles) {
    tiles.load().then(loadApp, loadApp);
    setTimeout(loadApp, PATIENCE_MS);
  }
  addEventListener("resize", resized);

  window.__owmFirstData = (text) => {
    if (!brought) return;
    // downloads while this draws
    loadApp();
    // `asText` in first-plugin.ts: a byte is what is left of a character's number
    drawing.add(
      Uint8Array.from(text, (c) => c.charCodeAt(0)),
      ...OVERVIEW,
      5,
    );
    begin();
  };
}

declare global {
  interface Window {
    __owmFirst?: FirstMap;
    __owmFirstData?: (text: string) => void;
  }
}

declare const FIRST_TEXTS: Record<string, Texts>;
start(FIRST_TEXTS);
