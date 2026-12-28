import "maplibre-gl/dist/maplibre-gl.css";
import * as gl from "maplibre-gl";
import { regionBounds } from "../../../../apps/web/src/config.ts";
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

/** The zooms as MapLibre counts and takes them: from -2 to 24. */
const range = (min: number, max: number) => {
  const low = Math.max(-2, Math.min(24, min - 1));
  return [low, Math.max(low, Math.min(24, max - 1))] as const;
};

export const createEngine: CreateEngine = ({
  origin,
  language,
  host,
  camera,
  gestures,
  look,
  minZoom,
  maxZoom,
  allowed,
  events,
}) => {
  prepare();
  let current = camera;
  const [lowest, highest] = range(minZoom, maxZoom);
  const map = new gl.Map({
    container: host,
    ...view(camera),
    minZoom: lowest,
    maxZoom: highest,
    attributionControl: false,
    fadeDuration: 150,
    // the view decides what is allowed (view.ts): a small map of the whole world has bars
    transformConstrain: (center, zoom) => {
      const c = allowed({ ...current, lat: center.lat, lng: center.lng, zoom: zoom + 1 });
      return { center: new gl.LngLat(c.lng, c.lat), zoom: c.zoom - 1 };
    },
    cooperativeGestures: gestures.cooperative,
  });
  const lite = usesSoftwareRendering(map.getCanvas());
  syncPixelRatio(map, lite);

  /**
   * Beyond the region our tiles cover, the style has a map of the world to zoom 8 underneath,
   * hidden until somebody looks there (style.ts, `syncBackdrop`: for the app's one map; a site
   * may have several). The light style for software drawing leaves it out: there the full one
   * is used outside the region.
   */
  const beyond = (c: Camera) => {
    const [[w, s], [e, n]] = regionBounds();
    const canvas = map.getCanvas();
    const degrees = 360 / (256 * 2 ** c.zoom);
    const [x, y] = [(canvas.clientWidth / 2) * degrees, (canvas.clientHeight / 2) * degrees];
    // (a degree of latitude is taller than one of longitude: this asks for a bit too much, not less)
    return c.lng - x < w || c.lng + x > e || c.lat - y < s || c.lat + y > n;
  };
  let world = beyond(camera);
  const showWorld = () => {
    for (const layer of map.getStyle()?.layers ?? [])
      if (layer.id.startsWith("backdrop-"))
        map.setLayoutProperty(layer.id, "visibility", world ? "visible" : "none");
  };

  let shown = look;
  const style = (l: Look) => {
    const lang = language.slice(0, 2).toLowerCase();
    const base = buildStyle({
      dark: l.dark,
      base: "map",
      terrain: l.base === "terrain",
      terrain3d: false,
      lite: lite && !world,
      origin: origin,
      lang: LANGUAGES.has(lang) ? lang : "en",
    });
    for (const layer of base.layers)
      if (layer.id.startsWith("backdrop-"))
        layer.layout = { ...layer.layout, visibility: world ? "visible" : "none" } as never;
    return restyle(base, l);
  };
  const syncWorld = () => {
    if (beyond(current) === world) return;
    world = !world;
    if (lite) map.setStyle(style(shown));
    else showWorld();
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
    syncWorld();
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
    focus: () => map.getCanvas().focus({ preventScroll: true }),
    jumpTo(next) {
      current = next;
      quiet = true;
      try {
        map.jumpTo(view(next));
      } finally {
        quiet = false;
      }
      syncWorld();
    },
    easeTo(next, ms, around) {
      // the end of an older movement isn't the end of this one
      engine.stop();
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
      const [low, high] = range(min, max);
      // (MapLibre throws when the lowest is above the highest, even for a moment)
      if (low > map.getMaxZoom()) map.setMaxZoom(high);
      map.setMinZoom(low);
      map.setMaxZoom(high);
    },
    setLook(next) {
      shown = next;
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
