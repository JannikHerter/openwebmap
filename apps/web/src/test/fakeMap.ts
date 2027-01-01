/**
 * A stand-in for MapLibre in the app tests (./app.tsx): no WebGL, no tiles, nothing drawn. It
 * keeps what the app told it (camera, sources, layers, markers, popups) so a test can look at
 * that, and answers feature queries with what the test put into `features`. How the map looks,
 * and whether a click hits what is drawn, only the e2e tests can tell.
 */
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import keep from "../../../tiles/keep.json" with { type: "json" };
import { BASEMAP_SOURCE } from "../map/style.ts";

// biome-ignore lint/suspicious/noExplicitAny: stands in for MapLibre's many types
type Any = any;
type Listener = (event: Any) => void;

class Evented {
  private listeners = new Map<string, Set<Listener>>();
  /** on(type, listener), or on(type, layers, listener): kept under "type:layer". */
  on(type: string, layers: Any, listener?: Listener) {
    for (const key of keys(type, listener ? layers : undefined)) {
      const set = this.listeners.get(key) ?? new Set();
      this.listeners.set(key, set.add(listener ?? layers));
    }
    return this;
  }
  off(type: string, layers: Any, listener?: Listener) {
    for (const key of keys(type, listener ? layers : undefined))
      this.listeners.get(key)?.delete(listener ?? layers);
    return this;
  }
  once(type: string, listener: Listener) {
    const run = (event: Any) => {
      this.off(type, run);
      listener(event);
    };
    return this.on(type, run);
  }
  fire(event: string | { type: string }, data: Any = {}) {
    const type = typeof event === "string" ? event : event.type;
    const full = { ...(typeof event === "string" ? {} : event), ...data, type, target: this };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener.call(this, full);
    return this;
  }
}

/** Our basemap has only the attributes that somebody reads: a test must not rely on others. */
function inTheTiles(f: FakeFeature, layer?: string) {
  const rules: { reads: string[] }[] = keep.rules.filter((r) => r.layer === layer);
  for (const name of Object.keys(f.properties ?? {}))
    if (!rules.some((r) => r.reads.includes(name)))
      throw new Error(
        `no "${name}" in the basemap's ${layer}: see scripts/basemap-keep.ts CLICKED`,
      );
}

const EMPTY = { type: "FeatureCollection", features: [] };

const ALLOWED = Symbol.for("owm.allowedLayers");

/** Throws on what MapLibre's style spec doesn't allow: a typo in a layer draws nothing. */
function check(style: Any) {
  const key = JSON.stringify(style, exact);
  if (allowed.has(key)) return;
  const [error] = validateStyleMin({
    version: 8,
    glyphs: "https://localhost/{fontstack}/{range}.pbf",
    sprite: "https://localhost/sprite",
    ...style,
  });
  if (error) throw new Error(`not in MapLibre's style spec: ${error.message}`);
  allowed.add(key);
}
/** What passed the check in this worker: the app sets the same few layers in every test. */
const worker = globalThis as { [ALLOWED]?: Set<string> };
worker[ALLOWED] ??= new Set();
const allowed = worker[ALLOWED];
/** Keeps apart what JSON alone writes the same: no value, undefined, a function; NaN, null. */
const exact = (_: string, value: unknown) =>
  ["undefined", "function"].includes(typeof value) ||
  (typeof value === "number" && !Number.isFinite(value))
    ? `not JSON: ${value}`
    : value;

const keys = (type: string, layers: string | string[] | undefined) =>
  layers === undefined ? [type] : [layers].flat().map((layer) => `${type}:${layer}`);

export class LngLat {
  lng: number;
  lat: number;
  constructor(lng: number, lat: number) {
    this.lng = lng;
    this.lat = lat;
  }
  toArray(): [number, number] {
    return [this.lng, this.lat];
  }
  wrap() {
    return this;
  }
  static convert(value: Any): LngLat {
    if (value instanceof LngLat) return value;
    return Array.isArray(value)
      ? new LngLat(value[0], value[1])
      : new LngLat(value.lng ?? value.lon, value.lat);
  }
}

export class LngLatBounds {
  sw: LngLat;
  ne: LngLat;
  constructor(sw: Any, ne?: Any) {
    const [a, b] = ne ? [sw, ne] : sw.length === 4 ? [sw.slice(0, 2), sw.slice(2)] : sw;
    this.sw = LngLat.convert(a);
    this.ne = LngLat.convert(b);
  }
  getWest = () => this.sw.lng;
  getSouth = () => this.sw.lat;
  getEast = () => this.ne.lng;
  getNorth = () => this.ne.lat;
  getCenter = () => new LngLat((this.sw.lng + this.ne.lng) / 2, (this.sw.lat + this.ne.lat) / 2);
  toArray = () => [this.sw.toArray(), this.ne.toArray()];
  contains(value: Any) {
    const { lng, lat } = LngLat.convert(value);
    return lng >= this.sw.lng && lng <= this.ne.lng && lat >= this.sw.lat && lat <= this.ne.lat;
  }
  extend(value: Any) {
    const { lng, lat } = LngLat.convert(value);
    this.sw = new LngLat(Math.min(this.sw.lng, lng), Math.min(this.sw.lat, lat));
    this.ne = new LngLat(Math.max(this.ne.lng, lng), Math.max(this.ne.lat, lat));
    return this;
  }
}

const mercatorY = (lat: number) =>
  (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
const latFromY = (y: number) => (Math.atan(Math.exp((1 - 2 * y) * Math.PI)) * 360) / Math.PI - 90;

/** A feature a test puts on the map: queries for its layer (or source layer) find it. */
export interface FakeFeature {
  layer?: { id: string };
  source?: string;
  sourceLayer?: string;
  id?: number | string;
  geometry: { type: string; coordinates: Any };
  properties: Record<string, unknown>;
}

/** Of a class of its own: MapView patches the prototype of a map's style. */
class Style {
  addLayer() {}
  addSource() {}
}

export class FakeMap extends Evented {
  /** Every map made since the last reset; the app's is the newest (React's StrictMode). */
  static made: FakeMap[] = [];
  /** What the tiles would hold. A query returns those of the layers it names. */
  features: FakeFeature[] = [];
  sources = new Map<string, Any>();
  layers: Any[] = [];
  images = new Map<string, Any>();
  featureStates = new Map<string, Any>();
  /** The camera moves the app asked for, newest last. */
  moves: { kind: string; options: Any }[] = [];
  removed = false;
  /** Moves take their `duration` (for tests with a clock); else they arrive at once. */
  animates = false;
  private landing: ReturnType<typeof setTimeout> | undefined;
  private endMove: (() => void) | undefined;
  private zooms = false;
  style: Any = new Style();
  width = 1024;
  height = 768;
  private center: LngLat;
  private zoom: number;
  private bearing: number;
  private pitch: number;
  private padding: Any = { top: 0, bottom: 0, left: 0, right: 0 };
  private container: HTMLElement;
  private canvas = document.createElement("canvas");
  private corners: Record<string, HTMLElement> = {};
  private cursor = document.createElement("div");
  private terrain: Any = null;
  private pixelRatio = 1;

  constructor(options: Any) {
    super();
    this.container = options.container;
    // as large as the map, or the app takes every pin for hidden and centres on it
    for (const el of [this.container, this.canvas])
      Object.defineProperties(el, {
        clientWidth: { configurable: true, get: () => this.width },
        clientHeight: { configurable: true, get: () => this.height },
      });
    const start = options.bounds
      ? this.cameraForBounds(options.bounds, options.fitBoundsOptions)
      : options;
    this.center = LngLat.convert(start.center);
    this.zoom = start.zoom;
    if (options.maxBounds) this.setMaxBounds(options.maxBounds);
    this.bearing = options.bearing ?? 0;
    this.pitch = options.pitch ?? 0;
    this.canvas.className = "maplibregl-canvas";
    this.canvas.tabIndex = 0;
    this.container.append(this.canvas, this.cursor);
    for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
      const el = document.createElement("div");
      this.corners[corner] = el;
      this.container.append(el);
    }
    FakeMap.made.push(this);
    if (options.hash) {
      this._hash = {
        addTo: () => {
          window.addEventListener("hashchange", this.onHash);
          this.on("moveend", this.writeHash);
        },
        remove: () => {
          window.removeEventListener("hashchange", this.onHash);
          this.off("moveend", this.writeHash);
        },
      };
      this._hash.addTo();
    }
  }

  /** MapLibre's own, which live/LiveShare.tsx takes off the map for a while. */
  _hash?: { addTo(): void; remove(): void };

  private onHash = () => {
    const view = /(?:^#|&)map=([^&]+)/.exec(location.hash)?.[1]?.split("/").map(Number);
    if (!view || view.length < 3 || view.some(Number.isNaN)) return;
    // happy-dom tells of its own replaceState too, a browser doesn't
    if (location.hash === this.hash()) return;
    const [zoom, lat, lng] = view as [number, number, number];
    this.jumpTo({ center: [lng, lat], zoom });
  };
  private hash() {
    const { lng, lat } = this.center;
    // like MapLibre's, next to what else is there
    const others = location.hash
      .slice(1)
      .split("&")
      .filter((p) => p && !p.startsWith("map="));
    const view = `map=${+this.zoom.toFixed(2)}/${+lat.toFixed(5)}/${+lng.toFixed(5)}`;
    return `#${[...others, view].join("&")}`;
  }
  private writeHash = () => history.replaceState(history.state, "", this.hash());

  // style, sources, layers
  setStyle(style: Any, options?: Any) {
    const previous = this.style.layers ? this.getStyle() : undefined;
    const next = options?.transformStyle ? options.transformStyle(previous, style) : style;
    this.style = Object.assign(new Style(), next);
    this.sources = new Map(
      Object.entries<Any>(next.sources ?? {}).map(([id, source]) => {
        const now = this.sources.get(id);
        // other tiles or another box under the same name: MapLibre takes the old source away
        const same = now && `${now.tiles} ${now.bounds}` === `${source.tiles} ${source.bounds}`;
        return [id, same ? now : this.source(id, source)];
      }),
    );
    this.layers = [...(next.layers ?? [])];
    // MapLibre tells it later too: the app listens only after setStyle
    queueMicrotask(() => {
      if (this.removed) return;
      this.fire("style.load");
      this.fire("styledata");
      this.settle();
    });
    return this;
  }
  /** Everything has loaded and drawn. */
  settle() {
    this.fire("sourcedata", { sourceId: "basemap", isSourceLoaded: true });
    this.fire("render");
    this.fire("idle");
  }
  getStyle() {
    const sources = Object.fromEntries([...this.sources].map(([id, s]) => [id, s.serialize()]));
    return { ...this.style, sources, layers: [...this.layers] };
  }
  isStyleLoaded = () => true;
  loaded = () => true;
  areTilesLoaded = () => true;
  isSourceLoaded = () => true;
  private source(id: string, spec: Any) {
    // (the source loads again, whole)
    const started = () => this.fire("sourcedataloading", { sourceId: id });
    const changed = () => queueMicrotask(() => this.fire("sourcedata", { sourceId: id }));
    const source = {
      ...spec,
      id,
      // MapLibre's worker, for traffic/flowTransfer.ts
      actorPromise: Promise.resolve({ sendAsync: async () => {} }),
      loaded: () => true,
      serialize: () => ({ ...spec, ...(source.data !== undefined ? { data: source.data } : {}) }),
      setData(data: Any) {
        source.data = data;
        changed();
        return source;
      },
      async updateData(change: Any) {
        const kept = (change.removeAll ? [] : (source.data?.features ?? [])).filter(
          (f: Any) => !change.remove?.includes(f.id),
        );
        const features = [...kept, ...(change.add ?? [])].map((f: Any) => {
          const update = change.update?.find((u: Any) => u.id === f.id);
          const set = (update?.addOrUpdateProperties ?? []).map((p: Any) => [p.key, p.value]);
          return update ? { ...f, properties: { ...f.properties, ...Object.fromEntries(set) } } : f;
        });
        source.setData({ type: "FeatureCollection", features });
      },
      updateImage(options: Any) {
        Object.assign(source, options);
        changed();
        return source;
      },
      setTiles(tiles: string[]) {
        source.tiles = tiles;
        started();
        return source;
      },
      setUrl(url: string) {
        source.url = url;
        started();
        return source;
      },
      async getClusterExpansionZoom() {
        return 14;
      },
    };
    return source;
  }
  addSource(id: string, spec: Any) {
    if (this.sources.has(id)) throw new Error(`Source "${id}" already exists.`);
    check({ sources: { [id]: spec }, layers: [] });
    this.sources.set(id, this.source(id, spec));
    return this;
  }
  getSource = (id: string) => this.sources.get(id);
  // What MapLibre refuses, with an error only the console shows, fails the test here.
  removeSource(id: string) {
    if (!this.sources.has(id)) throw new Error(`There is no source with this ID=${id}`);
    const user = this.layers.find((l) => l.source === id);
    if (user) throw new Error(`Source "${id}" is still used by layer "${user.id}".`);
    this.sources.delete(id);
    return this;
  }
  addLayer(layer: Any, before?: string) {
    if (this.getLayer(layer.id)) throw new Error(`Layer "${layer.id}" already exists.`);
    if (layer.source && typeof layer.source === "string" && !this.sources.has(layer.source))
      throw new Error(`Source "${layer.source}" not found.`);
    if (before && !this.getLayer(before))
      throw new Error(`Cannot add layer "${layer.id}" before non-existing layer "${before}".`);
    this.checkLayer(layer);
    const at = before ? this.layers.findIndex((l) => l.id === before) : this.layers.length;
    this.layers.splice(at, 0, { ...layer });
    return this;
  }
  getLayer = (id: string) => this.layers.find((l) => l.id === id);
  getLayersOrder = () => this.layers.map((l) => l.id);
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l.id !== id);
    return this;
  }
  moveLayer(id: string, before?: string) {
    const layer = this.getLayer(id);
    this.removeLayer(id);
    return this.addLayer(layer, before);
  }
  /** The app adds its layers without MapLibre's own check (MapView.tsx addWithoutValidation). */
  private checkLayer(layer: Any) {
    const id = typeof layer.source === "string" ? layer.source : undefined;
    const source = id && this.sources.get(id)?.serialize();
    const { data, ...spec } = source ?? {};
    const sources = source ? { [id as string]: data ? { ...spec, data: EMPTY } : spec } : {};
    check({ sources, layers: [layer] });
  }
  private set(id: string, part: "layout" | "paint", name: string, value: Any) {
    const layer = this.getLayer(id);
    if (!layer) return this;
    layer[part] = { ...layer[part], [name]: value };
    this.checkLayer(layer);
    return this;
  }
  setLayoutProperty = (id: string, name: string, value: Any) => this.set(id, "layout", name, value);
  setPaintProperty = (id: string, name: string, value: Any) => this.set(id, "paint", name, value);
  getLayoutProperty = (id: string, name: string) => this.getLayer(id)?.layout?.[name];
  getPaintProperty = (id: string, name: string) => this.getLayer(id)?.paint?.[name];
  setFilter(id: string, filter: Any) {
    const layer = this.getLayer(id);
    if (!layer) return this;
    layer.filter = filter ?? undefined;
    if (filter) this.checkLayer(layer);
    return this;
  }
  setLayerZoomRange(id: string, minzoom: number, maxzoom: number) {
    const layer = this.getLayer(id);
    if (layer) Object.assign(layer, { minzoom, maxzoom });
    return this;
  }
  getFilter = (id: string) => this.getLayer(id)?.filter;
  hasImage = (id: string) => this.images.has(id);
  addImage(id: string, image: Any) {
    this.images.set(id, image);
    return this;
  }
  getImage = (id: string) => this.images.get(id);
  setMissingStyleImageResolver() {}
  private stateKey = (f: Any) => `${f.source}/${f.sourceLayer ?? ""}/${f.id}`;
  setFeatureState(feature: Any, state: Any) {
    const key = this.stateKey(feature);
    this.featureStates.set(key, { ...this.featureStates.get(key), ...state });
  }
  getFeatureState = (feature: Any) => this.featureStates.get(this.stateKey(feature)) ?? {};
  removeFeatureState(feature: Any) {
    this.featureStates.delete(this.stateKey(feature));
  }
  setProjection(projection: Any) {
    this.style.projection = projection;
    return this;
  }
  getProjection = () => this.style.projection;
  setTerrain(terrain: Any) {
    this.terrain = terrain;
    return this;
  }
  getTerrain = () => this.terrain;
  refreshTiles() {}
  triggerRepaint() {}

  // what the tiles hold, as the test said
  queryRenderedFeatures(geometry?: Any, options?: Any) {
    const { layers } = options ?? (geometry?.layers ? geometry : {});
    const found = this.features.filter((f) => !layers || (f.layer && layers.includes(f.layer.id)));
    for (const f of found) {
      const layer = this.style.layers?.find((l: Any) => l.id === f.layer?.id);
      if (layer?.source === BASEMAP_SOURCE) inTheTiles(f, layer["source-layer"]);
    }
    return found;
  }
  querySourceFeatures(source: string, options?: Any) {
    const found = this.features.filter(
      (f) =>
        (f.source ?? source) === source &&
        (!options?.sourceLayer || f.sourceLayer === options.sourceLayer),
    );
    if (source === BASEMAP_SOURCE) for (const f of found) inTheTiles(f, f.sourceLayer);
    return found;
  }

  // camera (`data`: what the app adds to its events)
  private move(kind: string, options: Any, data?: Any) {
    this.moves.push({ kind, options });
    this.stop();
    // as in MapLibre, a jump and a new size tell of a move too, but the map isn't moving then
    if (kind !== "jumpTo") this.endMove = () => this.fire("moveend", data);
    // a flight zooms out and in on the way, also when it ends at the zoom it began at
    this.zooms = kind === "flyTo" || (options.zoom ?? this.zoom) !== this.zoom;
    this.fire("movestart", data);
    this.fire("zoomstart", data);
    if (this.animates && this.endMove && options.duration)
      this.landing = setTimeout(() => this.arrive(options, data), options.duration);
    else this.arrive(options, data);
    return this;
  }
  private arrive(options: Any, data?: Any) {
    // MapLibre skips easing altogether for an instant move (including reduced motion).
    if (this.animates && options.duration) options.easing?.(1);
    if (options.center)
      this.center = this.cameraUpdate?.().center ?? LngLat.convert(options.center);
    if (options.zoom !== undefined) this.zoom = options.zoom;
    if (options.bearing !== undefined) this.bearing = options.bearing;
    const pitched = options.pitch !== undefined && options.pitch !== this.pitch;
    if (options.pitch !== undefined) this.pitch = options.pitch;
    if (options.padding) this.padding = { ...this.padding, ...options.padding };
    this.fire("move", data);
    this.fire("zoom", data);
    if (options.bearing !== undefined) this.fire("rotate");
    if (pitched) {
      this.fire("pitch");
      this.fire("pitchend");
    }
    this.fire("zoomend", data);
    this.endMove = undefined;
    this.fire("moveend", data);
    this.settle();
  }
  jumpTo = (options: Any, data?: Any) => this.move("jumpTo", options, data);
  easeTo = (options: Any, data?: Any) => this.move("easeTo", options, data);
  flyTo = (options: Any, data?: Any) => this.move("flyTo", options, data);
  panBy = () => this;
  /** Ends a move where it is: for these tests, where it began. */
  stop() {
    const end = this.endMove;
    clearTimeout(this.landing);
    this.endMove = undefined;
    end?.();
    return this;
  }
  zoomIn = (_?: Any, data?: Any) => this.move("zoomIn", { zoom: this.zoom + 1 }, data);
  zoomOut = (_?: Any, data?: Any) => this.move("zoomOut", { zoom: this.zoom - 1 }, data);
  setCenter = (center: Any) => this.move("jumpTo", { center });
  setZoom = (zoom: number) => this.move("jumpTo", { zoom });
  setPitch = (pitch: number) => this.move("jumpTo", { pitch });
  setBearing = (bearing: number) => this.move("jumpTo", { bearing });
  cameraForBounds(bounds: Any, options: Any = {}) {
    const box = bounds instanceof LngLatBounds ? bounds : new LngLatBounds(bounds);
    const wide = (box.getEast() - box.getWest()) / 360;
    const high = mercatorY(box.getSouth()) - mercatorY(box.getNorth());
    const fit = Math.log2(
      Math.min(this.width / 512 / Math.max(wide, 1e-9), this.height / 512 / Math.max(high, 1e-9)),
    );
    return { center: box.getCenter(), zoom: Math.min(fit, options.maxZoom ?? 22), bearing: 0 };
  }
  fitBounds(bounds: Any, options: Any = {}, data?: Any) {
    const camera = this.cameraForBounds(bounds, options);
    this.moves.push({ kind: "fitBounds", options: { bounds, ...options } });
    return this.move("fitted", { ...options, ...camera }, data);
  }
  getCenter = () => this.center;
  getZoom = () => this.zoom;
  getBearing = () => this.bearing;
  getPitch = () => this.pitch;
  getPadding = () => this.padding;
  private cameraUpdate: (() => { center?: LngLat }) | null = null;
  setTransformCameraUpdate(update: typeof this.cameraUpdate) {
    this.cameraUpdate = update;
  }
  /** Draw an intermediate frame of a move whose path the app supplies. */
  cameraFrame(t: number) {
    this.moves.at(-1)?.options.easing?.(t);
    this.center = this.cameraUpdate?.().center ?? this.center;
    this.fire("move");
  }
  setPadding(padding: Any) {
    this.padding = padding;
    return this;
  }
  getVerticalFieldOfView = () => 36.87;
  isMoving = () => !!this.endMove;
  isZooming = () => this.isMoving() && this.zooms;
  isRotating = () => false;
  isEasing = () => false;
  maxBounds?: LngLatBounds;
  setMaxBounds(bounds?: Any) {
    this.maxBounds = bounds ? new LngLatBounds(bounds) : undefined;
  }
  setMinZoom() {}
  setMaxZoom() {}
  getMinZoom = () => 0;
  getMaxZoom = () => 22;
  private get scale() {
    return 512 * 2 ** this.zoom;
  }
  project(value: Any) {
    const { lng, lat } = LngLat.convert(value);
    return {
      x: ((lng - this.center.lng) / 360) * this.scale + this.width / 2,
      y: (mercatorY(lat) - mercatorY(this.center.lat)) * this.scale + this.height / 2,
    };
  }
  unproject(point: Any) {
    const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
    return new LngLat(
      this.center.lng + ((x - this.width / 2) / this.scale) * 360,
      latFromY(mercatorY(this.center.lat) + (y - this.height / 2) / this.scale),
    );
  }
  getBounds() {
    return new LngLatBounds(
      this.unproject([0, this.height]).toArray(),
      this.unproject([this.width, 0]).toArray(),
    );
  }

  // the page around it
  getContainer = () => this.container;
  getCanvasContainer = () => this.container;
  getCanvas = () => this.canvas;
  getPixelRatio = () => this.pixelRatio;
  setPixelRatio(ratio: number | null) {
    this.pixelRatio = ratio ?? window.devicePixelRatio;
  }
  _requestRenderFrame(run: () => void) {
    queueMicrotask(run);
  }
  _resizeInternal() {}
  resize() {
    const still = !this.isMoving();
    if (still) this.fire("movestart").fire("move");
    this.fire("resize");
    if (still) this.fire("moveend");
    return this;
  }
  addControl(control: Any, corner = "top-right") {
    this.corners[corner]?.append(control.onAdd(this));
    return this;
  }
  removeControl(control: Any) {
    control.onRemove?.(this);
    return this;
  }
  hasControl = () => false;
  private handler = { enable() {}, disable() {}, isEnabled: () => true, isActive: () => false };
  dragPan = this.handler;
  dragRotate = this.handler;
  scrollZoom = this.handler;
  keyboard = { ...this.handler, enableRotation() {}, disableRotation() {} };
  boxZoom = this.handler;
  doubleClickZoom = this.handler;
  touchZoomRotate = { ...this.handler, enableRotation() {}, disableRotation() {} };
  touchPitch = this.handler;
  remove() {
    this.removed = true;
    this._hash?.remove();
    this.container.replaceChildren();
    this.fire("remove");
  }

  override fire(event: Any, data: Any = {}) {
    if (!(event instanceof MapMouseEvent)) return super.fire(event, data);
    this.pointer(event.type, event.lngLat.toArray());
    return this;
  }

  // for the tests
  /** A click (or "contextmenu", …) at a place on the map, as MapLibre reports it. */
  pointer(type: string, at: [number, number]) {
    const lngLat = new LngLat(...at);
    const point = this.project(lngLat);
    const originalEvent = new MouseEvent(type, { clientX: point.x, clientY: point.y });
    let prevented = false;
    const event = {
      lngLat,
      point,
      originalEvent,
      preventDefault: () => {
        prevented = true;
      },
      get defaultPrevented() {
        return prevented;
      },
    };
    this.fire(type, event);
    for (const id of new Set(this.features.map((f) => f.layer?.id)))
      if (id)
        this.fire(`${type}:${id}`, {
          ...event,
          features: this.queryRenderedFeatures({ layers: [id] }),
        });
  }
  /** The features the app gave a GeoJSON source. */
  data = (source: string): Any[] => this.sources.get(source)?.data?.features ?? [];
}

class Marker extends Evented {
  private element: HTMLElement;
  private at = new LngLat(0, 0);
  private popup: Popup | undefined;
  private draggable: boolean;
  constructor(options: Any = {}) {
    super();
    this.element = options.element ?? document.createElement("div");
    this.element.classList.add("maplibregl-marker");
    this.draggable = !!options.draggable;
    // so a test can drag it: Object.assign(marker element).marker
    (this.element as Any).marker = this;
  }
  setLngLat(value: Any) {
    this.at = LngLat.convert(value);
    return this;
  }
  getLngLat = () => this.at;
  addTo(map: FakeMap) {
    map.getContainer().append(this.element);
    return this;
  }
  remove() {
    this.element.remove();
    return this;
  }
  getElement = () => this.element;
  setPopup(popup?: Popup) {
    this.popup = popup;
    return this;
  }
  getPopup = () => this.popup;
  setDraggable(draggable: boolean) {
    this.draggable = draggable;
    return this;
  }
  isDraggable = () => this.draggable;
  setRotation = () => this;
  setOffset = () => this;
  setPitchAlignment = () => this;
  setRotationAlignment = () => this;
  setOpacity = () => this;
}

class Popup extends Evented {
  private element = document.createElement("div");
  private content = document.createElement("div");
  private at = new LngLat(0, 0);
  private map: FakeMap | undefined;
  private focusAfterOpen: boolean;
  constructor(options: Any = {}) {
    super();
    this.focusAfterOpen = options.focusAfterOpen ?? true;
    this.element.className = `maplibregl-popup ${options.className ?? ""}`;
    this.content.className = "maplibregl-popup-content";
    this.element.append(this.content);
    if (options.closeButton === false) return;
    const close = document.createElement("button");
    close.className = "maplibregl-popup-close-button";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => this.remove());
    this.element.append(close);
  }
  setLngLat(value: Any) {
    this.at = LngLat.convert(value);
    return this;
  }
  getLngLat = () => this.at;
  setDOMContent(node: Node) {
    this.content.replaceChildren(node);
    this.focusFirst();
    return this;
  }
  /** As MapLibre does when a popup opens, and when an open one gets new content. */
  private focusFirst() {
    if (this.map && this.focusAfterOpen)
      this.element.querySelector<HTMLElement>("a[href], button, input, select")?.focus();
  }
  setText(text: string) {
    this.content.textContent = text;
    return this;
  }
  setMaxWidth = () => this;
  setOffset = () => this;
  setPadding = () => this;
  addClassName(name: string) {
    this.element.classList.add(name);
    return this;
  }
  addTo(map: FakeMap) {
    this.map = map;
    map.getContainer().append(this.element);
    this.focusFirst();
    this.fire("open");
    return this;
  }
  isOpen = () => !!this.map;
  getElement = () => this.element;
  remove() {
    if (!this.map) return this;
    this.map = undefined;
    this.element.remove();
    this.fire("close");
    return this;
  }
}

/** A control that is only an element in its corner. */
class Control extends Evented {
  protected element = document.createElement("div");
  onAdd() {
    this.element.className = "maplibregl-ctrl";
    return this.element;
  }
  onRemove() {
    this.element.remove();
  }
  trigger = () => true;
}

/** Says its unit ("metric") instead of a distance: nothing is measured here. */
class ScaleControl extends Control {
  override onAdd() {
    super.onAdd().classList.add("maplibregl-ctrl-scale");
    return this.element;
  }
  setUnit(unit: string) {
    this.element.textContent = unit;
  }
}

/** The device's position on the map: a dot from the first fix on (its accuracy isn't drawn). */
class GeolocateControl extends Control {
  private map: FakeMap | undefined;
  private watch: number | undefined;
  private dot = document.createElement("div");
  override onAdd(map?: FakeMap) {
    this.map = map;
    return super.onAdd();
  }
  override onRemove() {
    if (this.watch !== undefined) navigator.geolocation.clearWatch(this.watch);
    this.watch = undefined;
    this.dot.remove();
    super.onRemove();
  }
  override trigger = () => {
    this.watch ??= navigator.geolocation.watchPosition(
      (fix) => {
        this.dot.className = "maplibregl-user-location-dot";
        this.map?.getContainer().append(this.dot);
        this.fire("geolocate", { coords: fix.coords, timestamp: fix.timestamp });
      },
      (error) => this.fire("error", { code: error.code }),
    );
    return true;
  };
}

/** A click the app makes itself (map/MapKeyboard.tsx): `fire` runs it like a real one. */
class MapMouseEvent {
  type: string;
  lngLat: LngLat;
  constructor(type: string, map: FakeMap, original: MouseEvent) {
    const { left, top } = map.getCanvas().getBoundingClientRect();
    this.type = type;
    this.lngLat = map.unproject([original.clientX - left, original.clientY - top]);
  }
}

/** What `import("maplibre-gl")` gives the app in these tests. */
export const fakeMapLibre = {
  Map: FakeMap,
  Marker,
  Popup,
  LngLat,
  LngLatBounds,
  ScaleControl,
  NavigationControl: Control,
  GeolocateControl,
  AttributionControl: Control,
  MapMouseEvent,
  MercatorCoordinate: class {},
  addProtocol(_scheme: string, _load: Any) {},
  removeProtocol() {},
  setWorkerUrl() {},
  setWorkerCount() {},
  getWorkerCount: () => 1,
  setMaxParallelImageRequests() {},
  getGlobalDispatcher: () => ({ broadcast: async () => [], on() {} }),
};
