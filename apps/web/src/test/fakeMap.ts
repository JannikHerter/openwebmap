/**
 * A stand-in for MapLibre in the app tests (./app.tsx): no WebGL, no tiles, nothing drawn. It
 * keeps what the app told it (camera, sources, layers, markers, popups) so a test can look at
 * that, and answers feature queries with what the test put into `features`. How the map looks,
 * and whether a click hits what is drawn, only the e2e tests can tell.
 */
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
    this.center = LngLat.convert(options.center);
    this.zoom = options.zoom;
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
      window.addEventListener("hashchange", this.onHash);
      this.on("moveend", () => this.writeHash());
    }
  }

  private onHash = () => {
    const view = /(?:^#|&)map=([^&]+)/.exec(location.hash)?.[1]?.split("/").map(Number);
    if (!view) return;
    const [zoom, lat, lng] = view as [number, number, number];
    this.jumpTo({ center: [lng, lat], zoom });
  };
  private writeHash() {
    const { lng, lat } = this.center;
    const hash = `#map=${+this.zoom.toFixed(2)}/${+lat.toFixed(5)}/${+lng.toFixed(5)}`;
    history.replaceState(history.state, "", hash);
  }

  // style, sources, layers
  setStyle(style: Any, options?: Any) {
    const previous = this.style.layers ? this.getStyle() : undefined;
    const next = options?.transformStyle ? options.transformStyle(previous, style) : style;
    this.style = Object.assign(new Style(), next);
    this.sources = new Map(
      Object.entries(next.sources ?? {}).map(([id, source]) => [
        id,
        this.sources.get(id) ?? this.source(id, source),
      ]),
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
    const changed = () => queueMicrotask(() => this.fire("sourcedata", { sourceId: id }));
    const source = {
      ...spec,
      id,
      // MapLibre's worker, for traffic/flowTransfer.ts
      actorPromise: Promise.resolve({ sendAsync: async () => {} }),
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
        source.setData({ type: "FeatureCollection", features: [...kept, ...(change.add ?? [])] });
      },
      updateImage(options: Any) {
        Object.assign(source, options);
        changed();
        return source;
      },
      setTiles(tiles: string[]) {
        source.tiles = tiles;
        return source;
      },
      setUrl(url: string) {
        source.url = url;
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
    this.sources.set(id, this.source(id, spec));
    return this;
  }
  getSource = (id: string) => this.sources.get(id);
  removeSource(id: string) {
    this.sources.delete(id);
    return this;
  }
  addLayer(layer: Any, before?: string) {
    if (this.getLayer(layer.id)) throw new Error(`Layer "${layer.id}" already exists.`);
    if (layer.source && typeof layer.source === "string" && !this.sources.has(layer.source))
      throw new Error(`Source "${layer.source}" not found.`);
    const at = before ? this.layers.findIndex((l) => l.id === before) : -1;
    this.layers.splice(at < 0 ? this.layers.length : at, 0, { ...layer });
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
  private set(id: string, part: "layout" | "paint", name: string, value: Any) {
    const layer = this.getLayer(id);
    if (layer) layer[part] = { ...layer[part], [name]: value };
    return this;
  }
  setLayoutProperty = (id: string, name: string, value: Any) => this.set(id, "layout", name, value);
  setPaintProperty = (id: string, name: string, value: Any) => this.set(id, "paint", name, value);
  getLayoutProperty = (id: string, name: string) => this.getLayer(id)?.layout?.[name];
  getPaintProperty = (id: string, name: string) => this.getLayer(id)?.paint?.[name];
  setFilter(id: string, filter: Any) {
    const layer = this.getLayer(id);
    if (layer) layer.filter = filter;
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
    return this.features.filter((f) => !layers || (f.layer && layers.includes(f.layer.id)));
  }
  querySourceFeatures(source: string, options?: Any) {
    return this.features.filter(
      (f) =>
        (f.source ?? source) === source &&
        (!options?.sourceLayer || f.sourceLayer === options.sourceLayer),
    );
  }

  // camera: every move arrives at once
  private move(kind: string, options: Any) {
    this.moves.push({ kind, options });
    this.fire("movestart");
    if (options.center) this.center = LngLat.convert(options.center);
    if (options.zoom !== undefined) this.zoom = options.zoom;
    if (options.bearing !== undefined) this.bearing = options.bearing;
    const pitched = options.pitch !== undefined && options.pitch !== this.pitch;
    if (options.pitch !== undefined) this.pitch = options.pitch;
    if (options.padding) this.padding = { ...this.padding, ...options.padding };
    this.fire("move");
    this.fire("zoom");
    if (options.bearing !== undefined) this.fire("rotate");
    if (pitched) {
      this.fire("pitch");
      this.fire("pitchend");
    }
    this.fire("zoomend");
    this.fire("moveend");
    this.settle();
    return this;
  }
  jumpTo = (options: Any) => this.move("jumpTo", options);
  easeTo = (options: Any) => this.move("easeTo", options);
  flyTo = (options: Any) => this.move("flyTo", options);
  panBy = () => this;
  stop = () => this;
  zoomIn = () => this.move("zoomIn", { zoom: this.zoom + 1 });
  zoomOut = () => this.move("zoomOut", { zoom: this.zoom - 1 });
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
  fitBounds(bounds: Any, options: Any = {}) {
    const camera = this.cameraForBounds(bounds, options);
    this.moves.push({ kind: "fitBounds", options: { bounds, ...options } });
    return this.move("fitted", { ...options, ...camera });
  }
  getCenter = () => this.center;
  getZoom = () => this.zoom;
  getBearing = () => this.bearing;
  getPitch = () => this.pitch;
  getPadding = () => this.padding;
  setPadding(padding: Any) {
    this.padding = padding;
    return this;
  }
  getVerticalFieldOfView = () => 36.87;
  isMoving = () => false;
  isZooming = () => false;
  isRotating = () => false;
  isEasing = () => false;
  setMaxBounds() {}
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
    this.pixelRatio = ratio ?? 1;
  }
  _requestRenderFrame(run: () => void) {
    queueMicrotask(run);
  }
  _resizeInternal() {}
  resize() {
    this.fire("resize");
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
    window.removeEventListener("hashchange", this.onHash);
    this.container.replaceChildren();
    this.fire("remove");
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
  constructor(options: Any = {}) {
    super();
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
    return this;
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
  private element = document.createElement("div");
  onAdd() {
    this.element.className = "maplibregl-ctrl";
    return this.element;
  }
  onRemove() {
    this.element.remove();
  }
  setUnit() {}
  trigger = () => true;
}

/** What `import("maplibre-gl")` gives the app in these tests. */
export const fakeMapLibre = {
  Map: FakeMap,
  Marker,
  Popup,
  LngLat,
  LngLatBounds,
  ScaleControl: Control,
  NavigationControl: Control,
  GeolocateControl: Control,
  AttributionControl: Control,
  MapMouseEvent: class {},
  MercatorCoordinate: class {},
  addProtocol() {},
  removeProtocol() {},
  setWorkerUrl() {},
  setWorkerCount() {},
  getWorkerCount: () => 1,
  setMaxParallelImageRequests() {},
  getGlobalDispatcher: () => ({ broadcast: async () => [] }),
};
