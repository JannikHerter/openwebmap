import { tell } from "../base/env.ts";
import { event } from "../base/event.ts";
import {
  type LatLng,
  LatLngBounds,
  type LatLngBoundsLiteral,
  type LatLngLike,
  toBounds,
  toLatLng,
} from "../base/latlng.ts";
import { MVCArray, MVCObject, MVCObjectImpl, toMvcArray } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { spherical } from "../geometry/spherical.ts";
import { isMap, type MapImpl } from "../map/map.ts";
import { mouseEvent, take } from "../map/mouse.ts";
import { TILE } from "../map/projection.ts";
import type { View } from "../map/view.ts";
import { InfoWindow } from "./infoWindow.ts";
import { Marker } from "./marker.ts";
import { Circle, type Path, Polygon, Polyline, Rectangle, track } from "./shapes.ts";

/** Something that is on one map or on none. */
abstract class OnMapImpl extends MVCObjectImpl {
  override _init(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  setMap(map: MapImpl | null) {
    this.set("map", map ?? null);
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | undefined;
  }
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  override _changed(key: string) {
    if (key !== "map") return;
    const state = stateOf(this);
    (state.off as (() => void) | undefined)?.();
    const map = this.getMap();
    state.off = isMap(map) ? this._on(map) : undefined;
  }
  /** Returns how to take it off again. */
  abstract _on(map: MapImpl): () => void;
}

const baseLayer = (name: string, layer: "traffic" | "transit" | "bicycling") => {
  class LayerImpl extends OnMapImpl {
    _on(map: MapImpl) {
      tell(`${name} isn't drawn yet`);
      map._view().setLayer(layer, true);
      return () => map._view().setLayer(layer, false);
    }
  }
  return publish(LayerImpl, name, MVCObject);
};
export const TrafficLayer = baseLayer("TrafficLayer", "traffic");
export const TransitLayer = baseLayer("TransitLayer", "transit");
export const BicyclingLayer = baseLayer("BicyclingLayer", "bicycling");

/** `google.maps.GroundOverlay`: a picture over an area. */
export class GroundOverlayImpl extends OnMapImpl {
  override _init(
    url?: string | null | unknown,
    bounds?: LatLngBounds | LatLngBoundsLiteral | null,
    options?: Record<string, unknown>,
  ) {
    this.set("url", url);
    this.set("bounds", toBounds(bounds));
    this.setValues(options);
  }
  getUrl(): string {
    return String(this.get("url"));
  }
  getBounds(): LatLngBounds | undefined {
    return this.get("bounds") as LatLngBounds | undefined;
  }
  getOpacity(): number {
    return Number(this.get("opacity") ?? 1);
  }
  setOpacity(opacity: number) {
    this.set("opacity", opacity);
    const img = stateOf(this).img as HTMLElement | undefined;
    if (img) img.style.opacity = String(opacity);
  }
  _on(map: MapImpl) {
    const view = map._view();
    const img = view.root.ownerDocument.createElement("img");
    img.alt = "";
    img.draggable = false;
    img.src = this.getUrl();
    img.style.cssText = `position:absolute;max-width:none;opacity:${this.getOpacity()}`;
    img.style.pointerEvents = this.get("clickable") === false ? "none" : "auto";
    for (const name of ["click", "dblclick"] as const)
      img.addEventListener(name, (e) => {
        take(e);
        event.trigger(this, name, mouseEvent(view, e));
      });
    stateOf(this).img = img;
    view.panes.overlayLayer.prepend(img);
    img.style.pointerEvents = this.get("clickable") === false ? "none" : "auto";
    const drawn = { draw: () => stretch(img, view, this.getBounds()) };
    view.add(drawn);
    return () => {
      view.delete(drawn);
      img.remove();
    };
  }
}
export const GroundOverlay = publish(GroundOverlayImpl, "GroundOverlay", MVCObject);

function stretch(el: HTMLElement, view: View, bounds: LatLngBounds | undefined) {
  if (!bounds) return;
  const { south, west, north, east } = bounds.toJSON();
  // from its middle: of a picture as wide as the world, both edges are the same place
  const degrees = (east < west ? east + 360 : east) - west;
  const top = view.toPane(north, west + degrees / 2);
  const bottom = view.toPane(south, west + degrees / 2);
  const width = (degrees / 360) * TILE * view.scale();
  el.style.left = `${top.x - width / 2}px`;
  el.style.top = `${top.y}px`;
  el.style.width = `${width}px`;
  el.style.height = `${bottom.y - top.y}px`;
}

/** `aabbggrr` of KML as a colour and an opacity. */
function kmlColor(text: string | undefined): { color: string; opacity: number } | undefined {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text?.trim() ?? "");
  if (!m) return undefined;
  return { color: `#${m[4]}${m[3]}${m[2]}`, opacity: Number.parseInt(m[1] as string, 16) / 255 };
}

/** The first element of that name inside, whatever its namespace. */
const child = (el: Element | Document | undefined, name: string) =>
  el?.getElementsByTagNameNS("*", name)[0];
const textOf = (el: Element | undefined, name: string) => child(el, name)?.textContent?.trim();

/** `google.maps.KmlLayer`: read in the browser, so the file's server has to allow that (CORS). */
export class KmlLayerImpl extends OnMapImpl {
  override _init(first?: string | Record<string, unknown> | null, more?: Record<string, unknown>) {
    this.setValues(typeof first === "string" ? { ...more, url: first } : first);
  }
  getUrl(): string | undefined {
    return this.get("url") as string | undefined;
  }
  setUrl(url: string) {
    this.set("url", url);
    this._changed("map");
  }
  getStatus(): string | undefined {
    return this.get("status") as string | undefined;
  }
  getMetadata(): unknown {
    return this.get("metadata");
  }
  getDefaultViewport(): LatLngBounds | undefined {
    return this.get("defaultViewport") as LatLngBounds | undefined;
  }
  getZIndex(): unknown {
    return this.get("zIndex");
  }
  setZIndex(zIndex: number) {
    this.set("zIndex", zIndex);
  }
  _on(map: MapImpl) {
    const drawn: Array<{ setMap(map: MapImpl | null): void }> = [];
    let off = false;
    const url = this.getUrl();
    if (url)
      fetch(url, { credentials: "omit" })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const text = await r.text();
          if (off) return;
          if (text.startsWith("PK")) throw new Error("KMZ archives can't be read yet");
          const xml = new DOMParser().parseFromString(text, "application/xml");
          if (child(xml, "parsererror")) throw new Error("not a KML file");
          drawKml(this, map, xml, drawn);
        })
        .catch((error: unknown) => {
          console.error(`KmlLayer: ${url}: ${error}`);
          this.set("status", "FETCH_ERROR");
        });
    return () => {
      off = true;
      for (const d of drawn) d.setMap(null);
    };
  }
}
export const KmlLayer = publish(KmlLayerImpl, "KmlLayer", MVCObject);

function drawKml(
  layer: KmlLayerImpl,
  map: MapImpl,
  xml: Document,
  drawn: Array<{ setMap(map: MapImpl | null): void }>,
) {
  const bounds = new LatLngBounds();
  const byId = new Map<string, Element>(
    [
      ...xml.getElementsByTagNameNS("*", "Style"),
      ...xml.getElementsByTagNameNS("*", "StyleMap"),
    ].map((s) => [`#${s.getAttribute("id")}`, s] as const),
  );
  const styleOf = (mark: Element): Element | undefined => {
    const own = child(mark, "Style");
    if (own) return own;
    let style = byId.get(textOf(mark, "styleUrl") ?? "");
    if (style?.localName === "StyleMap") style = byId.get(textOf(style, "styleUrl") ?? "");
    return style;
  };
  const line = (el: Element | undefined): LatLng[] =>
    (el?.textContent ?? "")
      .trim()
      .split(/\s+/)
      .flatMap((c) => {
        const [lng, lat] = c.split(",").map(Number);
        const p = toLatLng({ lat, lng });
        if (p) bounds.extend(p);
        return p ?? [];
      });
  const info = new InfoWindow();
  for (const mark of xml.getElementsByTagNameNS("*", "Placemark")) {
    const name = textOf(mark, "name") ?? "";
    const description = textOf(mark, "description") ?? "";
    const style = styleOf(mark);
    const stroke = kmlColor(textOf(child(style, "LineStyle"), "color"));
    const fill = kmlColor(textOf(child(style, "PolyStyle"), "color"));
    const href = textOf(child(style, "Icon"), "href");
    const look = {
      strokeColor: stroke?.color ?? "#000",
      strokeOpacity: stroke?.opacity ?? 1,
      strokeWeight: Number(textOf(child(style, "LineStyle"), "width") ?? 2),
      fillColor: fill?.color ?? "#888",
      fillOpacity: textOf(child(style, "PolyStyle"), "fill") === "0" ? 0 : (fill?.opacity ?? 0.5),
    };
    const parts = [
      ...[...mark.getElementsByTagNameNS("*", "Point")].flatMap((p) =>
        line(child(p, "coordinates")).map(
          (position) =>
            new Marker({
              position,
              map,
              title: name,
              ...(href ? { icon: { url: href, scaledSize: { width: 32, height: 32 } } } : {}),
            }),
        ),
      ),
      ...[...mark.getElementsByTagNameNS("*", "LineString")].map(
        (l) => new Polyline({ ...look, path: line(child(l, "coordinates")), map }),
      ),
      ...[...mark.getElementsByTagNameNS("*", "Polygon")].map(
        (p) =>
          new Polygon({
            ...look,
            paths: [...p.getElementsByTagNameNS("*", "coordinates")].map(line),
            map,
          }),
      ),
    ];
    for (const part of parts) {
      drawn.push(part);
      part.addListener("click", (e: { latLng: LatLng }) => {
        const featureData = { name, description, infoWindowHtml: "" };
        event.trigger(layer, "click", { ...e, featureData });
        if (layer.get("suppressInfoWindows")) return;
        // the file may be somebody else's: shown as text, never as HTML
        const doc = map.getDiv().ownerDocument;
        const content = doc.createElement("div");
        const title = doc.createElement("strong");
        title.textContent = name;
        const text = new DOMParser().parseFromString(description, "text/html").body.textContent;
        content.append(title, doc.createElement("br"), text ?? "");
        info.setContent(content);
        info.setPosition(e.latLng);
        info.open(map);
      });
    }
  }
  drawn.push({ setMap: () => info.close() });
  layer.set("metadata", { name: textOf(child(xml, "Document"), "name") ?? "" });
  layer.set("status", "OK");
  if (bounds.isEmpty()) return;
  layer.set("defaultViewport", bounds);
  if (!layer.get("preserveViewport")) map.fitBounds(bounds);
}

type Weighted = LatLng | { location: LatLngLike; weight?: number };

const GRADIENT = [
  "rgba(102,225,102,0)",
  "#66e166",
  "#c8ee3b",
  "#fff04a",
  "#ffb733",
  "#ff6f2b",
  "#f0231d",
];

/** `google.maps.visualization.HeatmapLayer` */
export class HeatmapLayerImpl extends OnMapImpl {
  override _init(options?: Record<string, unknown> | null) {
    const { map, data, ...rest } = options ?? {};
    this.setData((data ?? []) as Weighted[]);
    this.setValues(rest);
    if (map) this.setMap(map as MapImpl);
  }
  getData(): MVCArray<Weighted> {
    return this.get("data") as MVCArray<Weighted>;
  }
  setData(data: Weighted[] | MVCArray<Weighted>) {
    const array = toMvcArray<Weighted>(data);
    const state = stateOf(this);
    for (const l of (state.bound as Array<{ remove(): void }> | undefined) ?? []) l.remove();
    state.bound = ["insert_at", "remove_at", "set_at"].map((n) =>
      array.addListener(n, () => this._again()),
    );
    this.set("data", array);
  }
  override _changed(key: string) {
    super._changed(key);
    if (key !== "map") this._again();
  }
  _again() {
    const state = stateOf(this);
    if (state.waiting) return;
    state.waiting = true;
    queueMicrotask(() => {
      state.waiting = false;
      (state.heat as { draw(): void } | undefined)?.draw();
    });
  }
  _on(map: MapImpl) {
    const view = map._view();
    const canvas = view.root.ownerDocument.createElement("canvas");
    canvas.style.position = "absolute";
    view.panes.overlayLayer.prepend(canvas);
    const heat = { draw: () => paint(this, view, canvas) };
    stateOf(this).heat = heat;
    view.add(heat);
    return () => {
      stateOf(this).heat = undefined;
      view.delete(heat);
      canvas.remove();
    };
  }
}
export const HeatmapLayer = publish(HeatmapLayerImpl, "HeatmapLayer", MVCObject);

function paint(self: HeatmapLayerImpl, view: View, canvas: HTMLCanvasElement) {
  const box = view.paneBox();
  // half a screen more on each side, for dragging
  const [mx, my] = [Math.round(view.width / 2), Math.round(view.height / 2)];
  const width = view.width + 2 * mx;
  const height = view.height + 2 * my;
  canvas.width = width;
  canvas.height = height;
  canvas.style.left = `${box.left - mx}px`;
  canvas.style.top = `${box.top - my}px`;
  canvas.style.opacity = String(self.get("opacity") ?? 0.6);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  const own = Number(self.get("radius"));
  const radius = self.get("dissipating") === false && own ? own * view.scale() : own || 20;
  const spots = self
    .getData()
    .getArray()
    .flatMap((d) => {
      const at = toLatLng((d as { location?: LatLngLike }).location ?? d);
      if (!at) return [];
      const p = view.toPane(at.lat(), at.lng());
      const x = p.x - box.left + mx;
      const y = p.y - box.top + my;
      const seen = x > -radius && y > -radius && x < width + radius && y < height + radius;
      return seen ? [{ x, y, weight: Number((d as { weight?: number }).weight ?? 1) }] : [];
    });
  if (!spots.length) return;
  // the most heat anywhere: what lies within one radius, counted in cells of that size
  const cells = new Map<string, number>();
  let most = 0;
  for (const s of spots) {
    const key = `${Math.round(s.x / radius)}/${Math.round(s.y / radius)}`;
    const sum = (cells.get(key) ?? 0) + s.weight;
    cells.set(key, sum);
    most = Math.max(most, sum);
  }
  const max = Number(self.get("maxIntensity")) || most;
  for (const s of spots) {
    const glow = context.createRadialGradient(s.x, s.y, 0, s.x, s.y, radius);
    const strength = Math.min(1, Math.max(0.01, s.weight / max));
    glow.addColorStop(0, `rgba(0,0,0,${strength})`);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = glow;
    context.fillRect(s.x - radius, s.y - radius, 2 * radius, 2 * radius);
  }
  // the darkness of each pixel is its heat: coloured by the gradient
  const colors = (self.get("gradient") as string[] | null | undefined) ?? GRADIENT;
  const scale = canvas.ownerDocument.createElement("canvas");
  scale.width = 256;
  scale.height = 1;
  const ramp = scale.getContext("2d");
  if (!ramp) return;
  const gradient = ramp.createLinearGradient(0, 0, 256, 0);
  colors.forEach((c, i) => {
    gradient.addColorStop(i / Math.max(1, colors.length - 1), c);
  });
  ramp.fillStyle = gradient;
  ramp.fillRect(0, 0, 256, 1);
  const table = ramp.getImageData(0, 0, 256, 1).data;
  const image = context.getImageData(0, 0, width, height);
  const pixels = image.data;
  for (let i = 3; i < pixels.length; i += 4) {
    const heat = (pixels[i] as number) * 4;
    if (!heat) continue;
    for (let c = 0; c < 4; c++) pixels[i - 3 + c] = table[heat + c] as number;
  }
  context.putImageData(image, 0, 0);
}

export const OverlayType = {
  CIRCLE: "circle",
  MARKER: "marker",
  POLYGON: "polygon",
  POLYLINE: "polyline",
  RECTANGLE: "rectangle",
} as const;

type Drawable = {
  setMap(map: MapImpl | null): void;
  setOptions(options?: Record<string, unknown> | null): void;
};

/** `google.maps.drawing.DrawingManager` */
export class DrawingManagerImpl extends OnMapImpl {
  getDrawingMode(): string | null {
    return (this.get("drawingMode") as string | undefined) ?? null;
  }
  setDrawingMode(mode: string | null) {
    this.set("drawingMode", mode);
  }
  override _changed(key: string) {
    super._changed(key);
    const state = stateOf(this);
    if (key === "drawingMode") (state.stop as (() => void) | undefined)?.();
    (state.show as (() => void) | undefined)?.();
  }
  _on(map: MapImpl) {
    const view = map._view();
    const doc = view.root.ownerDocument;
    const state = stateOf(this);
    const bar = doc.createElement("div");
    bar.className = "owm-ctl gmnoprint";
    bar.style.display = "flex";
    const list = map.controls[
      Number(
        (this.get("drawingControlOptions") as { position?: number } | undefined)?.position ?? 2,
      )
    ] as MVCArray<HTMLElement>;
    const show = () => {
      const options = this.get("drawingControlOptions") as { drawingModes?: string[] } | undefined;
      const modes: Array<string | null> = [
        null,
        ...(options?.drawingModes ?? Object.values(OverlayType)),
      ];
      bar.style.display = this.get("drawingControl") === false ? "none" : "flex";
      bar.replaceChildren(
        ...modes.map((mode) => {
          const b = doc.createElement("button");
          b.type = "button";
          b.textContent = SIGNS[mode ?? ""] ?? "";
          b.title = mode ?? "✋";
          b.setAttribute("aria-label", mode ?? "pan");
          b.setAttribute("aria-pressed", String(mode === this.getDrawingMode()));
          if (mode === this.getDrawingMode()) b.style.background = "#dde7fb";
          b.addEventListener("click", () => this.setDrawingMode(mode));
          return b;
        }),
      );
      view.root.style.cursor = this.getDrawingMode() ? "crosshair" : "";
    };
    state.show = show;
    list.push(bar);
    show();

    const done = (type: string, overlay: Drawable) => {
      event.trigger(this, `${type}complete`, overlay);
      event.trigger(this, "overlaycomplete", { type, overlay });
    };
    const options = (type: string) =>
      (this.get(`${type}Options`) as Record<string, unknown> | undefined) ?? {};

    let path: Path | undefined;
    let shape: InstanceType<typeof Polyline> | InstanceType<typeof Polygon> | undefined;
    const finish = (keep: boolean) => {
      const [p, s] = [path, shape];
      path = undefined;
      shape = undefined;
      if (!p || !s) return;
      p.pop();
      const type = s instanceof Polygon ? "polygon" : "polyline";
      if (keep && p.getLength() > (type === "polygon" ? 2 : 1)) {
        s.setOptions({ clickable: true, ...options(type) });
        done(type, s);
      } else s.setMap(null);
    };
    state.stop = () => finish(true);

    const onDown = (e: PointerEvent) => {
      const mode = this.getDrawingMode();
      if (mode !== "circle" && mode !== "rectangle") return;
      if ((e.target as Element).closest?.(".owm-controls")) return;
      e.stopPropagation();
      const start = mouseEvent(view, e).latLng;
      let made: InstanceType<typeof Circle> | InstanceType<typeof Rectangle> | undefined;
      track(view, e, {
        move: (at) => {
          if (mode === "circle") {
            made ??= new Circle({ ...options(mode), center: start, map });
            (made as InstanceType<typeof Circle>).setRadius(
              spherical.computeDistanceBetween(start, at),
            );
          } else {
            const box = new LatLngBounds(start);
            box.extend(at);
            made ??= new Rectangle({ ...options(mode), map });
            (made as InstanceType<typeof Rectangle>).setBounds(box);
          }
        },
        end: () => made && done(mode, made),
      });
    };
    const stopDrag = (e: Event) => {
      const mode = this.getDrawingMode();
      if (mode === "circle" || mode === "rectangle") e.stopPropagation();
    };
    view.root.addEventListener("pointerdown", onDown, true);
    view.root.addEventListener("mousedown", stopDrag, true);
    view.root.addEventListener("touchstart", stopDrag, true);
    const listeners = [
      map.addListener("click", (e: { latLng: LatLng }) => {
        const mode = this.getDrawingMode();
        if (mode === "marker")
          done(mode, new Marker({ ...options(mode), position: e.latLng, map }));
        if (mode !== "polygon" && mode !== "polyline") return;
        if (!path) {
          path = new MVCArray<LatLng>([e.latLng, e.latLng]);
          shape =
            mode === "polygon"
              ? new Polygon({ ...options(mode), clickable: false, paths: path, map })
              : new Polyline({ ...options(mode), clickable: false, path, map });
        } else path.push(e.latLng);
      }),
      map.addListener("mousemove", (e: { latLng: LatLng }) => {
        if (path) path.setAt(path.getLength() - 1, e.latLng);
      }),
      map.addListener("dblclick", () => {
        // the two clicks of a double click set two points: one of them stays
        path?.pop();
        finish(true);
      }),
    ];
    return () => {
      finish(false);
      state.show = undefined;
      state.stop = undefined;
      for (const l of listeners) l.remove();
      view.root.removeEventListener("pointerdown", onDown, true);
      view.root.removeEventListener("mousedown", stopDrag, true);
      view.root.removeEventListener("touchstart", stopDrag, true);
      view.root.style.cursor = "";
      const i = list.getArray().indexOf(bar);
      if (i >= 0) list.removeAt(i);
    };
  }
}
const SIGNS: Record<string, string> = {
  "": "✋",
  marker: "📍",
  circle: "◯",
  polygon: "⬠",
  polyline: "╱",
  rectangle: "▭",
};
export const DrawingManager = publish(DrawingManagerImpl, "DrawingManager", MVCObject);
