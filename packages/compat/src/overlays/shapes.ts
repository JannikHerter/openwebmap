import { event } from "../base/event.ts";
import {
  LatLng,
  LatLngBounds,
  type LatLngBoundsLiteral,
  type LatLngLike,
  toBounds,
  toLatLng,
} from "../base/latlng.ts";
import { type MVCArray, MVCObject, MVCObjectImpl, toMvcArray } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { EARTH_RADIUS, greatCircle, spherical } from "../geometry/spherical.ts";
import { isMap, type MapImpl } from "../map/map.ts";
import { type MapMouseEvent, mouseEvent, Press, take } from "../map/mouse.ts";
import { fromWorld, toWorld, type Xy } from "../map/projection.ts";
import type { View } from "../map/view.ts";
import { type Box, clipLine, clipRing } from "./clip.ts";
import { type IconLike, symbolElement } from "./marker.ts";
import { cursorOf } from "./pin.ts";

const NS = "http://www.w3.org/2000/svg";
/** A line is easier to hit than it is wide. */
const HIT_PX = 12;

export type Path = MVCArray<LatLng>;
export type PathLike = Path | LatLngLike[];

const toPath = (path: PathLike | null | undefined): Path => {
  const array = toMvcArray<LatLng>(path as Path);
  if (array === path) return array;
  // literals become positions, so that `getPath().getAt(0).lat()` works
  const list = array.getArray();
  list.splice(0, list.length, ...list.flatMap((p) => toLatLng(p) ?? []));
  array.set("length", list.length);
  return array;
};

/** One of our shapes: what they share. */
abstract class ShapeImpl extends MVCObjectImpl {
  setMap(map: MapImpl | null) {
    this.set("map", map ?? null);
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | null | undefined;
  }
  getVisible(): boolean {
    return this.get("visible") !== false;
  }
  setVisible(visible: boolean) {
    this.set("visible", visible);
  }
  getDraggable(): boolean {
    return !!this.get("draggable");
  }
  setDraggable(draggable: boolean) {
    this.set("draggable", draggable);
  }
  getEditable(): boolean {
    return !!this.get("editable");
  }
  setEditable(editable: boolean) {
    this.set("editable", editable);
  }
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  override _changed(key: string) {
    const state = stateOf(this);
    const drawing = state.drawing as ShapeDrawing | undefined;
    if (key !== "map") {
      drawing?.changed(key);
      return;
    }
    drawing?.remove();
    const map = this.getMap();
    state.drawing = isMap(map) ? new ShapeDrawing(this, map) : undefined;
  }
  /** Its outline(s) as positions. */
  abstract _rings(): LatLng[][];
  _closed(): boolean {
    return true;
  }
  /** What a visitor may take hold of, when it is editable. */
  _handles(): Handle[] {
    return [];
  }
  abstract _moveBy(shift: (p: LatLng) => LatLng): void;
  /** What a click on it adds to the event (`google.maps.PolyMouseEvent`). */
  _hit(_e: MapMouseEvent, _view: View): object {
    return {};
  }
}

interface Handle {
  at: LatLng;
  middle?: boolean;
  /** Moves it there. Returns the handle that is held from now on. */
  to(at: LatLng): Handle | undefined;
}

/** Follows an MVCArray's changes until it is replaced. */
function follow(self: ShapeImpl, slot: string, arrays: MVCArray[]) {
  const state = stateOf(self);
  for (const l of (state[slot] as Array<{ remove(): void }> | undefined) ?? []) l.remove();
  const redraw = () => (state.drawing as ShapeDrawing | undefined)?.changed("path");
  state[slot] = arrays.flatMap((a) =>
    ["insert_at", "remove_at", "set_at"].map((name) => a.addListener(name, redraw)),
  );
}

const vertexHandles = (path: Path, closed: boolean): Handle[] => {
  const n = path.getLength();
  const vertex = (i: number): Handle => ({
    at: path.getAt(i),
    to(at) {
      path.setAt(i, at);
      return vertex(i);
    },
  });
  const middle = (i: number): Handle => {
    const a = path.getAt(i);
    const b = path.getAt((i + 1) % n);
    const p = toWorld(a.lat(), a.lng());
    const q = toWorld(b.lat(), b.lng());
    const m = fromWorld((p.x + q.x) / 2, (p.y + q.y) / 2);
    return {
      at: new LatLng(m.lat, m.lng),
      middle: true,
      to(at) {
        path.insertAt(i + 1, at);
        return vertex(i + 1);
      },
    };
  };
  const all = Array.from({ length: n }, (_, i) => vertex(i));
  const between = Array.from({ length: Math.max(0, closed ? n : n - 1) }, (_, i) => middle(i));
  return [...all, ...(n > 1 ? between : [])];
};

const movePath = (path: Path, shift: (p: LatLng) => LatLng) => {
  const next = path.getArray().map(shift);
  next.forEach((p, i) => {
    path.setAt(i, p);
  });
};

/** `google.maps.Polyline` */
export class PolylineImpl extends ShapeImpl {
  override _init(options?: Record<string, unknown> | null) {
    this.setPath((options?.path as PathLike) ?? []);
    const { map, path: _path, ...rest } = options ?? {};
    this.setValues(rest);
    if (map) this.setMap(map as MapImpl);
  }
  getPath(): Path {
    // (an instance whose constructor never ran)
    if (!this.get("path")) this.setPath([]);
    return this.get("path") as Path;
  }
  setPath(path: PathLike) {
    const array = toPath(path);
    follow(this, "followed", [array]);
    this.set("path", array);
  }
  _rings(): LatLng[][] {
    return [this.getPath().getArray()];
  }
  override _closed(): boolean {
    return false;
  }
  override _handles(): Handle[] {
    return vertexHandles(this.getPath(), false);
  }
  _moveBy(shift: (p: LatLng) => LatLng) {
    movePath(this.getPath(), shift);
  }
  override _hit(e: MapMouseEvent, view: View): object {
    return nearest([this.getPath()], e, view, false);
  }
}
export const Polyline = publish(PolylineImpl, "Polyline", MVCObject);
export type Polyline = PolylineImpl;

/** `google.maps.Polygon` */
export class PolygonImpl extends ShapeImpl {
  override _init(options?: Record<string, unknown> | null) {
    const { map, paths, path, ...rest } = options ?? {};
    this.setPaths((paths ?? path ?? []) as PathLike);
    this.setValues(rest);
    if (map) this.setMap(map as MapImpl);
  }
  getPaths(): MVCArray<Path> {
    if (!this.get("paths")) this.setPaths([]);
    return this.get("paths") as MVCArray<Path>;
  }
  setPaths(paths: PathLike | PathLike[] | MVCArray<Path>) {
    const list = toMvcArray<unknown>(paths as MVCArray<unknown>).getArray();
    // one ring, or several
    const first = list[0] as { getArray?: unknown } | undefined;
    const many = Array.isArray(first) || typeof first?.getArray === "function";
    const keep = many && !Array.isArray(paths);
    const rings = (many ? list : [paths]).map((r) => toPath(r as PathLike));
    const array = keep ? (paths as MVCArray<Path>) : toMvcArray<Path>(rings);
    if (keep) list.splice(0, list.length, ...rings);
    const track = () => follow(this, "followed", array.getArray());
    track();
    follow(this, "followedRings", [array]);
    this.set("paths", array);
  }
  getPath(): Path {
    const paths = this.getPaths();
    if (!paths.getLength()) {
      paths.push(toPath([]));
      follow(this, "followed", paths.getArray());
    }
    return paths.getAt(0);
  }
  setPath(path: PathLike) {
    this.setPaths(toPath(path));
  }
  _rings(): LatLng[][] {
    return this.getPaths()
      .getArray()
      .map((r) => r.getArray());
  }
  override _handles(): Handle[] {
    return this.getPaths()
      .getArray()
      .flatMap((r) => vertexHandles(r, true));
  }
  _moveBy(shift: (p: LatLng) => LatLng) {
    for (const ring of this.getPaths().getArray()) movePath(ring, shift);
  }
  override _hit(e: MapMouseEvent, view: View): object {
    return nearest(this.getPaths().getArray(), e, view, true);
  }
}
export const Polygon = publish(PolygonImpl, "Polygon", MVCObject);
export type Polygon = PolygonImpl;

/** Which vertex or edge a click was on. */
function nearest(paths: Path[], e: MapMouseEvent, view: View, closed: boolean): object {
  const hit: { path?: number; vertex?: number; edge?: number } = {};
  paths.forEach((path, p) => {
    const ps = path.getArray().map((q) => view.toContainer(q.lat(), q.lng()));
    ps.forEach((q, i) => {
      if (hit.vertex === undefined && Math.hypot(q.x - e.pixel.x, q.y - e.pixel.y) < 7)
        Object.assign(hit, { vertex: i, path: p });
    });
    if (hit.vertex !== undefined) return;
    ps.forEach((a, i) => {
      const b = ps[i + 1] ?? (closed ? ps[0] : undefined);
      if (!b || hit.edge !== undefined) return;
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const l = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((e.pixel.x - a.x) * dx + (e.pixel.y - a.y) * dy) / l));
      if (Math.hypot(a.x + t * dx - e.pixel.x, a.y + t * dy - e.pixel.y) < 6)
        Object.assign(hit, { edge: i, path: p });
    });
  });
  if (!closed) delete hit.path;
  return hit;
}

/** `google.maps.Circle` */
export class CircleImpl extends ShapeImpl {
  override _init(options?: Record<string, unknown> | CircleImpl | null) {
    const source =
      options && typeof (options as CircleImpl).getRadius === "function"
        ? { ...options, map: undefined }
        : options;
    const { map, ...rest } = (source ?? {}) as Record<string, unknown>;
    this.setValues(rest);
    if (map) this.setMap(map as MapImpl);
  }
  getCenter(): LatLng | null | undefined {
    return this.get("center") as LatLng | undefined;
  }
  setCenter(center: LatLngLike | null) {
    this.set("center", toLatLng(center) ?? null);
  }
  getRadius(): number {
    return Number(this.get("radius") ?? 0);
  }
  setRadius(radius: number) {
    this.set("radius", Number(radius));
  }
  getBounds(): LatLngBounds | null {
    const c = this.getCenter();
    if (!c) return null;
    const r = this.getRadius();
    const dLat = ((r / EARTH_RADIUS) * 180) / Math.PI;
    const dLng = dLat / Math.max(0.01, Math.cos((c.lat() * Math.PI) / 180));
    return new LatLngBounds(
      new LatLng(c.lat() - dLat, c.lng() - dLng),
      new LatLng(c.lat() + dLat, c.lng() + dLng),
    );
  }
  _rings(): LatLng[][] {
    const c = this.getCenter();
    const r = this.getRadius();
    if (!c || !(r > 0)) return [];
    return [Array.from({ length: 96 }, (_, i) => spherical.computeOffset(c, r, (i * 360) / 96))];
  }
  override _handles(): Handle[] {
    const c = this.getCenter();
    if (!c) return [];
    const rim = (heading: number): Handle => ({
      at: spherical.computeOffset(c, this.getRadius(), heading),
      to: (at) => {
        const center = this.getCenter();
        if (center) this.setRadius(spherical.computeDistanceBetween(center, at));
        return rim(heading);
      },
    });
    const middle: Handle = {
      at: c,
      to: (at) => {
        this.setCenter(at);
        return middle;
      },
    };
    return [middle, ...[0, 90, 180, 270].map(rim)];
  }
  _moveBy(shift: (p: LatLng) => LatLng) {
    const c = this.getCenter();
    if (c) this.setCenter(shift(c));
  }
}
export const Circle = publish(CircleImpl, "Circle", MVCObject);
export type Circle = CircleImpl;

/** `google.maps.Rectangle` */
export class RectangleImpl extends ShapeImpl {
  override _init(options?: Record<string, unknown> | null) {
    const { map, ...rest } = options ?? {};
    this.setValues(rest);
    if (map) this.setMap(map as MapImpl);
  }
  getBounds(): LatLngBounds | null | undefined {
    return this.get("bounds") as LatLngBounds | undefined;
  }
  setBounds(bounds: LatLngBounds | LatLngBoundsLiteral | null) {
    this.set("bounds", toBounds(bounds) ?? null);
  }
  private _box(): LatLngBoundsLiteral | undefined {
    const b = this.getBounds();
    return b && !b.isEmpty() ? b.toJSON() : undefined;
  }
  _rings(): LatLng[][] {
    const b = this._box();
    if (!b) return [];
    return [
      [
        new LatLng(b.north, b.west, true),
        new LatLng(b.north, b.east, true),
        new LatLng(b.south, b.east, true),
        new LatLng(b.south, b.west, true),
      ],
    ];
  }
  override _handles(): Handle[] {
    const b = this._box();
    if (!b) return [];
    const corner = (lat: "north" | "south", lng: "west" | "east"): Handle => {
      const box = this._box() ?? b;
      return {
        at: new LatLng(box[lat], box[lng]),
        to: (at) => {
          const next = { ...(this._box() ?? b), [lat]: at.lat(), [lng]: at.lng() };
          // pulled over the opposite side: that corner is held now
          const flipLat = next.south > next.north;
          const flipLng = next.west > next.east;
          this.setBounds({
            south: Math.min(next.south, next.north),
            north: Math.max(next.south, next.north),
            west: Math.min(next.west, next.east),
            east: Math.max(next.west, next.east),
          });
          const other = { north: "south", south: "north", west: "east", east: "west" } as const;
          return corner(flipLat ? other[lat] : lat, flipLng ? other[lng] : lng);
        },
      };
    };
    return [
      corner("north", "west"),
      corner("north", "east"),
      corner("south", "east"),
      corner("south", "west"),
    ];
  }
  _moveBy(shift: (p: LatLng) => LatLng) {
    const b = this.getBounds();
    if (b) this.setBounds(new LatLngBounds(shift(b.getSouthWest()), shift(b.getNorthEast())));
  }
}
export const Rectangle = publish(RectangleImpl, "Rectangle", MVCObject);
export type Rectangle = RectangleImpl;

/** The shapes of a map, sorted as they are drawn: by `zIndex`, then the older first. */
function sortedOn(view: View): ShapeDrawing[] {
  const state = stateOf(view);
  state.sorted ??= [];
  return state.sorted as ShapeDrawing[];
}

/** The one drawing all shapes of a map are in. */
function canvasOf(view: View): SVGSVGElement {
  const state = stateOf(view);
  let svg = state.shapes as SVGSVGElement | undefined;
  if (!svg) {
    svg = view.root.ownerDocument.createElementNS(NS, "svg");
    svg.setAttribute("class", "owm-shapes");
    view.panes.overlayLayer.append(svg);
    state.shapes = svg;
  }
  return svg;
}

interface IconSequence {
  icon?: IconLike | null;
  offset?: string | null;
  repeat?: string | null;
  fixedRotation?: boolean | null;
}

class ShapeDrawing {
  private readonly shape: ShapeImpl;
  private readonly view: View;
  private readonly group: SVGGElement;
  private readonly fill: SVGPathElement;
  private readonly line: SVGPathElement;
  private readonly hit: SVGPathElement;
  private readonly icons: SVGGElement;
  private handles: HTMLElement[] = [];
  private held = false;
  private waiting = false;
  private gone = false;
  private z: number | undefined;
  private readonly press = new Press();

  constructor(shape: ShapeImpl, map: MapImpl) {
    this.shape = shape;
    this.view = map._view();
    const doc = this.view.root.ownerDocument;
    const make = <K extends "g" | "path">(name: K) => doc.createElementNS(NS, name);
    this.group = make("g");
    this.fill = make("path");
    this.line = make("path");
    this.hit = make("path");
    this.icons = make("g");
    this.fill.setAttribute("fill-rule", "evenodd");
    this.fill.setAttribute("stroke", "none");
    this.line.setAttribute("fill", "none");
    this.hit.setAttribute("fill", "none");
    this.hit.setAttribute("stroke", "transparent");
    for (const l of [this.line, this.hit]) {
      l.setAttribute("stroke-linejoin", "round");
      l.setAttribute("stroke-linecap", "butt");
    }
    this.icons.setAttribute("pointer-events", "none");
    this.group.append(this.fill, this.line, this.icons, this.hit);
    this.order();
    this.style();
    this.listen();
    this.view.add(this);
  }

  changed(key: string) {
    if (key === "zIndex") this.order();
    this.style();
    // many changes in a row (a path filled point by point) are drawn once
    if (this.waiting) return;
    this.waiting = true;
    queueMicrotask(() => {
      this.waiting = false;
      if (!this.gone) this.draw();
    });
  }

  private order() {
    const z = Number(this.shape.get("zIndex") ?? 0) || 0;
    // (an element that is put in again loses the pointer: `mouseover` would come for ever)
    if (z === this.z) return;
    this.leave();
    this.z = z;
    const sorted = sortedOn(this.view);
    let [from, to] = [0, sorted.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if (((sorted[middle] as ShapeDrawing).z as number) <= z) from = middle + 1;
      else to = middle;
    }
    canvasOf(this.view).insertBefore(this.group, sorted[from]?.group ?? null);
    sorted.splice(from, 0, this);
  }

  private leave() {
    const sorted = sortedOn(this.view);
    const at = sorted.indexOf(this);
    if (at >= 0) sorted.splice(at, 1);
  }

  private style() {
    const get = (key: string) => this.shape.get(key) as unknown;
    const number = (key: string, normally: number) => {
      const v = Number(get(key) ?? normally);
      return Number.isFinite(v) ? v : normally;
    };
    const color = String(get("strokeColor") || "#000000");
    const weight = Math.max(0, number("strokeWeight", 3));
    this.line.setAttribute("stroke", color);
    this.line.setAttribute("stroke-opacity", String(number("strokeOpacity", 1)));
    this.line.setAttribute("stroke-width", String(weight));
    this.hit.setAttribute("stroke-width", String(Math.max(HIT_PX, weight)));
    const closed = this.shape._closed();
    this.fill.setAttribute("fill", closed ? String(get("fillColor") || "#000000") : "none");
    this.fill.setAttribute("fill-opacity", String(number("fillOpacity", 0.3)));
    const clickable = get("clickable") !== false || this.shape.getDraggable();
    this.fill.setAttribute("pointer-events", clickable && closed ? "all" : "none");
    this.hit.setAttribute("pointer-events", clickable && weight > 0 ? "stroke" : "none");
    this.group.style.cursor = clickable ? cursorOf(String(get("cursor") ?? "pointer")) : "";
    this.group.style.display = this.shape.getVisible() ? "" : "none";
  }

  /** Pixels of a ring. Each point is taken near the one before: over the date line it goes on. */
  private project(ring: LatLng[], closed: boolean): Xy[] {
    const list =
      this.shape.get("geodesic") && ring.length > 1
        ? (closed ? [...ring, ring[0] as LatLng] : ring).flatMap((p, i, all) =>
            i ? greatCircle(all[i - 1] as LatLng, p) : [p],
          )
        : ring;
    const { view } = this;
    if (!view.flat) return list.map((p) => view.toPane(p.lat(), p.lng()));
    const s = view.scale();
    const world = 256 * s;
    const first = list[0];
    if (!first) return [];
    const start = view.toPane(first.lat(), first.lng());
    const w0 = toWorld(first.lat(), first.lng());
    let last = w0.x;
    return list
      .map((p) => {
        const w = toWorld(p.lat(), p.lng());
        const x = w.x + Math.round((last - w.x) / 256) * 256;
        // (a box as wide as the world is not a line: only steps of less than half of it wrap)
        last = Math.abs(w.x - last) > 128 && list.length > 4 ? x : w.x;
        return { x: start.x + (last - w0.x) * s, y: start.y + (w.y - w0.y) * s };
      })
      .map((p) => (Number.isFinite(world) ? p : { x: 0, y: 0 }));
  }

  draw() {
    const { shape, view } = this;
    const closed = shape._closed();
    const seen = view.paneBox();
    // a screen's width around the map, so that dragging it doesn't show the cut
    const box: Box = {
      left: seen.left - view.width - 200,
      right: seen.right + view.width + 200,
      top: seen.top - view.height - 200,
      bottom: seen.bottom + view.height + 200,
    };
    const rings = shape._rings().map((r) => this.project(r, closed));
    const lines = closed
      ? rings.map((r) => clipRing(r, box)).filter((r) => r.length > 1)
      : rings.flatMap((r) => clipLine(r, box)).filter((r) => r.length > 1);
    const d = lines.map((l) => pathData(l, closed)).join("");
    this.fill.setAttribute("d", closed ? d : "");
    this.line.setAttribute("d", d);
    this.hit.setAttribute("d", d);
    this.drawIcons(rings);
    this.drawHandles();
  }

  /** Arrows, dashes and the like along a line (`icons`). */
  private drawIcons(lines: Xy[][]) {
    this.icons.replaceChildren();
    const sequences = this.shape.get("icons") as IconSequence[] | null | undefined;
    if (!Array.isArray(sequences)) return;
    const seen = this.view.paneBox();
    const doc = this.group.ownerDocument;
    for (const line of lines) {
      const lengths = [0];
      line.forEach((p, i) => {
        const q = line[i - 1];
        if (q) lengths.push((lengths[i - 1] as number) + Math.hypot(p.x - q.x, p.y - q.y));
      });
      const total = lengths.at(-1) ?? 0;
      if (!total) continue;
      const measure = (v: string | null | undefined, normally: number) => {
        const n = Number.parseFloat(String(v ?? ""));
        if (!Number.isFinite(n)) return normally;
        return String(v).trim().endsWith("%") ? (n / 100) * total : n;
      };
      for (const s of sequences) {
        if (!s?.icon) continue;
        const symbol = {
          ...s.icon,
          strokeColor: s.icon.strokeColor ?? String(this.shape.get("strokeColor") ?? "#000"),
          fillColor: s.icon.fillColor ?? String(this.shape.get("strokeColor") ?? "#000"),
        };
        const repeat = measure(s.repeat, 0);
        const offset = measure(s.offset, total);
        let i = 1;
        for (let at = offset, n = 0; at <= total + 0.01 && n < 5000; at += repeat, n++) {
          while (i < line.length - 1 && (lengths[i] as number) < at) i++;
          const a = line[i - 1] as Xy;
          const b = line[i] as Xy;
          const from = lengths[i - 1] as number;
          const step = (lengths[i] as number) - from || 1;
          const x = a.x + ((b.x - a.x) * (at - from)) / step;
          const y = a.y + ((b.y - a.y) * (at - from)) / step;
          if (
            x > seen.left - 300 &&
            x < seen.right + 300 &&
            y > seen.top - 300 &&
            y < seen.bottom + 300
          ) {
            const turn = s.fixedRotation
              ? 0
              : (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 90;
            const path = symbolElement(doc, symbol, turn).firstChild as SVGPathElement;
            path.setAttribute(
              "transform",
              `translate(${x} ${y}) ${path.getAttribute("transform")}`,
            );
            path.removeAttribute("pointer-events");
            this.icons.append(path);
          }
          if (!(repeat > 0)) break;
        }
      }
    }
  }

  private drawHandles() {
    // the one that is being dragged must stay
    if (this.held) return;
    for (const h of this.handles) h.remove();
    this.handles = [];
    if (!this.shape.getEditable() || !this.shape.getVisible()) return;
    const doc = this.view.root.ownerDocument;
    for (const handle of this.shape._handles()) {
      const el = doc.createElement("div");
      el.className = "owm-handle";
      el.toggleAttribute("data-mid", !!handle.middle);
      const put = (at: LatLng) => {
        const p = this.view.toPane(at.lat(), at.lng());
        el.style.left = `${p.x}px`;
        el.style.top = `${p.y}px`;
      };
      put(handle.at);
      for (const name of ["mousedown", "touchstart"])
        el.addEventListener(name, (e) => e.stopPropagation(), { passive: true });
      el.addEventListener("click", take);
      el.addEventListener("pointerdown", (down) => {
        down.stopPropagation();
        let now: Handle | undefined = handle;
        this.held = true;
        track(this.view, down, {
          move: (at) => {
            now = now?.to(at) ?? now;
            put(at);
          },
          end: () => {
            this.held = false;
            this.draw();
          },
        });
      });
      this.view.panes.overlayMouseTarget.append(el);
      this.handles.push(el);
    }
  }

  private listen() {
    const { shape, view, group } = this;
    const fire = (name: string, e: MouseEvent) => {
      take(e);
      const args = mouseEvent(view, e);
      event.trigger(shape, name, Object.assign(args, shape._hit(args, view)));
    };
    group.addEventListener("pointerdown", (e) => {
      this.press.down(e);
      if (!shape.getDraggable() || e.button !== 0) return;
      e.stopPropagation();
      let last = mouseEvent(view, e).latLng;
      let moved = false;
      track(view, e, {
        move: (at, now) => {
          if (!moved) event.trigger(shape, "dragstart", mouseEvent(view, now));
          moved = true;
          this.press.move(now);
          const a = toWorld(last.lat(), last.lng());
          const b = toWorld(at.lat(), at.lng());
          last = at;
          shape._moveBy((p) => {
            const w = toWorld(p.lat(), p.lng());
            const q = fromWorld(w.x + b.x - a.x, w.y + b.y - a.y);
            return new LatLng(q.lat, q.lng);
          });
          event.trigger(shape, "drag", mouseEvent(view, now));
        },
        end: (up) => {
          if (moved) event.trigger(shape, "dragend", mouseEvent(view, up));
        },
      });
    });
    for (const name of ["mousedown", "touchstart"])
      group.addEventListener(name, (e) => shape.getDraggable() && e.stopPropagation(), {
        passive: true,
      });
    group.addEventListener("pointermove", (e) => this.press.move(e));
    group.addEventListener("click", (e) => {
      if (this.press.isClick(e)) fire("click", e);
      else take(e);
    });
    group.addEventListener("dblclick", (e) => fire("dblclick", e));
    group.addEventListener("contextmenu", (e) => {
      if (event.hasListeners(shape, "rightclick") || event.hasListeners(shape, "contextmenu"))
        e.preventDefault();
      fire("rightclick", e);
      event.trigger(shape, "contextmenu", mouseEvent(view, e));
    });
    for (const name of ["mousedown", "mousemove", "mouseup"] as const)
      group.addEventListener(name, (e) => fire(name, e));
    group.addEventListener("mouseenter", (e) => fire("mouseover", e));
    group.addEventListener("mouseleave", (e) => fire("mouseout", e));
  }

  remove() {
    this.gone = true;
    this.view.delete(this);
    this.leave();
    this.group.remove();
    for (const h of this.handles) h.remove();
    this.handles = [];
  }
}

/** Follows a pressed pointer until it is let go. */
export function track(
  view: View,
  down: PointerEvent,
  on: { move(at: LatLng, e: PointerEvent): void; end(e: PointerEvent): void },
) {
  const doc = view.root.ownerDocument;
  let moving = false;
  const move = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    if (!moving && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 3) return;
    moving = true;
    on.move(mouseEvent(view, e).latLng, e);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    doc.removeEventListener("pointermove", move, true);
    doc.removeEventListener("pointerup", end, true);
    doc.removeEventListener("pointercancel", end, true);
    on.end(e);
  };
  doc.addEventListener("pointermove", move, true);
  doc.addEventListener("pointerup", end, true);
  doc.addEventListener("pointercancel", end, true);
}

/** An SVG path, without the points nobody could tell apart. */
function pathData(line: Xy[], closed: boolean): string {
  let d = "";
  let last: Xy | undefined;
  line.forEach((p, i) => {
    if (last && i < line.length - 1 && Math.abs(p.x - last.x) + Math.abs(p.y - last.y) < 0.7)
      return;
    d += `${last ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    last = p;
  });
  return closed ? `${d}Z` : d;
}
