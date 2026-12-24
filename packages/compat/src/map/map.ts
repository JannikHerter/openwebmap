import { env, tell, text } from "../base/env.ts";
import { event } from "../base/event.ts";
import {
  LatLng,
  LatLngBounds,
  type LatLngBoundsLiteral,
  type LatLngLike,
  Point,
  Size,
  toBounds,
  toLatLng,
} from "../base/latlng.ts";
import { MVCArray, MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { hasState, stateOf } from "../base/state.ts";
import { Controls } from "./controls.ts";
import { addStyles } from "./css.ts";
import type { BaseMap, Camera, Gestures, Look } from "./engine.ts";
import { DomEvents } from "./mouse.ts";
import { mercator, type Projection } from "./projection.ts";
import type { MapStyleRule } from "./styles.ts";
import { type MapTypeLike, StyledMapType, TileLayers } from "./tiles.ts";
import { type Pane, View } from "./view.ts";

const BUILT_IN = new Set(["roadmap", "satellite", "hybrid", "terrain"]);
const DEFAULT_MAX_ZOOM = 22;
/** Where the map looks: the view has these, the object's properties follow it. */
const CAMERA = ["center", "zoom", "heading", "tilt"] as const;
type CameraKey = (typeof CAMERA)[number];
const isCamera = (key: string): key is CameraKey => (CAMERA as readonly string[]).includes(key);
const GESTURES = [
  "draggable",
  "scrollwheel",
  "disableDoubleClickZoom",
  "keyboardShortcuts",
  "gestureHandling",
];

/** `fitBounds` of a map without a size, and what was set after it. */
interface LaterFit {
  wait: { remove(): void };
  then: Partial<Camera>;
}

type Padding = number | { top?: number; right?: number; bottom?: number; left?: number };

function sides(padding: Padding | undefined, normally: number) {
  if (typeof padding === "number")
    return { top: padding, right: padding, bottom: padding, left: padding };
  const p = padding ?? { top: normally, right: normally, bottom: normally, left: normally };
  return { top: p.top ?? 0, right: p.right ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0 };
}

/** `map.mapTypes` */
export class MapTypeRegistryImpl extends MVCObjectImpl {
  override set(id: string, type: unknown) {
    super.set(id, type);
    event.trigger(this, "owm_types");
  }
}
export const MapTypeRegistry = publish(MapTypeRegistryImpl, "MapTypeRegistry", MVCObject);

/** Our own base maps, as sites look them up: `map.mapTypes[map.getMapTypeId()].maxZoom`. */
const builtIn = new WeakSet<object>();
function addBuiltIns(types: MapTypeRegistryImpl) {
  for (const id of BUILT_IN) {
    const type = {
      name: id === "terrain" ? text("terrain") : text("map"),
      alt: "",
      minZoom: 0,
      maxZoom: 22,
      projection: mercator,
      radius: 6_378_137,
      tileSize: new Size(256, 256),
    };
    builtIn.add(type);
    types.set(id, type);
  }
}
/** The site's own type of that name, if it has one. */
export function customType(map: MapImpl, id: string): MapTypeLike | undefined {
  const type = map.mapTypes.get(id) as MapTypeLike | undefined;
  return type && !builtIn.has(type) ? type : undefined;
}

/** Lets `data.ts`, which needs shapes, give each map its `data` without an import cycle. */
export const extras: { data?: (map: MapImpl) => unknown } = {};

/** `google.maps.Map` */
export class MapImpl extends MVCObjectImpl {
  declare controls: MVCArray<HTMLElement>[];
  declare mapTypes: MapTypeRegistryImpl;
  declare overlayMapTypes: MVCArray<MapTypeLike | null>;
  declare data: unknown;

  override _init(div: HTMLElement, options?: Record<string, unknown> | null) {
    // (jQuery objects and ids are mistakes the API doesn't forgive either)
    if (!div || typeof div !== "object" || !("ownerDocument" in div))
      throw new Error("Map: Expected mapDiv of type HTMLElement but was passed something else.");
    addStyles(div);
    if (!options?.noClear) div.replaceChildren();
    const position = getComputedStyle(div).position;
    if (!position || position === "static") div.style.position = "relative";
    div.style.overflow = "hidden";

    const state = stateOf(this);
    state.div = div;
    const hidden = <T>(key: string, value: T) =>
      Object.defineProperty(this, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    hidden("mapTypes", new MapTypeRegistry());
    addBuiltIns(this.mapTypes);
    hidden("overlayMapTypes", new MVCArray<MapTypeLike | null>());

    // the options first, without a view: `_changed` waits for it
    const { center, zoom, ...rest } = options ?? {};
    this.setValues(rest);
    if (!BUILT_IN.has(this.getMapTypeId())) this.mapTypeId ??= "roadmap";

    const view = new View(
      div,
      {
        onCamera: (settled) => this._camera(settled),
        onDrag: (phase) =>
          event.trigger(
            this,
            phase === "move" ? "drag" : phase === "start" ? "dragstart" : "dragend",
          ),
        onResize: () => {
          this._bounds();
          controls.update();
          event.trigger(this, "resize");
          this._idle();
        },
        onTilesLoaded: () => event.trigger(this, "tilesloaded"),
        onFail: (reason) => this._failed(reason),
      },
      this._gestures(),
      this._look(),
    );
    state.view = view;
    const controls = new Controls(this, view.root);
    state.controls = controls;
    hidden("controls", controls.lists);
    state.tiles = new TileLayers(this, view, (id) => customType(this, id));
    state.dom = new DomEvents(this, view);

    this._limits();
    const at = toLatLng(center);
    if (center && !at) console.error("setCenter: not a LatLng or LatLngLiteral", center);
    const z = Number(zoom ?? 0);
    view.setCamera({
      lat: at?.lat() ?? 0,
      lng: at?.lng() ?? 0,
      zoom: Number.isFinite(z) ? z : 0,
      heading: this._turns() ? Number(this.get("heading") ?? 0) : 0,
      tilt: this._turns() ? Number(this.get("tilt") ?? 0) : 0,
    });
    // nothing is shown before both are known, as in the API
    state.placed = { center: !!at, zoom: zoom !== undefined && zoom !== null };
    this._publish();
    controls.update();
    hidden("data", extras.data?.(this));
    this.overlayMapTypes.addListener("insert_at", () => this._tiles());
    this.overlayMapTypes.addListener("remove_at", () => this._tiles());
    this.overlayMapTypes.addListener("set_at", () => this._tiles());
    this.mapTypes.addListener("owm_types", () => {
      this._applyLook();
      controls.update();
    });
    this._tiles();
    view.start();

    // the first events come after the caller had the time to add its listeners
    setTimeout(() => {
      state.ready = true;
      this.set("projection", mercator);
      this._bounds();
      this._idle();
    });
  }

  // ---- what the rest of the layer asks ------------------------------------------------------

  _view(): View {
    return stateOf(this).view as View;
  }
  _controls(): Controls | undefined {
    return stateOf(this).controls as Controls | undefined;
  }
  _pane(name: Pane): HTMLElement {
    return this._view().panes[name];
  }
  declare center?: LatLng;
  declare zoom?: number;
  declare mapTypeId?: string;

  /** Public zoom: a whole number unless the site wants fractions. */
  _publicZoom(): number {
    const { zoom } = this._view().camera;
    return this._view().fractional ? zoom : Math.round(zoom);
  }

  _camera(settled: boolean) {
    this._publish();
    if (settled) {
      this._controls()?.updateScale();
      this._idle();
    }
  }

  /** What the object says of the camera. */
  _shown(key: CameraKey): LatLng | number {
    const { camera } = this._view();
    if (key === "center") return new LatLng(camera.lat, camera.lng);
    return key === "zoom" ? this._publicZoom() : camera[key];
  }

  _isShown(key: CameraKey, value: unknown): boolean {
    const now = this._shown(key);
    if (!(now instanceof LatLng)) return value === now;
    return (
      value instanceof LatLng &&
      Math.abs(value.lat() - now.lat()) <= 1e-12 &&
      Math.abs(value.lng() - now.lng()) <= 1e-12
    );
  }

  /** The camera's values into the object, each with its event if it changed. */
  _publish() {
    const state = stateOf(this);
    const outer = state.publishing;
    state.publishing = true;
    const changed = CAMERA.filter((key) => !this._isShown(key, this.get(key)));
    // all of them before the first event: its listener may ask for the others, or move the map
    const free = changed.filter((key) => !state.bindings.has(key));
    for (const key of free) (this as Record<string, unknown>)[key] = this._shown(key);
    const pushing = new Set(changed.filter((key) => !free.includes(key)));
    state.pushing = pushing;
    for (const key of changed)
      if (free.includes(key)) this.notify(key);
      else {
        pushing.delete(key);
        super.set(key, this._shown(key));
      }
    // what this map is bound to has limits of its own, and stayed where it was
    const refused = [...state.bindings.keys()].filter(isCamera);
    this._jump(Object.fromEntries(this._others(refused)));
    if (state.ready) this._bounds();
    state.publishing = outer;
  }

  _bounds() {
    const box = this._view().bounds();
    if (!box) return;
    const bounds = new LatLngBounds(box);
    if (box.east - box.west >= 360) bounds._box = { ...box, west: -180, east: 180 };
    else {
      const wrap = (v: number) => new LatLng(0, v).lng();
      bounds._box = { ...box, west: wrap(box.west), east: wrap(box.east) };
    }
    if (bounds.equals(this.get("bounds") as LatLngBounds | undefined)) return;
    this.set("bounds", bounds);
  }

  /** `idle`, once for all that happens in one go, and not before a first view is set. */
  _idle() {
    const state = stateOf(this);
    if (!state.ready || state.idle) return;
    const placed = state.placed as { center: boolean; zoom: boolean };
    if (!placed.center || !placed.zoom) return;
    state.idle = setTimeout(() => {
      state.idle = undefined;
      event.trigger(this, "idle");
      // without an engine nothing will ever load: sites that wait for the tiles go on anyway
      if (state.failed) event.trigger(this, "tilesloaded");
    });
  }

  _failed(reason: string) {
    const state = stateOf(this);
    if (state.failed) return;
    state.failed = true;
    tell(`no base map (${reason})`);
    const p = this.getDiv().ownerDocument.createElement("p");
    p.className = "owm-problem";
    p.setAttribute("role", "alert");
    p.textContent = text("failed");
    this._view().root.append(p);
    event.trigger(this, "tilesloaded");
  }

  /** Whether this map may be turned and tilted: only where a site asks for a vector map. */
  _turns(): boolean {
    return !!this.get("mapId") || this.get("renderingType") === "VECTOR";
  }

  _gestures(): Gestures {
    const handling = String(this.get("gestureHandling") ?? "auto");
    const off = handling === "none";
    const no = (key: string) => this.get(key) === false;
    let cooperative = handling === "cooperative";
    if (handling === "auto") {
      // in a frame, or on a page that scrolls, two fingers move the map (the API does the same)
      const doc = this.getDiv().ownerDocument;
      const win = doc.defaultView;
      const scrolls = doc.documentElement.scrollHeight > (win?.innerHeight ?? 0) + 1;
      const touch = win?.matchMedia?.("(pointer: coarse)").matches ?? false;
      cooperative = touch && (scrolls || win?.parent !== win);
    }
    return {
      drag: !off && !no("draggable"),
      wheel: !off && !no("scrollwheel"),
      doubleClick: !off && !this.get("disableDoubleClickZoom"),
      keyboard: !no("keyboardShortcuts"),
      cooperative,
      rotate: this._turns() && !off,
    };
  }

  _look(): Look {
    const id = this.getMapTypeId();
    const custom = customType(this, id);
    let base = (BUILT_IN.has(id) && !custom ? id : "none") as BaseMap;
    let styles = (this.get("styles") as MapStyleRule[] | null | undefined) ?? [];
    if (custom instanceof StyledMapType) {
      base = "roadmap";
      styles = custom.styles;
    } else if (!BUILT_IN.has(id) && !custom) base = "roadmap";
    if (base === "satellite" || base === "hybrid") {
      tell("aerial images aren't available on other sites yet: the normal map is shown instead");
      base = "roadmap";
    }
    const scheme = this.get("colorScheme");
    const dark =
      scheme === "DARK" ||
      (scheme === "FOLLOW_SYSTEM" &&
        !!this.getDiv().ownerDocument.defaultView?.matchMedia?.("(prefers-color-scheme: dark)")
          .matches);
    return { base, dark, styles: Array.isArray(styles) ? styles : [] };
  }

  _applyLook() {
    const view = this._view();
    if (!view) return;
    view.setLook(this._look());
    this._limits();
    this._tiles();
  }

  _tiles() {
    (stateOf(this).tiles as TileLayers | undefined)?.update();
  }

  _limits() {
    const id = this.getMapTypeId();
    const custom = customType(this, id);
    const number = (v: unknown, normally: number) =>
      v === null || v === undefined || !Number.isFinite(Number(v)) ? normally : Number(v);
    const view = this._view();
    view.fractional = this.get("isFractionalZoomEnabled") === true;
    const restriction = this.get("restriction") as
      | { latLngBounds?: LatLngBounds | LatLngBoundsLiteral; strictBounds?: boolean }
      | null
      | undefined;
    view.restriction = toBounds(restriction?.latLngBounds)?.toJSON();
    view.strict = restriction?.strictBounds === true;
    const min = number(this.get("minZoom"), number(custom?.minZoom, 0));
    const max = number(this.get("maxZoom"), number(custom?.maxZoom, DEFAULT_MAX_ZOOM));
    view.setZoomRange(min, Math.max(min, max));
  }

  _zoomBy(steps: number) {
    const { zoom } = this._view().camera;
    this._view().ease({ zoom: Math.round(zoom) + steps }, 200);
  }

  _triggered(name: string) {
    if (name === "resize") stateOf(this).view && this._view().resize();
  }

  // ---- the documented methods ---------------------------------------------------------------

  /** The camera's values set by name (`map.set("zoom", 5)`, `setOptions`) move the map. */
  override set(key: string, value: unknown) {
    if (stateOf(this).view && isCamera(key)) this._jump({ [key]: value });
    else super.set(key, value);
  }

  /** (Also when what a property is bound to has changed.) */
  override _changed(key: string) {
    if (!stateOf(this).view) return;
    if (isCamera(key)) {
      // all that is bound at once: half of it moved would push the other, old half back
      // (but not what this map is about to tell the other one)
      const { bindings, pushing } = stateOf(this);
      const later = pushing as Set<CameraKey> | undefined;
      const all = CAMERA.filter((k) => k === key || (bindings.has(k) && !later?.has(k)));
      this._jump(Object.fromEntries(this._others(all)));
      // not possible here, or not a `LatLng`: then what is shown goes back
      if (!stateOf(this).publishing && this._others(all).length) this._publish();
      return;
    }
    if (["styles", "mapTypeId", "colorScheme"].includes(key)) this._applyLook();
    if (["minZoom", "maxZoom", "restriction", "isFractionalZoomEnabled"].includes(key))
      this._limits();
    if (GESTURES.includes(key)) this._view().setGestures(this._gestures());
    if (key === "disableDefaultUI" || key === "mapTypeId" || /Control(Options)?$/.test(key))
      this._controls()?.update();
  }

  /** Those of the camera's values in the object that the view doesn't show. */
  _others(keys: CameraKey[]) {
    return keys
      .map((key) => [key, this.get(key) as unknown] as const)
      .filter(([key, v]) => v !== null && v !== undefined && !this._isShown(key, v));
  }

  /**
   * Moves the view at once to values of the camera. What it shows already, or as near to it as
   * its limits allow, is no movement: a page that keeps the values and sets them again, or two
   * maps that follow each other by listeners, would stop the visitor's.
   */
  _jump(values: { [key in CameraKey]?: unknown }, whole = true) {
    const state = stateOf(this);
    const view = this._view();
    const placed = state.placed as { center: boolean; zoom: boolean };
    const later = state.laterFit as LaterFit | undefined;
    const to: Partial<Camera> = {};
    // (a wheel is between two zooms while the map says the nearer one)
    const says = state.publishing === true || view.dragged;
    let first = false;
    for (const key of CAMERA) {
      if (!(key in values)) continue;
      const part = this._part(key, values[key], whole);
      if (!part) continue;
      if (later) Object.assign(later.then, part);
      if (key === "center" || key === "zoom") {
        first ||= !placed[key];
        placed[key] = true;
      }
      const shown = part.lat === undefined ? part[key as keyof Camera] : toLatLng(values[key]);
      if (first || !says || !this._isShown(key, shown)) Object.assign(to, part);
    }
    if (first || (Object.keys(to).length && !view.rests(to, says))) view.setCamera(to);
  }

  /** One of the values as the view has it. */
  _part(key: CameraKey, value: unknown, whole: boolean): Partial<Camera> | undefined {
    if (key === "center") {
      const at = toLatLng(value);
      if (at) return { lat: at.lat(), lng: at.lng() };
      console.error("InvalidValueError: setCenter: not a LatLng or LatLngLiteral", value);
      return undefined;
    }
    const n = value === null ? Number.NaN : Number(value);
    if (!Number.isFinite(n)) {
      console.error(`InvalidValueError: set ${key}: not a number`, value);
      return undefined;
    }
    if (key === "zoom") return { zoom: this._view().fractional || !whole ? n : Math.round(n) };
    if (!this._turns()) return undefined;
    return key === "heading" ? { heading: n } : { tilt: Math.min(67.5, n) };
  }

  setOptions(options?: Record<string, unknown> | null) {
    if (!options) return;
    const { center, zoom, ...rest } = options;
    this.setValues(rest);
    if (center !== undefined && center !== null) this.setCenter(center as LatLngLike);
    if (zoom !== undefined && zoom !== null) this.setZoom(zoom as number);
  }
  getDiv(): HTMLElement {
    return stateOf(this).div as HTMLElement;
  }
  getCenter(): LatLng | undefined {
    return this.center;
  }
  setCenter(center: LatLngLike) {
    this.set("center", center);
  }
  getZoom(): number | undefined {
    return this.zoom;
  }
  setZoom(zoom: number) {
    this.set("zoom", zoom);
  }
  getBounds(): LatLngBounds | undefined {
    return this.get("bounds") as LatLngBounds | undefined;
  }
  getProjection(): Projection | undefined {
    return this.get("projection") as Projection | undefined;
  }
  getMapTypeId(): string {
    return (this.get("mapTypeId") as string | undefined) ?? "roadmap";
  }
  setMapTypeId(id: string) {
    this.set("mapTypeId", id);
  }
  getHeading(): number {
    return (this.get("heading") as number | undefined) ?? 0;
  }
  setHeading(heading: number) {
    this.set("heading", heading);
  }
  getTilt(): number {
    return (this.get("tilt") as number | undefined) ?? 0;
  }
  setTilt(tilt: number) {
    this.set("tilt", tilt);
  }
  setClickableIcons(value: boolean) {
    this.set("clickableIcons", value);
  }
  getClickableIcons(): boolean {
    return this.get("clickableIcons") !== false;
  }
  getRenderingType(): string {
    return "VECTOR";
  }
  setRenderingType(type: string) {
    this.set("renderingType", type);
  }
  getMapCapabilities() {
    return {
      isAdvancedMarkersAvailable: true,
      isDataDrivenStylingAvailable: false,
      isWebGLOverlayViewAvailable: false,
    };
  }
  getStreetView(): unknown {
    const state = stateOf(this);
    state.streetView ??= this.get("streetView") ?? extrasStreetView.make?.();
    return state.streetView;
  }
  setStreetView(panorama: unknown) {
    stateOf(this).streetView = panorama;
    this.set("streetView", panorama);
  }
  getFeatureLayer(featureType: string) {
    tell("styling of boundaries (getFeatureLayer) isn't available");
    return {
      featureType,
      isAvailable: false,
      style: null,
      addListener: () => ({ remove() {} }),
    };
  }

  panTo(target: LatLngLike | LatLngBounds | LatLngBoundsLiteral) {
    const at = toLatLng(target) ?? toBounds(target)?.getCenter();
    if (!at) {
      console.error("InvalidValueError: panTo: not a LatLng or LatLngLiteral", target);
      return;
    }
    (stateOf(this).placed as { center: boolean }).center = true;
    if (stateOf(this).laterFit) this._jump({ center: at });
    else this._view().ease({ lat: at.lat(), lng: at.lng() }, 300);
  }
  panBy(x: number, y: number) {
    const view = this._view();
    const p = view.fromContainer(view.width / 2 + Number(x), view.height / 2 + Number(y));
    view.ease({ lat: p.lat, lng: p.lng }, 300);
  }
  panToBounds(bounds: LatLngBounds | LatLngBoundsLiteral, padding?: Padding) {
    const box = toBounds(bounds);
    if (!box || box.isEmpty()) return;
    const view = this._view();
    const p = sides(padding, 0);
    const a = view.toContainer(box.toJSON().north, box.toJSON().west);
    const b = view.toContainer(box.toJSON().south, box.toJSON().east);
    const shift = (from: number, to: number, min: number, max: number) =>
      to - from > max - min || from < min ? from - min : to > max ? to - max : 0;
    const dx = shift(a.x, b.x, p.left, view.width - p.right);
    const dy = shift(a.y, b.y, p.top, view.height - p.bottom);
    if (dx || dy) this.panBy(dx, dy);
  }
  fitBounds(bounds: LatLngBounds | LatLngBoundsLiteral, padding?: Padding) {
    const box = toBounds(bounds);
    if (!box || box.isEmpty()) return;
    Object.assign(stateOf(this).placed as object, { center: true, zoom: true });
    const view = this._view();
    const state = stateOf(this);
    (state.laterFit as LaterFit | undefined)?.wait.remove();
    state.laterFit = undefined;
    // a hidden map (a closed tab of the page) has no size yet: it fits once it is shown
    if (!view.width || !view.height) {
      const then: Partial<Camera> = {};
      const wait = event.addListenerOnce(this, "resize", () => {
        this.fitBounds(box, padding);
        // (a site may say "resize" while the map is hidden still)
        const still = state.laterFit as LaterFit | undefined;
        if (still) Object.assign(still.then, then);
        view.setCamera(then);
      });
      state.laterFit = { wait, then } satisfies LaterFit;
      return;
    }
    view.setCamera(view.fit(box.toJSON(), sides(padding, 45)));
  }
  moveCamera(options: { center?: LatLngLike; zoom?: number; heading?: number; tilt?: number }) {
    const given = Object.entries(options ?? {}).filter(([, v]) => v !== undefined && v !== null);
    // (between whole zooms too: sites animate the camera with it)
    this._jump(Object.fromEntries(given), false);
  }

  /** (Undocumented, but used: container pixels.) */
  _pixel(at: LatLng): Point {
    const p = this._view().toContainer(at.lat(), at.lng());
    return new Point(p.x, p.y);
  }
}
/** Lets streetView.ts give a map its panorama without an import cycle. */
export const extrasStreetView: { make?: () => unknown } = {};

const DEFAULTS = {
  DEMO_MAP_ID: "DEMO_MAP_ID",
};
export const GoogleMap = publish(MapImpl, "Map", MVCObject, DEFAULTS);
export type GoogleMap = MapImpl;

/** Whether this is one of our maps (and not, say, a street view panorama). */
export const isMap = (x: unknown): x is MapImpl =>
  !!x && typeof x === "object" && hasState(x) && !!stateOf(x).view;

export { env };
