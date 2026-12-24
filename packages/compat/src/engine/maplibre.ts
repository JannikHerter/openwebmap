import "maplibre-gl/dist/maplibre-gl.css";
import * as gl from "maplibre-gl";
import { pmtilesTile } from "../../../../apps/web/src/map/pmtiles.ts";
import { syncPixelRatio, usesSoftwareRendering } from "../../../../apps/web/src/map/software.ts";
import { buildStyle } from "../../../../apps/web/src/map/style.ts";
import type { Camera, CreateEngine, Engine, Look } from "../map/engine.ts";
import { restyle } from "./restyle.ts";
import workerUrl from "./worker.ts?worker&url";

/**
 * The base map, drawn by MapLibre with our style and tiles. A file of its own, loaded behind the
 * script the site includes.
 */

/** A worker's script has to come from the page's own origin: a tiny local one imports ours. */
function localWorker(url: string): string {
  const absolute = new URL(url, import.meta.url).href;
  if (new URL(absolute).origin === window.location.origin) return absolute;
  return URL.createObjectURL(
    new Blob([`import ${JSON.stringify(absolute)};`], { type: "text/javascript" }),
  );
}

let ready = false;
function prepare() {
  if (ready) return;
  ready = true;
  gl.setWorkerUrl(localWorker(workerUrl));
  gl.setWorkerCount(Math.min(4, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2))));
  gl.addProtocol("pmtiles", pmtilesTile);
}

const LANGUAGES = new Set([
  "en",
  "de",
  "nl",
  "fr",
  "tr",
  "ar",
  "es",
  "it",
  "pl",
  "pt",
  "cs",
  "da",
  "sv",
]);

/** Never settled by MapLibre: our zoom is one more than its. */
const view = (c: Camera): gl.CameraOptions => ({
  center: [c.lng, c.lat],
  zoom: c.zoom - 1,
  bearing: c.heading,
  pitch: c.tilt,
});

export const createEngine: CreateEngine = ({
  origin,
  language,
  host,
  camera,
  gestures,
  look,
  minZoom,
  maxZoom,
  events,
}) => {
  prepare();
  let current = camera;
  const map = new gl.Map({
    container: host,
    ...view(camera),
    minZoom: minZoom - 1,
    maxZoom: Math.min(24, maxZoom - 1),
    attributionControl: false,
    fadeDuration: 150,
    // the view decides what is allowed (view.ts): a small map of the whole world has bars
    transformConstrain: (center, zoom) => ({ center, zoom }),
    cooperativeGestures: gestures.cooperative,
  });
  const lite = usesSoftwareRendering(map.getCanvas());
  syncPixelRatio(map, lite);

  const style = (l: Look) => {
    const lang = language.slice(0, 2).toLowerCase();
    const base = buildStyle({
      dark: l.dark,
      base: "map",
      terrain: l.base === "terrain",
      terrain3d: false,
      lite,
      origin: origin,
      lang: LANGUAGES.has(lang) ? lang : "en",
    });
    return restyle(base, l);
  };
  map.setStyle(style(look));
  map.setMissingStyleImageResolver((id) => {
    if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
  });

  /** Our own `jumpTo` also makes MapLibre report a move: nothing the view doesn't know. */
  let quiet = false;
  let user = false;
  const read = (): Camera => {
    const c = map.getCenter();
    return {
      lat: c.lat,
      lng: c.lng,
      zoom: map.getZoom() + 1,
      heading: map.getBearing(),
      tilt: map.getPitch(),
    };
  };
  map.on("movestart", (e) => {
    if ((e as { originalEvent?: Event }).originalEvent) user = true;
  });
  map.on("move", (e) => {
    if ((e as { originalEvent?: Event }).originalEvent) user = true;
    if (quiet) return;
    current = read();
    events.onMove(current);
  });
  map.on("moveend", () => {
    if (quiet) return;
    const byUser = user;
    user = false;
    events.onMoveEnd(byUser);
  });
  map.on("dragstart", () => events.onDrag("start"));
  map.on("drag", () => events.onDrag("move"));
  map.on("dragend", () => events.onDrag("end"));
  map.on("idle", () => events.onIdle());

  const engine: Engine = {
    surface: map.getCanvasContainer(),
    jumpTo(next) {
      current = next;
      quiet = true;
      try {
        map.jumpTo(view(next));
      } finally {
        quiet = false;
      }
    },
    easeTo(next, ms, around) {
      user = false;
      map.easeTo({
        ...view(next),
        ...(around ? { center: undefined, around: [around.lng, around.lat] } : {}),
        duration: ms,
        essential: false,
      } as gl.EaseToOptions);
    },
    stop: () => {
      quiet = true;
      try {
        map.stop();
      } finally {
        quiet = false;
      }
    },
    setGestures(g) {
      const set = (handler: { enable(): void; disable(): void }, on: boolean) =>
        on ? handler.enable() : handler.disable();
      set(map.dragPan, g.drag);
      set(map.scrollZoom, g.wheel);
      set(map.boxZoom, g.drag);
      set(map.doubleClickZoom, g.doubleClick);
      set(map.touchZoomRotate, g.drag);
      set(map.keyboard, g.keyboard);
      set(map.dragRotate, g.rotate);
      set(map.touchPitch, g.rotate);
      if (g.rotate) map.touchZoomRotate.enableRotation();
      else map.touchZoomRotate.disableRotation();
      if (g.rotate) map.keyboard.enableRotation();
      else map.keyboard.disableRotation();
      set(map.cooperativeGestures, g.cooperative);
    },
    setZoomRange(min, max) {
      map.setMinZoom(min - 1);
      map.setMaxZoom(Math.min(24, max - 1));
    },
    setLook(next) {
      map.setStyle(style(next));
    },
    setLayer() {},
    project(lat, lng) {
      const p = map.project([lng, lat]);
      return { x: p.x, y: p.y };
    },
    unproject(x, y) {
      const p = map.unproject([x, y]);
      return { lat: p.lat, lng: p.lng };
    },
    resize() {
      quiet = true;
      try {
        map.resize();
        map.jumpTo(view(current));
      } finally {
        quiet = false;
      }
    },
    remove: () => map.remove(),
  };
  engine.setGestures(gestures);
  if (import.meta.env.DEV || import.meta.env.MODE === "eval")
    (window as unknown as { __owmMap?: gl.Map }).__owmMap = map;
  return engine;
};
