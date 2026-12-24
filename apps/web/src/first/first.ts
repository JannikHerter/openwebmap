/**
 * The start map: runs from the page itself, before any file of the app has arrived, and draws the
 * view most visits begin with. It can be moved at once. The app's own map takes over from it
 * (handover.ts) when it has drawn the same view.
 *
 * Built into index.html by first-plugin.ts, so every byte here is one before the first picture.
 */
import { type Camera, Drawing, type FirstLayer, WORLD } from "./draw.ts";
import { type Gestures, listen } from "./gestures.ts";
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

/** Tiles of zoom 5 around the default view (scripts/first-map.ts), as one of zoom 4. */
const OVERVIEW = [4, 8, 5] as const;
const CENTER = [8.6, 51.3] as const;
const ZOOM = 5.6;

const mercatorY = (lat: number) =>
  0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);

export interface Texts {
  searchPlaceholder: string;
  settings: string;
  directions: string;
}

function start(texts: Record<string, Texts>) {
  const html = document.documentElement;
  const element = document.getElementById("first-map");
  // the default view on a phone. Everything else waits for the app, as before
  const layers = stored("map-layers") as Record<string, unknown> | null;
  if (
    !element ||
    location.search ||
    location.hash ||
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
  const camera: Camera = { x: CENTER[0] / 360 + 0.5, y: mercatorY(CENTER[1]), zoom: ZOOM };
  const initial = { ...camera };

  let moved = () => {};
  let ended = () => {};
  let hidden = false;
  let frame = 0;
  const draw = () => {
    frame = 0;
    if (hidden) return;
    const { clientWidth: width, clientHeight: height } = element;
    const ratio = devicePixelRatio;
    if (
      canvas.width !== Math.round(width * ratio) ||
      canvas.height !== Math.round(height * ratio)
    ) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    drawing.draw(context, camera, width, height, ratio);
  };
  const redraw = () => {
    frame ||= requestAnimationFrame(draw);
  };
  let gestures: Gestures | undefined;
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
      removeEventListener("resize", redraw);
      gestures?.stop();
      document.getElementById("first")?.remove();
      delete html.dataset.first;
      delete window.__owmFirst;
    },
    search: startSearch(texts[language] as Texts, language, () => first.camera()),
  };
  window.__owmFirst = first;
  addEventListener("resize", redraw);

  window.__owmFirstData = (base64) => {
    const text = atob(base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
    drawing.add(bytes, ...OVERVIEW, 5);
    draw();
    first.painted = true;
    gestures = listen(
      element,
      camera,
      () => {
        // what is drawn here ends not far from the screen's edge
        camera.zoom = Math.max(ZOOM - 0.6, Math.min(ZOOM + 3, camera.zoom));
        const far = 500 / WORLD(ZOOM);
        camera.x = Math.max(initial.x - far, Math.min(initial.x + far, camera.x));
        camera.y = Math.max(initial.y - far, Math.min(initial.y + far, camera.y));
        redraw();
        moved();
      },
      () => ended(),
    );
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
