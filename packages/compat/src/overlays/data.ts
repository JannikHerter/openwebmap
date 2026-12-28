import { event, type MapsEventListener } from "../base/event.ts";
import { LatLng, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { ControlPosition } from "../constants.ts";
import { extras, isMap, type MapImpl } from "../map/map.ts";
import { DrawingManager } from "./layers.ts";
import { Marker } from "./marker.ts";
import { Polygon, Polyline } from "./shapes.ts";

type Position = number[];
interface GeoJsonGeometry {
  type: string;
  coordinates?: unknown;
  geometries?: GeoJsonGeometry[];
}

/** `google.maps.Data.Geometry` and its kinds. */
export class GeometryImpl {
  declare _type: string;
  declare _parts: Array<LatLng | GeometryImpl>;
  _init(type: string, parts: Array<LatLng | GeometryImpl>) {
    Object.defineProperty(this, "_type", { value: type });
    Object.defineProperty(this, "_parts", { value: parts });
  }
  getType(): string {
    return this._type;
  }
  get(): LatLng | undefined {
    return this._parts[0] as LatLng | undefined;
  }
  getAt(i: number) {
    return this._parts[i];
  }
  getLength(): number {
    return this._parts.length;
  }
  getArray() {
    return [...this._parts];
  }
  forEachLatLng(callback: (at: LatLng) => void) {
    for (const p of this._parts)
      if (p instanceof LatLng) callback(p);
      else (p as GeometryImpl).forEachLatLng(callback);
  }
}
const Geometry = publish(GeometryImpl, "Geometry");
const isGeometry = (x: unknown): x is GeometryImpl => x instanceof Geometry;

const positions = (list: unknown[]) => list.flatMap((p) => toLatLng(p) ?? []);
/** A constructor of one kind, from what the API takes: positions, or lists of them. */
const kind = (type: string, inner?: (value: unknown) => GeometryImpl) => {
  class Kind extends GeometryImpl {
    // biome-ignore lint/suspicious/noExplicitAny: each kind has its own argument
    override _init(value: any) {
      const list = Array.isArray(value) ? value : [value];
      super._init(type, inner ? list.map((v) => (isGeometry(v) ? v : inner(v))) : positions(list));
    }
  }
  return publish(Kind, type, Geometry);
};
const PointKind = kind("Point");
const MultiPoint = kind("MultiPoint");
const LineString = kind("LineString");
const LinearRing = kind("LinearRing");
const PolygonKind = kind("Polygon", (v) => new LinearRing(v));
const MultiLineString = kind("MultiLineString", (v) => new LineString(v));
const MultiPolygon = kind("MultiPolygon", (v) => new PolygonKind(v));
const GeometryCollection = kind("GeometryCollection", (v) => new PointKind(v));

const at = (p: Position) => new LatLng(p[1] as number, p[0] as number);

function fromGeoJson(g: GeoJsonGeometry | null | undefined): GeometryImpl | null {
  if (!g) return null;
  const c = g.coordinates;
  const ring = (r: Position[]) => {
    const [first, last] = [r[0], r.at(-1)];
    // closed there, open here
    const closed = r.length > 1 && first?.[0] === last?.[0] && first?.[1] === last?.[1];
    return new LinearRing((closed ? r.slice(0, -1) : r).map(at));
  };
  switch (g.type) {
    case "Point":
      return new PointKind(at(c as Position));
    case "MultiPoint":
      return new MultiPoint((c as Position[]).map(at));
    case "LineString":
      return new LineString((c as Position[]).map(at));
    case "MultiLineString":
      return new MultiLineString((c as Position[][]).map((l) => new LineString(l.map(at))));
    case "Polygon":
      return new PolygonKind((c as Position[][]).map(ring));
    case "MultiPolygon":
      return new MultiPolygon((c as Position[][][]).map((p) => new PolygonKind(p.map(ring))));
    case "GeometryCollection":
      return new GeometryCollection((g.geometries ?? []).flatMap((x) => fromGeoJson(x) ?? []));
    default:
      return null;
  }
}

function toGeoJson(g: GeometryImpl | null): object | null {
  if (!g) return null;
  const point = (p: LatLng) => [p.lng(), p.lat()];
  const coordinates = (x: GeometryImpl): unknown => {
    const list = x._parts.map((p) =>
      p instanceof LatLng ? point(p) : coordinates(p as GeometryImpl),
    );
    return x._type === "LinearRing" ? [...list, list[0]] : list;
  };
  if (g._type === "GeometryCollection")
    return { type: g._type, geometries: g._parts.map((p) => toGeoJson(p as GeometryImpl)) };
  return {
    type: g._type,
    coordinates: g._type === "Point" ? (coordinates(g) as unknown[])[0] : coordinates(g),
  };
}

const toGeometry = (value: unknown): GeometryImpl | null => {
  if (!value) return null;
  if (isGeometry(value)) return value;
  const p = toLatLng(value as LatLngLike);
  return p ? new PointKind(p) : null;
};

/** `google.maps.Data.Feature` */
export class FeatureImpl {
  _init(options?: {
    geometry?: unknown;
    id?: string | number;
    properties?: Record<string, unknown> | null;
  }) {
    const state = stateOf(this);
    state.geometry = toGeometry(options?.geometry);
    state.id = options?.id;
    state.properties = { ...options?.properties };
  }
  _properties(): Record<string, unknown> {
    return stateOf(this).properties as Record<string, unknown>;
  }
  getId(): string | number | undefined {
    return stateOf(this).id as string | undefined;
  }
  getGeometry(): GeometryImpl | null {
    return stateOf(this).geometry as GeometryImpl | null;
  }
  setGeometry(geometry: unknown) {
    const state = stateOf(this);
    const oldGeometry = state.geometry;
    state.geometry = toGeometry(geometry);
    event.trigger(this, "setgeometry", {
      feature: this,
      newGeometry: state.geometry,
      oldGeometry,
    });
  }
  getProperty(name: string): unknown {
    return this._properties()[name];
  }
  setProperty(name: string, newValue: unknown) {
    const oldValue = this._properties()[name];
    this._properties()[name] = newValue;
    event.trigger(this, "setproperty", { feature: this, name, newValue, oldValue });
  }
  removeProperty(name: string) {
    const oldValue = this._properties()[name];
    delete this._properties()[name];
    event.trigger(this, "removeproperty", { feature: this, name, oldValue });
  }
  forEachProperty(callback: (value: unknown, name: string) => void) {
    for (const [name, value] of Object.entries(this._properties())) callback(value, name);
  }
  toGeoJson(callback: (json: object) => void) {
    callback(this._json());
  }
  _json() {
    const id = this.getId();
    return {
      type: "Feature",
      ...(id === undefined ? {} : { id }),
      geometry: toGeoJson(this.getGeometry()),
      properties: { ...this._properties() },
    };
  }
}
const Feature = publish(FeatureImpl, "Feature");

type Style = Record<string, unknown>;
type StyleOption = Style | ((feature: FeatureImpl) => Style) | null | undefined;

interface Shown {
  setMap(map: MapImpl | null): void;
  setOptions(options: Style): void;
  addListener(name: string, handler: (...args: never[]) => unknown): MapsEventListener;
}

const MOUSE = [
  "click",
  "dblclick",
  "mousedown",
  "mousemove",
  "mouseout",
  "mouseover",
  "mouseup",
  "rightclick",
  "contextmenu",
];

interface Drawn {
  type: string;
  overlay: {
    getPath?(): { getArray(): LatLng[] };
    getPosition?(): LatLng | undefined;
    setMap(map: null): void;
  };
}

/** `google.maps.Data`: GeoJSON features, drawn with markers and shapes. */
export class DataImpl extends MVCObjectImpl {
  override _init(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  _features(): Map<FeatureImpl, Shown[]> {
    const state = stateOf(this);
    state.features ??= new Map();
    return state.features as Map<FeatureImpl, Shown[]>;
  }
  _byId(): Map<string, FeatureImpl> {
    const state = stateOf(this);
    state.byId ??= new Map();
    return state.byId as Map<string, FeatureImpl>;
  }
  _overrides(): Map<FeatureImpl, Style> {
    const state = stateOf(this);
    state.overrides ??= new Map();
    return state.overrides as Map<FeatureImpl, Style>;
  }

  setMap(map: MapImpl | null) {
    this.set("map", map ?? null);
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | undefined;
  }
  setStyle(style: StyleOption) {
    this.set("style", style);
  }
  getStyle(): StyleOption {
    return this.get("style") as StyleOption;
  }
  override _changed(key: string) {
    if (key === "map") for (const feature of this._features().keys()) this._draw(feature);
    if (key === "style") for (const feature of this._features().keys()) this._restyle(feature);
    if (/^(map|controls|controlPosition|drawingMode)$/.test(key)) this._tools(key);
  }

  getControls(): string[] | null {
    return (this.get("controls") as string[] | undefined) ?? null;
  }
  setControls(controls: string[] | null) {
    this.set("controls", controls);
  }
  getControlPosition(): number {
    return (this.get("controlPosition") as number | undefined) ?? ControlPosition.TOP_LEFT;
  }
  setControlPosition(position: number | null) {
    this.set("controlPosition", position);
  }
  getDrawingMode(): string | null {
    return (this.get("drawingMode") as string | undefined) ?? null;
  }
  setDrawingMode(mode: string | null) {
    this.set("drawingMode", mode);
  }

  /** The drawing tools, there only while the site wants them; what they draw becomes a feature. */
  _tools(key: string) {
    const state = stateOf(this);
    let tools = state.tools as InstanceType<typeof DrawingManager> | undefined;
    const controls = this.getControls() ?? [];
    const mode = TOOLS[this.getDrawingMode() ?? ""] ?? null;
    const map = this.getMap();
    if (tools && key === "drawingMode" && controls.length) {
      if (tools.getDrawingMode() !== mode) tools.setDrawingMode(mode);
      return;
    }
    tools?.setMap(null);
    state.tools = undefined;
    if (!isMap(map) || (!controls.length && !mode)) return;
    tools = new DrawingManager({
      drawingMode: mode,
      drawingControl: controls.length > 0,
      drawingControlOptions: {
        position: this.getControlPosition(),
        drawingModes: controls.flatMap((kind) => TOOLS[kind] ?? []),
      },
    });
    state.tools = tools;
    tools.addListener("drawingmode_changed", () => {
      const now = KIND[(state.tools === tools && tools?.getDrawingMode()) || ""] ?? null;
      if (state.tools === tools && now !== this.getDrawingMode()) this.setDrawingMode(now);
    });
    tools.addListener("overlaycomplete", ({ type, overlay }: Drawn) => {
      const path = overlay.getPath?.().getArray();
      const geometry =
        type === "marker"
          ? new PointKind(overlay.getPosition?.() as LatLng)
          : type === "polygon"
            ? new PolygonKind([path as LatLng[]])
            : new LineString(path as LatLng[]);
      overlay.setMap(null);
      const make = this.get("featureFactory") as ((g: unknown) => unknown) | undefined;
      this.add(make ? make(geometry) : new Feature({ geometry }));
    });
    tools.setMap(map);
  }

  add(feature?: unknown): FeatureImpl {
    const f = feature instanceof Feature ? feature : new Feature(feature as object);
    const id = f.getId();
    const old = id === undefined ? undefined : this.getFeatureById(id);
    if (old && old !== f) this.remove(old);
    this._features().set(f, []);
    if (id !== undefined) this._byId().set(String(id), f);
    const again = () => this._features().has(f) && this._draw(f);
    stateOf(f).bound = [
      event.addListener(f, "setgeometry", (e: never) => {
        again();
        event.trigger(this, "setgeometry", e);
      }),
      event.addListener(f, "setproperty", (e: never) => {
        this._restyle(f);
        event.trigger(this, "setproperty", e);
      }),
      event.addListener(f, "removeproperty", (e: never) => {
        this._restyle(f);
        event.trigger(this, "removeproperty", e);
      }),
    ];
    this._draw(f);
    event.trigger(this, "addfeature", { feature: f });
    return f;
  }
  remove(feature: FeatureImpl) {
    const shown = this._features().get(feature);
    if (!shown) return;
    for (const s of shown) s.setMap(null);
    for (const l of (stateOf(feature).bound as MapsEventListener[] | undefined) ?? []) l.remove();
    this._features().delete(feature);
    this._overrides().delete(feature);
    this._byId().delete(String(feature.getId()));
    event.trigger(this, "removefeature", { feature });
  }
  contains(feature: FeatureImpl): boolean {
    return this._features().has(feature);
  }
  forEach(callback: (feature: FeatureImpl) => void) {
    for (const feature of [...this._features().keys()]) callback(feature);
  }
  getFeatureById(id: string | number): FeatureImpl | undefined {
    return this._byId().get(String(id));
  }
  addGeoJson(json: object, options?: { idPropertyName?: string } | null): FeatureImpl[] {
    const g = json as { type?: string; features?: object[]; geometry?: GeoJsonGeometry };
    const list = g.type === "FeatureCollection" ? (g.features ?? []) : [json];
    return list.map((x) => {
      const f = x as {
        id?: string | number;
        type: string;
        geometry?: GeoJsonGeometry;
        properties?: Record<string, unknown>;
      };
      const property = options?.idPropertyName;
      const id = property ? (f.properties?.[property] as string | undefined) : f.id;
      return this.add({
        geometry: fromGeoJson(f.type === "Feature" ? f.geometry : (f as GeoJsonGeometry)),
        properties: f.properties ?? {},
        ...(id === undefined || id === null ? {} : { id }),
      });
    });
  }
  loadGeoJson(
    url: string,
    options?: { idPropertyName?: string } | null,
    callback?: ((features: FeatureImpl[]) => void) | null,
  ) {
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((json: object) => {
        const features = this.addGeoJson(json, options);
        callback?.(features);
      })
      .catch((error: unknown) => console.error(`Data.loadGeoJson: ${url}: ${error}`));
  }
  toGeoJson(callback: (json: object) => void) {
    callback({
      type: "FeatureCollection",
      features: [...this._features().keys()].map((f) => f._json()),
    });
  }
  overrideStyle(feature: FeatureImpl, style: Style) {
    this._overrides().set(feature, { ...this._overrides().get(feature), ...style });
    this._restyle(feature);
  }
  revertStyle(feature?: FeatureImpl | null) {
    const list = feature ? [feature] : [...this._overrides().keys()];
    for (const f of list) {
      this._overrides().delete(f);
      this._restyle(f);
    }
  }

  _styleOf(feature: FeatureImpl): Style {
    const style = this.getStyle();
    const own = typeof style === "function" ? style.call(this, feature) : style;
    return { ...own, ...this._overrides().get(feature) };
  }
  _restyle(feature: FeatureImpl) {
    const style = this._styleOf(feature);
    // (a style that no longer says something goes back to the normal look)
    for (const s of this._features().get(feature) ?? []) s.setOptions({ ...NORMAL, ...style });
  }
  _draw(feature: FeatureImpl) {
    for (const s of this._features().get(feature) ?? []) s.setMap(null);
    const map = this.getMap();
    const shown: Shown[] = [];
    this._features().set(feature, shown);
    if (!isMap(map)) return;
    const options = { ...NORMAL, ...this._styleOf(feature), map };
    const walk = (g: GeometryImpl) => {
      const type = g.getType();
      if (type === "Point" || type === "MultiPoint")
        for (const position of g.getArray()) shown.push(new Marker({ ...options, position }));
      else if (type === "LineString") shown.push(new Polyline({ ...options, path: g.getArray() }));
      else if (type === "Polygon")
        shown.push(
          new Polygon({
            ...options,
            paths: g.getArray().map((ring) => (ring as GeometryImpl).getArray()),
          }),
        );
      else for (const part of g.getArray()) if (isGeometry(part)) walk(part);
    };
    const geometry = feature.getGeometry();
    if (geometry) walk(geometry);
    for (const s of shown)
      for (const name of MOUSE)
        s.addListener(name, (e: object) =>
          event.trigger(this, name, Object.assign(e ?? {}, { feature })),
        );
  }
}

const NORMAL: Style = {
  clickable: true,
  cursor: undefined,
  fillColor: undefined,
  fillOpacity: undefined,
  icon: undefined,
  label: undefined,
  opacity: undefined,
  strokeColor: undefined,
  strokeOpacity: undefined,
  strokeWeight: undefined,
  title: undefined,
  visible: true,
  zIndex: undefined,
};

export const Data = publish(DataImpl, "Data", MVCObject, {
  Feature,
  Geometry,
  Point: PointKind,
  MultiPoint,
  LineString,
  LinearRing,
  Polygon: PolygonKind,
  MultiLineString,
  MultiPolygon,
  GeometryCollection,
});

/** The shapes a visitor can draw into it, and what the drawing tools call them. */
const TOOLS: Record<string, string> = {
  Point: "marker",
  LineString: "polyline",
  Polygon: "polygon",
};
const KIND = Object.fromEntries(Object.entries(TOOLS).map(([kind, tool]) => [tool, kind]));

/** Every map has one of its own: `map.data`. */
extras.data = (map) => new Data({ map });
