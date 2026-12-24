/**
 * The start map: runs from the page itself, before any file of the app has arrived, and draws the
 * view most visits begin with. It can be moved at once. The app's own map takes over from it
 * (handover.ts) when it has drawn the same view.
 *
 * Built into index.html by first-plugin.ts, so every byte here is one before the first picture.
 */
import { DEFAULT_VIEW } from "../map/defaultView.ts";
import { type Camera, Drawing, type FirstLayer, WORLD } from "./draw.ts";
import { type Gestures, listen, ROOM } from "./gestures.ts";
import { type FirstSearch, startSearch } from "./search.ts";

/** Put here by the build. */
declare const FIRST_STYLE: { light: FirstLayer[]; dark: FirstLayer[] };

export interface FirstMap {
  /** Something is on the screen. */
  painted: boolean;
  camera(): { center: [lon: number, lat: number]; zoom: number };
  /** A finger is on the map, or it still glides. */
  active(): boolean;
  /** Calls this whenever the camera has moved, and when a movement is over. */
  follow(moved: () => void, ended: () => void): void;
  /** The app's map covers this one: only the gestures go on. */
  hide(): void;
  remove(): void;
  search: FirstSearch;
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
/** The zooms its detail is enough for: the app's map has more from 6 on. */
const ZOOMS = [DEFAULT_VIEW.zoom - 0.4, 6.6] as const;

const mercatorY = (lat: number) =>
  0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);

/** The view the page opens with, if the start map can draw it: the default, or one near it. */
function firstView(): Camera | undefined {
  let { zoom } = DEFAULT_VIEW;
  let [lon, lat] = DEFAULT_VIEW.center;
  if (location.hash) {
    // no more in it than the place: a turned or tilted map waits for the app
    const [, z, y, x] = /^#map=([\d.]+)\/(-?[\d.]+)\/(-?[\d.]+)$/.exec(location.hash) ?? [];
    if (!z) return;
    [zoom, lat, lon] = [Number(z), Number(y), Number(x)];
  }
  const camera = { x: lon / 360 + 0.5, y: mercatorY(lat), zoom };
  const limited = { ...camera };
  limit(limited);
  const off = Math.max(
    Math.abs(limited.x - camera.x) * WORLD(zoom),
    Math.abs(limited.y - camera.y) * WORLD(zoom),
  );
  return zoom >= ZOOMS[0] && zoom <= ZOOMS[1] && off < 1 ? camera : undefined;
}

/** Keeps the screen where something is drawn. */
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
  // the default view and those near it, on a phone. Everything else waits for the app, as before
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
    return;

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
  html.dataset.first = "";

  const canvas = document.createElement("canvas");
  element.append(canvas);
  const context = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D;
  const drawing = new Drawing(
    FIRST_STYLE[dark ? "dark" : "light"],
    language,
    '"Noto Sans", Roboto, system-ui, sans-serif',
  );
  let moved = () => {};
  let ended = () => {};
  let hidden = false;
  let gestures: Gestures | undefined;
  const draw = (middle: Camera) => {
    if (hidden) return;
    const width = element.clientWidth + 2 * ROOM;
    const height = element.clientHeight + 2 * ROOM;
    const ratio = devicePixelRatio;
    const size = [Math.round(width * ratio), Math.round(height * ratio)] as const;
    if (canvas.width !== size[0] || canvas.height !== size[1]) [canvas.width, canvas.height] = size;
    canvas.style.transform = "";
    drawing.draw(context, middle, width, height, ratio);
  };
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
    hide() {
      hidden = true;
    },
    remove() {
      removeEventListener("resize", resized);
      gestures?.stop();
      document.getElementById("first")?.remove();
      delete html.dataset.first;
      delete window.__owmFirst;
      delete window.__owmFirstData;
    },
    search: startSearch(texts[language] as Texts, language, () => first.camera()),
  };
  window.__owmFirst = first;
  addEventListener("resize", resized);

  window.__owmFirstData = (base64) => {
    const text = atob(base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
    drawing.add(bytes, ...OVERVIEW, 5);
    gestures = listen({
      element,
      camera,
      limit,
      draw,
      stretch(scale, x, y) {
        canvas.style.transformOrigin = `${x}px ${y}px`;
        canvas.style.transform = `scale(${scale})`;
      },
      moved: () => moved(),
      ended: () => ended(),
    });
    first.painted = true;
  };
}

declare global {
  interface Window {
    __owmFirst?: FirstMap;
    __owmFirstData?: (base64: string) => void;
  }
}

declare const FIRST_TEXTS: Record<string, Texts>;
start(FIRST_TEXTS);
