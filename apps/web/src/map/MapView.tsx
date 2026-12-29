import { regionBoxes } from "@openwebmap/shared/served-region";
import type * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import { createMap, gl, glLoaded, loadGl } from "./gl.ts";
import "maplibre-gl/dist/maplibre-gl.css";
import type { ServedRegion } from "@openwebmap/shared/served-region";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { desktopCameraBounds, phoneCameraBounds } from "../config.ts";
import { takeOver } from "../first/handover.ts";
import { firstMap } from "../first/started.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { t } from "../lib/i18n.ts";
import { onRegionChange, refreshRegion, servedRegion } from "../lib/servedRegion.ts";
import { useStored } from "../lib/storage.ts";
import { isDark, useDark } from "../lib/theme.ts";
import { glyphRequest, readGlyph, trackSavedMap } from "../offline/savedMap.ts";
import { useAppState } from "../state.tsx";
import { desktopQuery, isMobile, useIsMobile } from "../ui/layout.ts";
import { trackBuildingParts } from "./buildings3d.ts";
import { loadContours } from "./contours.ts";
import { DEFAULT_VIEW } from "./defaultView.ts";
import { guardHashWrites } from "./hashGuard.ts";
import type { trackLabelOcclusion } from "./labelOcclusion.ts";
import { readMapLayers, useMapLayers } from "./layers.ts";
import { addPill } from "./pill.ts";
import { pmtilesTile, prepareDirectory } from "./pmtiles.ts";
import { isLite, litePixelRatio, readMapDetail, useMapDetail } from "./renderer.ts";
import { retryBusyImagery } from "./retryImagery.ts";
import { sharpenAtRest, syncPixelRatio } from "./software.ts";
import { movedInitialView, startInitialTiles, stopInitialTiles } from "./startup.ts";
import {
  BASEMAP_PATH,
  BASEMAP_SOURCE,
  buildStyle,
  CONTOUR_SOURCE,
  carryOverOverlays,
  GROUND_LAYER,
  IMAGERY_SOURCE,
  JUNCTION_COLORS,
  type StyleOptions,
  syncBackdrop,
} from "./style.ts";
import { TRANSIT_BADGE, transitBadge } from "./transitLayer.ts";

// start downloading MapLibre right away, in parallel with the app's first render
void loadGl().catch(() => {});

/** Where the camera may go: wider on phones, for the bottom sheet. */
const cameraBounds = () => (isMobile() ? phoneCameraBounds() : desktopCameraBounds());

/** Tilted = 3D: extruded buildings are only drawn when the map is pitched. */
export const TILT_3D = 10;

const MapContext = createContext<MapLibreMap | null>(null);

/** The map instance, or null until the style has loaded. */
export function useMap(): MapLibreMap | null {
  return useContext(MapContext);
}

let protocolRegistered = false;

/**
 * Reads `#map=zoom/lat/lon[/bearing/pitch]`. We parse it ourselves because MapLibre's hash
 * handler strips the hash when a map is removed (which React StrictMode does in dev).
 */
function initialView(): typeof DEFAULT_VIEW {
  const match = /(?:^#|&)map=([^&]+)/.exec(window.location.hash);
  const [zoom, lat, lon, bearing, pitch] = (match?.[1] ?? "").split("/").map(Number);
  if (zoom === undefined || lat === undefined || lon === undefined) return DEFAULT_VIEW;
  if (![zoom, lat, lon].every(Number.isFinite)) return DEFAULT_VIEW;
  return {
    center: [lon, lat],
    zoom,
    bearing: Number.isFinite(bearing) ? (bearing as number) : 0,
    pitch: Number.isFinite(pitch) ? (pitch as number) : 0,
  };
}

function initialStyleOptions(canvas: HTMLCanvasElement): StyleOptions {
  const layers = readMapLayers();
  return {
    dark: isDark(),
    base: layers.base,
    terrain: layers.terrain,
    tilted: INITIAL_VIEW.pitch > TILT_3D,
    lite: isLite(readMapDetail(), canvas),
    hiking: layers.hiking,
    cycling: layers.cycling,
    indoor: layers.indoor,
    transit: layers.transit,
    imageryYear: layers.imageryYear,
    globe: layers.globe,
    // contours load lazily once the map is up (MapStyle)
  };
}

/** Rebuilds the style when the colour scheme, the chosen layers or the tilt change. */
function MapStyle({
  map,
  startRegion,
  directions,
  driving3d,
  models,
}: {
  map: MapLibreMap;
  /** The region of the map's first style: the server's may have come since. */
  startRegion: ServedRegion;
  directions: boolean;
  driving3d: boolean;
  models: boolean;
}) {
  const region = useSyncExternalStore(onRegionChange, servedRegion);
  // the world backdrop only while the view reaches beyond the region (see style.ts)
  // biome-ignore lint/correctness/useExhaustiveDependencies: another region, another backdrop
  useEffect(() => {
    const update = () => syncBackdrop(map);
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [map, region]);
  const [layers] = useMapLayers();
  const [detail] = useMapDetail();
  const lite = isLite(detail, map.getCanvas());
  const dark = useDark();
  const [contoursUrl, setContoursUrl] = useState<string>();
  const applied = useRef<string | undefined>(undefined);
  applied.current ??= JSON.stringify([
    initialStyleOptions(map.getCanvas()),
    regionBoxes(startRegion),
    true,
  ]);

  useEffect(() => {
    if (!layers.contours || contoursUrl) return;
    let cancelled = false;
    loadContours(map)
      .then((url) => !cancelled && setContoursUrl(url))
      .catch((error: unknown) => {
        console.warn("contour lines unavailable", error);
        // their legend says so, as for a source that fails to load (layerState.ts)
        map.fire("error", { error, sourceId: CONTOUR_SOURCE });
      });
    return () => {
      cancelled = true;
    };
  }, [map, layers.contours, contoursUrl]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const options: StyleOptions = {
      dark,
      base: layers.base,
      ...(driving3d && { driving3d }),
      terrain: layers.terrain,
      tilted: map.getPitch() > TILT_3D,
      lite,
      contoursUrl: layers.contours ? contoursUrl : undefined,
      hiking: layers.hiking,
      cycling: layers.cycling,
      indoor: layers.indoor,
      transit: layers.transit,
      imageryYear: layers.imageryYear,
      globe: layers.globe,
    };
    let disposed = false;
    const apply = () => {
      if (models && options.tilted && !lite && layers.base === "map" && gl.shaded === undefined) {
        void gl.loadShading().then(() => {
          if (disposed || !options.tilted) return;
          if (gl.shaded) map.triggerRepaint();
          else {
            // A missed chunk offline still leaves a usable map with plain buildings.
            applied.current = undefined;
            apply();
          }
        });
      }
      const key = JSON.stringify([options, regionBoxes(region), models]);
      if (key === applied.current) return;
      applied.current = key;
      // diffed by MapLibre: toggling a layer doesn't reload the whole map. Another region changes
      // some filters of the backdrop, and in the satellite view the box of the photos' source: those
      // are asked for again, from the browser's cache. MapLibre can't change a source's box, and
      // without one phones and the globe would load photos beyond the region too.
      map.setStyle(buildStyle(options, models && gl.shaded), {
        transformStyle: (previous: StyleSpecification | undefined, next: StyleSpecification) =>
          carryOverOverlays(previous, next, driving3d),
      });
    };
    apply();

    // Switch before MapLibre loads the new tiles. Even waiting one frame
    // can make it lay them out twice. Terrain interrupts the camera, so
    // wait for the end of the animation when that layer is selected.
    const event = layers.terrain ? "pitchend" : "pitch";
    const onPitch = () => {
      const tilted = map.getPitch() > TILT_3D;
      if (options.tilted === tilted) return;
      options.tilted = tilted;
      apply();
    };
    map.on(event, onPitch);
    return () => {
      disposed = true;
      map.off(event, onPitch);
    };
  }, [
    map,
    driving3d,
    models,
    dark,
    layers.base,
    layers.terrain,
    layers.contours,
    layers.hiking,
    layers.cycling,
    layers.indoor,
    layers.transit,
    layers.imageryYear,
    layers.globe,
    contoursUrl,
    lite,
    region,
  ]);

  // maxBounds constrains the whole screen, including the part behind the sidebar
  // or sheet. Let fitTrip use that space for padding even on a region-wide trip.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another region, other bounds
  useEffect(() => {
    const wide = layers.globe || directions;
    map.setMaxBounds(wide ? null : cameraBounds());
    map.setMinZoom(wide ? 1 : null);
  }, [map, layers.globe, directions, region]);

  // the globe when zoomed out (MapLibre switches to flat by itself as you zoom in)
  useEffect(() => {
    const apply = () => map.setProjection({ type: layers.globe ? "globe" : "mercator" });
    apply();
    map.on("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [map, layers.globe]);

  useEffect(() => {
    syncPixelRatio(map, lite);
    return lite ? sharpenAtRest(map) : undefined;
  }, [map, lite]);

  return null;
}

// Read once at startup, before the first map instance can rewrite the hash.
const INITIAL_VIEW = initialView();

/**
 * Overlap the destination's index read with the animation (or MapLibre download on startup).
 * Only for known destinations. Looking ahead at every level of a wheel zoom makes the map
 * download and lay out tiles for intermediate levels it would otherwise skip.
 */
export function prepareView(center: [number, number], zoom: number) {
  void prepareDirectory(window.location.origin + BASEMAP_PATH, center, zoom);
}

/** Start the index download from the entry point, after the app modules have loaded. */
export function prepareInitialView() {
  // Only a plain map opens straight at this camera. A shared place or trip can
  // move it, and the globe and terrain can cover different tiles.
  const { globe, terrain, base } = readMapLayers();
  if (!globe && !terrain && base === "map") startInitialTiles(INITIAL_VIEW);
  else stopInitialTiles();
  prepareView(INITIAL_VIEW.center, INITIAL_VIEW.zoom);
}

/** The live map instance as soon as it exists (style may still be loading). */
let currentInstance: MapLibreMap | null = null;

/**
 * Current center/zoom, usable before the style has loaded (e.g. for search location bias
 * when the user types right away). Falls back to the view from the URL.
 */
export function currentView(): {
  center: [number, number];
  zoom: number;
  /** west, south, east, north; null before the map exists */
  bounds: [number, number, number, number] | null;
} {
  if (currentInstance) {
    const c = currentInstance.getCenter();
    const b = currentInstance.getBounds();
    return {
      center: [c.lng, c.lat],
      zoom: currentInstance.getZoom(),
      bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
    };
  }
  return { center: INITIAL_VIEW.center, zoom: INITIAL_VIEW.zoom, bounds: null };
}

/** Icons the basemap style asks for that its sprite lacks → a sprite icon that fits. */
const SIMILAR_ICONS: Record<string, string> = { townhall: "building" };

/**
 * Browsers open only six HTTP/1.1 connections per host. Slow aerial tiles would take all of
 * them, and search, routing and traffic requests would wait behind the whole tile queue.
 * HTTP/2 multiplexes, so the limit only applies without it.
 */
function reserveConnections() {
  const limit = () => gl.setMaxParallelImageRequests(4);
  const [nav] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  // browsers speak HTTP/2 over HTTPS only
  if (location.protocol === "http:" || nav?.nextHopProtocol === "http/1.1") return limit();
  if (nav?.nextHopProtocol) return;
  // A page from the service worker doesn't name its protocol. The first answer that came
  // past the worker does (the tiles themselves, at the latest).
  const observer = new PerformanceObserver((list) => {
    const entries = list.getEntries() as PerformanceResourceTiming[];
    const protocol = entries.find((e) => e.nextHopProtocol)?.nextHopProtocol;
    if (!protocol) return;
    observer.disconnect();
    if (protocol === "http/1.1") limit();
  });
  observer.observe({ type: "resource", buffered: true });
}

/**
 * Collapse the credits to (i) when entering the phone layout, including on resize:
 * the desktop credits can cover a route marker just above the bottom sheet.
 * MapLibre opens them when the first source reports its attribution.
 */
function collapseAttributionOnPhones(map: MapLibreMap) {
  const attribution = map.getContainer().querySelector(".maplibregl-ctrl-attrib");
  if (!attribution) return;
  const desktop = desktopQuery();
  const collapse = () => {
    if (desktop.matches) return;
    attribution.classList.remove("maplibregl-compact-show");
    attribution.removeAttribute("open");
  };
  const observer = new MutationObserver(() => {
    if (!attribution.classList.contains("maplibregl-compact-show")) return;
    observer.disconnect();
    collapse();
  });
  observer.observe(attribution, { attributes: true, attributeFilter: ["class"] });
  // A resize within the phone layout should leave the user's (i) choice alone.
  desktop.addEventListener("change", collapse);
  map.once("remove", () => {
    observer.disconnect();
    desktop.removeEventListener("change", collapse);
  });
}

/**
 * Layers and sources are added without MapLibre's validation: it serializes the whole style
 * for each of them (~90 ms on a desktop with ours, several times that on a phone). The
 * overlays add dozens while the map starts, and a `setStyle` diff adds each new layer the same
 * way (the shields, 14 large layers, once the map has drawn). Ours are known: the base style is
 * validated by the unit tests, the overlays by the app tests (test/fakeMap.ts). `validateStyle: false`
 * covers only `setStyle`'s check of the whole style. Patched on the class, as a full
 * `setStyle` makes a new `Style`.
 */
function addWithoutValidation(map: MapLibreMap) {
  type Options = { validate?: boolean };
  const current = (map as unknown as { style?: object }).style;
  if (!current) return;
  const style = Object.getPrototypeOf(current) as {
    addLayer(layer: unknown, before?: string, options?: Options): unknown;
    addSource(id: string, source: unknown, options?: Options): unknown;
    __owmNoValidation?: true;
  };
  if (style.__owmNoValidation) return;
  style.__owmNoValidation = true;
  const { addLayer, addSource } = style;
  style.addLayer = function (layer, before, options) {
    return addLayer.call(this, layer, before, { validate: false, ...options });
  };
  style.addSource = function (id, source, options) {
    return addSource.call(this, id, source, { validate: false, ...options });
  };
}

const FailureContext = createContext<"map" | "tiles" | null>(null);

export function MapFailure({ inSheet = false }: { inSheet?: boolean }) {
  const failure = useContext(FailureContext);
  const { view } = useAppState();
  // The phone's directions sheet can cover the middle of the map, especially with Options open.
  const retryInSheet = useIsMobile() && view === "directions" && failure === "tiles";
  if (!failure || inSheet !== retryInSheet) return null;
  return failure === "map" ? (
    <p className="map-failed" role="alert">
      {t("mapUnavailable")}
    </p>
  ) : (
    <p className="map-failed" role="alert">
      {navigator.onLine ? t("tilesUnavailable") : t("tilesOffline")}{" "}
      <button type="button" className="link-button" onClick={() => window.location.reload()}>
        {t("tryAgain")}
      </button>
    </p>
  );
}

export function MapView({
  children,
  directions,
  driving3d,
}: {
  children?: ReactNode;
  directions: boolean;
  driving3d: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const scale = useRef<maplibregl.ScaleControl>(null);
  const { units } = useDistances();
  const [alwaysShowScale] = useStored("always-show-scale", true);
  const [recentZoom, setRecentZoom] = useState(false);
  useEffect(() => {
    if (!map || alwaysShowScale) return;
    let timer: ReturnType<typeof setTimeout>;
    const show = () => {
      clearTimeout(timer);
      setRecentZoom(true);
    };
    const hideLater = () => {
      timer = setTimeout(() => setRecentZoom(false), 2500);
    };
    map.on("zoomstart", show);
    map.on("zoomend", hideLater);
    return () => {
      clearTimeout(timer);
      map.off("zoomstart", show);
      map.off("zoomend", hideLater);
      setRecentZoom(false);
    };
  }, [map, alwaysShowScale]);
  const [failed, setFailed] = useState(false);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [models, setModels] = useState(true);
  /** The basemap has drawn: until then (and after a second) say that it's coming. */
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  /** Some basemap tiles have drawn (a ref: the timer below reads it). */
  const drawn = useRef(false);
  const startRegion = useRef(servedRegion());
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 1500);
    // a hint, not a state to get stuck in: after 20 s without any basemap (a tile server
    // that doesn't answer at all) say it can't be loaded, as for an error; a late tile clears it
    const done = setTimeout(() => {
      if (drawn.current) setTilesLoaded(true);
      else setTilesFailed(true);
    }, 20_000);
    return () => {
      clearTimeout(timer);
      clearTimeout(done);
    };
  }, []);

  // MapLibre comes as its own download (see gl.ts): the map is made once it's there
  const [glReady, setGlReady] = useState(glLoaded);
  useEffect(() => {
    if (glReady) return;
    loadGl().then(
      () => setGlReady(true),
      () => setFailed(true),
    );
  }, [glReady]);

  // without a map the start map would stay where it is, whatever somebody looks for
  useEffect(() => {
    if (failed) firstMap()?.remove();
  }, [failed]);

  useEffect(() => {
    if (!glReady || !container.current) return;
    if (!protocolRegistered) {
      gl.addProtocol("pmtiles", pmtilesTile);
      gl.addProtocol("owm-glyph", readGlyph);
      reserveConnections();
      protocolRegistered = true;
    }

    // Until we know the renderer, keep the first allocation within the lite map's limit.
    const startRatio =
      readMapDetail() !== "full"
        ? litePixelRatio(
            container.current.clientWidth,
            container.current.clientHeight,
            window.devicePixelRatio,
          )
        : undefined;
    let started: MapLibreMap | undefined;
    try {
      started = createMap({
        container: container.current,
        transformRequest: glyphRequest,
        ...INITIAL_VIEW,
        // where a finger has moved the start map meanwhile
        ...firstMap()?.camera(),
        ...(startRatio !== undefined ? { pixelRatio: startRatio } : {}),
        // keeps "#map=zoom/lat/lon" in the URL so links and reloads keep the view
        hash: "map",
        attributionControl: { compact: true },
        // MapLibre's own labels (screen readers read them) in the UI language
        locale: {
          "AttributionControl.ToggleAttribution": t("toggleAttribution"),
          "Map.Title": t("map"),
          "Marker.Title": t("mapMarker"),
          "Popup.Close": t("close"),
        },
        maxPitch: 70,
        // Keep a short label fade without painting two placements for the
        // full 300 ms each time the map switches between flat and tilted.
        fadeDuration: 150,
        dragRotate: true,
        // validated by the unit tests (basemap.test.ts); at runtime MapLibre would check the
        // whole style again on every change (setStyle)
        validateStyle: false,
        // We only have tiles for this region: don't let the view leave it (zooming out beyond
        // it showed an empty, half-loaded world). The globe shows the world: no bounds, so a
        // link's "#map=2/…" keeps its zoom.
        ...(readMapLayers().globe ? { minZoom: 1 } : { maxBounds: cameraBounds() }),
      });
      // a link opened in this tab moves the map even right after a move of its own
      guardHashWrites(started);
      // Creating a second WebGL context just to identify the GPU blocks the main thread.
      // Choose the same style and resolution on the map's canvas before the first frame.
      const options = initialStyleOptions(started.getCanvas());
      syncPixelRatio(started, !!options.lite);
      startRegion.current = servedRegion();
      started.setStyle(buildStyle(options, gl.shaded));
    } catch {
      // no WebGL (disabled, blocked or a broken driver): search and directions still work
      started?.remove();
      setFailed(true);
      void refreshRegion();
      return;
    }
    const instance = started;
    instance.once("movestart", movedInitialView);
    instance.once("idle", stopInitialTiles);
    currentInstance = instance;
    addWithoutValidation(instance);
    takeOver(instance);
    // the basemap not loading (server down, offline without a saved area) shouldn't look like
    // a blank map
    const onError = (e: maplibregl.ErrorEvent & { sourceId?: string }) => {
      if (e.sourceId === BASEMAP_SOURCE) setTilesFailed(true);
    };
    const onData = (e: maplibregl.MapSourceDataEvent) => {
      // After a fast 503 MapLibre can still report the source as loaded when its
      // layers become visible. No data arrived to clear the error.
      if (e.sourceDataType === "visibility") return;
      // The worker can be missing its own chunk offline even if the shader
      // loaded. Restore platforms and railway markings with the flat style.
      const index = e.tile?.latestFeatureIndex;
      if (index && "owmMissingModels" in index) setModels(false);
      if (
        e.sourceId === IMAGERY_SOURCE &&
        e.sourceDataType === "metadata" &&
        instance.getLayer(GROUND_LAYER)
      ) {
        // Keep nearby fields at the same survey resolution across tile edges.
        // Limit the number of tiles even when the horizon is in view.
        instance.setSourceTileLodParams(5, 1.75, IMAGERY_SOURCE);
      }
      if (e.sourceId === BASEMAP_SOURCE && e.isSourceLoaded) {
        drawn.current = true;
        setTilesFailed(false);
        setTilesLoaded(true);
      }
    };
    instance.on("error", onError);
    instance.on("sourcedata", onData);
    instance.once("idle", () => {
      drawn.current = true;
      setTilesLoaded(true);
      // what the server has data for: only once the first map is drawn
      void refreshRegion();
    });
    scale.current = new gl.ScaleControl();
    instance.addControl(scale.current, "bottom-left");
    // not "load": that waits for every tile in view, and one slow aerial photo publisher
    // would keep the layer picker, traffic and routes off the map until it answers
    instance.once("style.load", () => setMap(instance));
    collapseAttributionOnPhones(instance);
    retryBusyImagery(instance);
    trackSavedMap(instance);
    // the basemap style names a few icons its sprite doesn't have: a similar one, or nothing
    instance.setMissingStyleImageResolver((id) => {
      if (instance.hasImage(id)) return;
      if (id === TRANSIT_BADGE) {
        const { options, ...image } = transitBadge();
        instance.addImage(id, image, options);
        return;
      }
      const junction = JUNCTION_COLORS[id];
      if (junction) {
        addPill(instance, id, junction);
        return;
      }
      const similar = SIMILAR_ICONS[id] ? instance.getImage(SIMILAR_ICONS[id]) : undefined;
      if (similar)
        instance.addImage(id, similar.data, {
          pixelRatio: similar.pixelRatio,
          ...(similar.sdf ? { sdf: true } : {}),
        });
      else instance.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    const onPitch = () => {
      const haze = Math.max(0, Math.min(1, (instance.getPitch() - 57) / 10));
      instance.getContainer().style.setProperty("--haze", String(haze));
    };
    instance.on("pitch", onPitch);
    instance.on("styledata", onPitch);
    // The flat map needs no line-of-sight queries. Once tilted, keep the
    // tracker attached so it can also restore hidden labels on return to 2D.
    let checkLabels: ReturnType<typeof trackLabelOcclusion> | undefined;
    trackBuildingParts(instance, (...args) => checkLabels?.(...args));
    const loadLabels = () => {
      if (instance.getPitch() <= TILT_3D) return;
      instance.off("pitch", loadLabels);
      void import("./labelOcclusion.ts").then(
        ({ trackLabelOcclusion }) => {
          if (currentInstance !== instance) return;
          checkLabels = trackLabelOcclusion(instance);
          // The first idle event may have passed while the code was loading.
          instance.triggerRepaint();
        },
        () => {
          // Without the chunk offline, leave the labels visible.
        },
      );
    };
    instance.on("pitch", loadLabels);
    loadLabels();
    // debugging/e2e aid in development only
    if (import.meta.env.DEV) window.__owmMap = instance;

    return () => {
      if (currentInstance === instance) currentInstance = null;
      instance.remove();
      setMap(null);
    };
  }, [glReady]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: glReady is when the map above, and with it a new scale, is made
  useEffect(() => {
    scale.current?.setUnit(units === "miles" ? "imperial" : "metric");
  }, [glReady, units]);

  const failure = failed ? "map" : tilesFailed ? "tiles" : null;
  return (
    <MapContext.Provider value={map}>
      <div ref={container} className="map" data-hide-scale={!alwaysShowScale && !recentZoom} />
      {!failure && slow && !tilesLoaded ? (
        <p className="map-failed map-loading" aria-live="polite">
          {t("mapLoading")}
        </p>
      ) : null}
      {map ? (
        <MapStyle
          map={map}
          models={models}
          startRegion={startRegion.current}
          directions={directions}
          driving3d={driving3d}
        />
      ) : null}
      {/* Children render immediately (search works before the style has loaded); map-dependent
          components get null from useMap() until then and must handle it. */}
      <FailureContext.Provider value={failure}>{children}</FailureContext.Provider>
    </MapContext.Provider>
  );
}
