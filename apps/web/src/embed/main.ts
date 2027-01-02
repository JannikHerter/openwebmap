import "maplibre-gl/dist/maplibre-gl.css";
import "./embed.css";
import type { ErrorEvent, MapLibreEvent, Map as MapLibreMap } from "maplibre-gl";
import { phoneCameraBounds, regionBounds } from "../config.ts";
import { bboxOf, type LngLat } from "../lib/geo.ts";
import { direction, language, languageReady, t } from "../lib/i18n.ts";
import { onRegionChange, refreshRegion, servedTiles } from "../lib/servedRegion.ts";
import { createMap, loadGl } from "../map/gl.ts";
import { pmtilesTile, setNamedTiles } from "../map/pmtiles.ts";
import {
  litePixelRatio,
  sharpenAtRest,
  syncPixelRatio,
  usesSoftwareRendering,
} from "../map/software.ts";
import {
  BASEMAP_SOURCE,
  buildStyle,
  carryOverOverlays,
  LABELS_START_LAYER,
  syncBackdrop,
} from "../map/style.ts";
import {
  directionsQuery,
  type EmbedContent,
  hashOfView,
  parseEmbed,
  viewFromHash,
} from "./params.ts";

/**
 * The map other websites put in an <iframe> (src/embed/params.ts). A page of its own, not a
 * mode of the app: the gateway lets only this page be framed (infra/caddy/Caddyfile), and it
 * loads MapLibre and the style but none of the app (no React, no state, no service worker).
 * It writes no storage (lib/i18n.ts only reads a language picked in the app): in a third-party
 * frame the browser keeps a separate, per-site storage anyway, so nothing of a visitor's saved
 * places could be seen here.
 */

const embed = parseEmbed(window.location.search);
const { content } = embed;
const root = document.getElementById("embed") as HTMLElement;
document.documentElement.lang = language;
document.documentElement.dir = direction;
// the UI language's dictionary (its own small file) before the first text: `t` answers in
// English until then
await languageReady;

const media = window.matchMedia?.("(prefers-color-scheme: dark)");
const isDark = () => (embed.theme ? embed.theme === "dark" : (media?.matches ?? false));
const applyTheme = () => {
  document.documentElement.dataset.theme = isDark() ? "dark" : "light";
};
applyTheme();
/** Redraws the map in the current colours; set once the map exists. */
let restyle: (() => void) | undefined;
// "Visitor's setting": follow a change of the colour scheme, also while MapLibre still loads
if (!embed.theme)
  media?.addEventListener("change", () => {
    applyTheme();
    restyle?.();
  });

const appLink = (query: string, hash = "") =>
  `${window.location.origin}/${query ? `?${query}` : ""}${hash}`;

function link(text: string, href: string, className: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = className;
  a.href = href;
  // the app itself refuses to be framed (and a click shouldn't replace the host's map)
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = text;
  return a;
}

function titleOf(c: EmbedContent): string | undefined {
  if (c.kind === "place")
    return c.approximate ? [t("importRoughAddress"), c.name].filter(Boolean).join(" · ") : c.name;
  if (c.kind === "route") {
    const names = c.waypoints.map((w) => w.name).filter(Boolean);
    return names.length === c.waypoints.length ? names.join(" → ") : undefined;
  }
  return undefined;
}

// Texts from the URL are someone else's: textContent only (never HTML).
const title = titleOf(content);
if (title) document.title = `${title} – OpenWebMap`;
const card = document.createElement("div");
card.className = "embed-card";
if (title) {
  const heading = document.createElement("p");
  heading.className = "embed-title";
  heading.textContent = title;
  card.append(heading);
}
const links = document.createElement("p");
links.className = "embed-links";
const larger = link(t("viewLargerMap"), appLink(embed.appQuery), "embed-larger");
links.append(larger);
if (content.kind === "place")
  links.append(
    link(
      t("directions"),
      appLink(directionsQuery(content.lngLat, content.name, content.approximate)),
      "embed-dir",
    ),
  );
card.append(links);

const container = document.createElement("div");
container.className = "embed-map";
root.append(container, card);

function showProblem(text: string) {
  const p = document.createElement("p");
  p.className = "embed-problem";
  p.setAttribute("role", "alert");
  p.textContent = text;
  root.append(p);
}

function markerElement(className: string, label?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `marker ${className}`;
  if (label) el.textContent = label;
  return el;
}

const ROUTE_SOURCE = "embed-route";

/** The route's line, under the labels like the app's (src/directions/RouteLayer.tsx). */
function addRoute(map: MapLibreMap, shape: LngLat[]) {
  if (shape.length < 2 || map.getSource(ROUTE_SOURCE)) return;
  map.addSource(ROUTE_SOURCE, {
    type: "geojson",
    data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: shape } },
  });
  const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
  const width = (from: number, to: number) =>
    ["interpolate", ["linear"], ["zoom"], 6, from, 14, to] as never;
  map.addLayer(
    {
      id: "embed-route-casing",
      type: "line",
      // stays below the labels when the colour scheme changes (carryOverOverlays)
      metadata: { "owm:below-labels": true },
      source: ROUTE_SOURCE,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#1e40af", "line-width": width(6, 11) },
    },
    before,
  );
  map.addLayer(
    {
      id: "embed-route-line",
      type: "line",
      // stays below the labels when the colour scheme changes (carryOverOverlays)
      metadata: { "owm:below-labels": true },
      source: ROUTE_SOURCE,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#3b82f6", "line-width": width(4, 8) },
    },
    before,
  );
  // for tests and anyone inspecting the page (production builds have no window.__owmMap)
  container.dataset.route = "drawn";
}

const fromHash = viewFromHash(window.location.hash);

/** Routes without a view are fitted once their markers are on the map, before the first frame. */
function startCamera(c: EmbedContent) {
  if (c.kind === "place") return { center: c.lngLat, zoom: fromHash?.zoom ?? 15 };
  return fromHash ?? { bounds: regionBounds(), fitBoundsOptions: { padding: 10 } };
}

function fitRoute(
  map: MapLibreMap,
  route: Extract<EmbedContent, { kind: "route" }>,
  start: HTMLElement,
  end: HTMLElement,
) {
  // The line snaps to roads. The markers sit at the places the visitor chose.
  const stops = route.waypoints.map((w) => w.lngLat);
  const bounds = bboxOf([...route.shape, ...stops]);
  const middle = (bounds[1] + bounds[3]) / 2;
  const destination = stops.at(-1);
  const pinAbove = destination && destination[1] >= middle;
  const dotBelow = stops.slice(0, -1).some(([, lat]) => lat <= middle);
  const credits = container.querySelector(".maplibregl-ctrl-attrib");
  const zoom = container.querySelector(".maplibregl-ctrl-group");
  const fit = () => {
    const height = container.clientHeight;
    const attribution = credits?.getBoundingClientRect();
    const above = Math.ceil(card.getBoundingClientRect().bottom) + 6;
    const below = (attribution?.height ? height - attribution.top : 34) + 6;
    // The destination points down at its coordinate, the other markers are centred.
    // Spending their full heights at both ends can hide one behind the other in a thumbnail.
    const radius = start.offsetHeight / 2;
    const top = above + (pinAbove ? end.offsetHeight : radius);
    const bottom = below + (dotBelow ? radius : 0);
    // In a short frame the zoom buttons reach below the card, on the left in Arabic.
    const side = above < (zoom?.getBoundingClientRect().bottom ?? 0) ? 60 : 24;
    const sides = direction === "rtl" ? { left: side, right: 24 } : { left: 24, right: side };
    const padding =
      height > top + bottom && container.clientWidth > sides.left + sides.right
        ? { top, bottom, ...sides }
        : 0;
    map.fitBounds(bounds, { padding, maxZoom: 16, duration: 0 });
  };
  fit();
  // Credits arrive with the basemap and can wrap. The host can also resize the frame.
  map.once("load", fit);
  map.on("resize", fit);
  map.on("movestart", (event) => {
    if (!event.originalEvent) return;
    // Keep a view the visitor has picked by panning or zooming.
    map.off("load", fit);
    map.off("resize", fit);
  });
}

async function start() {
  const gl = await loadGl();
  gl.addProtocol("pmtiles", pmtilesTile);
  const ratio = litePixelRatio(
    container.clientWidth,
    container.clientHeight,
    window.devicePixelRatio,
  );
  let map: MapLibreMap;
  try {
    map = createMap({
      container,
      ...startCamera(content),
      ...(ratio !== undefined ? { pixelRatio: ratio } : {}),
      // the wide bounds: in a 600×450 frame the desktop ones (desktopCameraBounds) stop zooming out
      // before a Flensburg → Konstanz route fits
      maxBounds: phoneCameraBounds(),
      attributionControl: { compact: true },
      // scrolling the host page goes on over the map: zoom with Ctrl, move with two fingers
      cooperativeGestures: true,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      locale: {
        "AttributionControl.ToggleAttribution": t("toggleAttribution"),
        "CooperativeGesturesHandler.WindowsHelpText": t("gestureCtrl"),
        "CooperativeGesturesHandler.MacHelpText": t("gestureMac"),
        "CooperativeGesturesHandler.MobileHelpText": t("gestureTouch"),
        "Map.Title": t("map"),
        "Marker.Title": t("mapMarker"),
        "NavigationControl.ZoomIn": t("zoomIn"),
        "NavigationControl.ZoomOut": t("zoomOut"),
      },
    });
  } catch {
    showProblem(t("mapUnavailable"));
    return;
  }
  // Use this map's renderer and resolve its full resolution before the first frame.
  const lite = usesSoftwareRendering(map.getCanvas());
  syncPixelRatio(map, lite);
  if (lite) sharpenAtRest(map);
  const style = () =>
    buildStyle({ dark: isDark(), base: "map", terrain: false, tilted: false, lite });
  map.setStyle(style());
  // on the inline end, opposite the card (the top left in Arabic)
  map.addControl(
    new gl.NavigationControl({ showCompass: false }),
    direction === "rtl" ? "top-left" : "top-right",
  );
  map.on("error", (e: ErrorEvent & { sourceId?: string }) => {
    if (e.sourceId === BASEMAP_SOURCE && !root.querySelector(".embed-problem"))
      showProblem(t("tilesUnavailable"));
  });
  // a few icons the style names aren't in the sprite (see MapView): draw nothing for them
  map.setMissingStyleImageResolver((id) => {
    if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
  });
  const onMove = (_e?: MapLibreEvent) => {
    syncBackdrop(map);
    // a route opens fitted to the whole trip in the app (RouteLayer): a view would only flash
    if (content.kind === "route") return;
    const c = map.getCenter();
    larger.href = appLink(
      embed.appQuery,
      hashOfView({ center: [c.lng, c.lat], zoom: map.getZoom() }),
    );
  };
  map.on("moveend", onMove);
  map.once("style.load", () => onMove());
  map.once("idle", () => {
    container.dataset.ready = "true";
    // tiles by address only from here on: an offer remembered by the app may be from an old build
    void refreshRegion({ keep: false }).then((answered) => {
      if (answered) setNamedTiles(servedTiles);
    });
  });
  onRegionChange(() => {
    map.setMaxBounds(phoneCameraBounds());
    restyle?.();
    syncBackdrop(map);
  });

  if (content.kind === "place") {
    new gl.Marker({ element: markerElement("pin"), anchor: "bottom" })
      .setLngLat(content.lngLat)
      .addTo(map);
  } else if (content.kind === "route") {
    root.classList.add("embed-route");
    const start = markerElement("start");
    const end = markerElement("pin end");
    const last = content.waypoints.length - 1;
    content.waypoints.forEach((w, i) => {
      const element = i === 0 ? start : i === last ? end : markerElement("via", String(i));
      new gl.Marker({ element, anchor: i === last ? "bottom" : "center" })
        .setLngLat(w.lngLat)
        .addTo(map);
    });
    if (!fromHash) fitRoute(map, content, start, end);
    const shape = content.shape;
    map.on("style.load", () => addRoute(map, shape));
  }

  // the route is carried over to the new style
  restyle = () => map.setStyle(style(), { transformStyle: carryOverOverlays });

  if (import.meta.env.DEV) window.__owmMap = map;
}

start().catch(() => showProblem(t("mapUnavailable")));
