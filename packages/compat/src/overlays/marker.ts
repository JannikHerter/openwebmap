import { event } from "../base/event.ts";
import { LatLng, type LatLngLike, Point, Size, toLatLng } from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { isMap, type MapImpl } from "../map/map.ts";
import { type MapMouseEvent, mouseEvent, Press, take } from "../map/mouse.ts";
import type { View } from "../map/view.ts";
import {
  cursorOf,
  isOpenPath,
  PIN_COLOR,
  PIN_SIZE,
  pinSvg,
  standIn,
  svgUrl,
  symbolPath,
} from "./pin.ts";

type Px = { x: number; y: number };
type Dim = { width: number; height: number };

/** `google.maps.Icon`, and `google.maps.Symbol` when it has a path. */
export interface IconLike {
  url?: string;
  path?: string | number;
  size?: Dim | null;
  scaledSize?: Dim | null;
  origin?: Px | null;
  anchor?: Px | null;
  labelOrigin?: Px | null;
  scale?: number | null;
  rotation?: number | null;
  fillColor?: string | null;
  fillOpacity?: number | null;
  strokeColor?: string | null;
  strokeOpacity?: number | null;
  strokeWeight?: number | null;
}

interface Label {
  text: string;
  color?: string;
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
  className?: string;
}

const NS = "http://www.w3.org/2000/svg";

/** A vector symbol, its (0, 0) or its anchor at the element's own zero point. */
export function symbolElement(doc: Document, symbol: IconLike, turn = 0): SVGSVGElement {
  const scale = Number(symbol.scale ?? 1);
  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("width", "1");
  svg.setAttribute("height", "1");
  svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible";
  const path = doc.createElementNS(NS, "path");
  path.setAttribute("d", symbolPath(symbol.path));
  const at = symbol.anchor ?? { x: 0, y: 0 };
  path.setAttribute(
    "transform",
    `rotate(${Number(symbol.rotation ?? 0) + turn}) scale(${scale}) translate(${-at.x} ${-at.y})`,
  );
  path.setAttribute("vector-effect", "non-scaling-stroke");
  path.setAttribute("fill", isOpenPath(symbol.path) ? "none" : (symbol.fillColor ?? "#000"));
  path.setAttribute("fill-opacity", String(symbol.fillOpacity ?? 0));
  path.setAttribute("stroke", symbol.strokeColor ?? "#000");
  path.setAttribute("stroke-opacity", String(symbol.strokeOpacity ?? 1));
  path.setAttribute("stroke-width", String(symbol.strokeWeight ?? scale));
  // an unfilled circle is a target as a whole, not only its line
  path.setAttribute("pointer-events", "all");
  svg.append(path);
  return svg;
}

/** `google.maps.Marker` */
export class MarkerImpl extends MVCObjectImpl {
  override _init(options?: Record<string, unknown> | null) {
    // the map last: everything else is known when it is drawn
    const { map, ...rest } = options ?? {};
    this.setValues(rest);
    if (map) this.setMap(map as MapImpl);
  }

  override _changed(key: string) {
    const state = stateOf(this);
    const drawing = state.drawing as MarkerDrawing | undefined;
    if (key !== "map") {
      drawing?.changed(key);
      return;
    }
    drawing?.remove();
    const map = this.getMap();
    state.drawing = isMap(map) ? new MarkerDrawing(this, map) : undefined;
  }

  setMap(map: MapImpl | null) {
    this.set("map", map ?? null);
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | null | undefined;
  }
  getPosition(): LatLng | null | undefined {
    return this.get("position") as LatLng | null | undefined;
  }
  setPosition(position: LatLngLike | null) {
    const at = toLatLng(position);
    if (position && !at)
      console.error("InvalidValueError: setPosition: not a LatLng or LatLngLiteral", position);
    this.set("position", at ?? null);
  }
  getIcon(): unknown {
    return this.get("icon");
  }
  setIcon(icon: unknown) {
    this.set("icon", icon);
  }
  getTitle(): string | null | undefined {
    return this.get("title") as string | undefined;
  }
  setTitle(title: string | null) {
    this.set("title", title);
  }
  getLabel(): unknown {
    return this.get("label");
  }
  setLabel(label: unknown) {
    this.set("label", label);
  }
  getVisible(): boolean {
    return this.get("visible") !== false;
  }
  setVisible(visible: boolean) {
    this.set("visible", visible);
  }
  getZIndex(): number | null | undefined {
    return this.get("zIndex") as number | undefined;
  }
  setZIndex(zIndex: number | null) {
    this.set("zIndex", zIndex);
  }
  getOpacity(): number | null | undefined {
    return this.get("opacity") as number | undefined;
  }
  setOpacity(opacity: number | null) {
    this.set("opacity", opacity);
  }
  getAnimation(): number | null | undefined {
    return this.get("animation") as number | undefined;
  }
  setAnimation(animation: number | null) {
    this.set("animation", animation);
  }
  getClickable(): boolean {
    return this.get("clickable") !== false;
  }
  setClickable(clickable: boolean) {
    this.set("clickable", clickable);
  }
  getCursor(): string | null | undefined {
    return this.get("cursor") as string | undefined;
  }
  setCursor(cursor: string | null) {
    this.set("cursor", cursor);
  }
  getDraggable(): boolean {
    return !!this.get("draggable");
  }
  setDraggable(draggable: boolean | null) {
    this.set("draggable", !!draggable);
  }
  getShape(): unknown {
    return this.get("shape");
  }
  setShape(shape: unknown) {
    this.set("shape", shape);
  }
  // shadows are gone from the API, but not from the sites
  getShadow(): unknown {
    return this.get("shadow");
  }
  setShadow(shadow: unknown) {
    this.set("shadow", shadow);
  }
  getFlat(): boolean {
    return !!this.get("flat");
  }
  setFlat(flat: boolean) {
    this.set("flat", flat);
  }
  getCollisionBehavior(): unknown {
    return this.get("collisionBehavior");
  }
  setCollisionBehavior(value: unknown) {
    this.set("collisionBehavior", value);
  }
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }

  _listened(name: string) {
    if (name === "click") (stateOf(this).drawing as MarkerDrawing | undefined)?.interactive();
  }
}
export const Marker = publish(MarkerImpl, "Marker", MVCObject, { MAX_ZINDEX: 1000000 });
export type Marker = MarkerImpl;

const MOUSE = ["mouseover", "mouseout", "mousedown", "mouseup", "mousemove"] as const;

/** A marker on a map: one element at its position. */
class MarkerDrawing {
  private readonly marker: MarkerImpl;
  private readonly map: MapImpl;
  private readonly view: View;
  readonly el: HTMLElement;
  private body: HTMLElement;
  private readonly press = new Press();

  constructor(marker: MarkerImpl, map: MapImpl) {
    this.marker = marker;
    this.map = map;
    this.view = map._view();
    const doc = this.view.root.ownerDocument;
    this.el = doc.createElement("div");
    this.el.className = "owm-marker";
    this.body = doc.createElement("div");
    this.el.append(this.body);
    this.view.panes.markerLayer.append(this.el);
    this.look();
    this.view.add(this);
    this.interactive();
    this.animate();
    this.listen();
  }

  changed(key: string) {
    if (key === "position") this.draw();
    else if (key === "visible" || key === "zIndex") this.draw();
    else if (key === "animation") this.animate();
    else if (
      ["icon", "label", "title", "opacity", "cursor", "clickable", "draggable"].includes(key)
    ) {
      this.look();
      this.interactive();
    }
  }

  draw() {
    const at = this.marker.getPosition();
    const shown = !!at && this.marker.getVisible();
    this.el.style.display = shown ? "" : "none";
    if (!shown || !at) return;
    const p = this.view.toPane(at.lat(), at.lng());
    this.el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
    // further south lies in front, as in the API; `zIndex` beats that
    const own = this.marker.getZIndex();
    this.el.style.zIndex = String(
      own === undefined || own === null || !Number.isFinite(Number(own))
        ? Math.round(p.y) + 100_000
        : Math.round(Number(own)) + 1_000_000,
    );
  }

  private look() {
    const { marker } = this;
    const doc = this.el.ownerDocument;
    const body = doc.createElement("div");
    body.className = this.body.className;
    let icon = marker.getIcon() as string | IconLike | null | undefined;
    if (typeof icon === "string") icon = icon ? { url: icon } : undefined;
    let labelAt: Px = { x: 0, y: -25 };
    let ink = "#000";
    let anchor: Px = { x: 0, y: -PIN_SIZE.height };

    if (icon && icon.path !== undefined && icon.path !== null) {
      body.append(symbolElement(doc, icon));
      const s = Number(icon.scale ?? 1);
      const o = icon.labelOrigin ?? { x: 0, y: 0 };
      labelAt = { x: o.x * s, y: o.y * s };
      anchor = { x: 0, y: icon.path === 0 ? -s : 0 };
    } else if (icon?.url && !standIn(icon.url)) {
      const image = this.image(doc, icon as IconLike & { url: string }, (size, at) => {
        labelAt = icon.labelOrigin
          ? { x: icon.labelOrigin.x - at.x, y: icon.labelOrigin.y - at.y }
          : { x: size.width / 2 - at.x, y: size.height / 2 - at.y };
        anchor = { x: size.width / 2 - at.x, y: -at.y };
        const label = this.body.querySelector<HTMLElement>(".owm-label");
        if (label) {
          label.style.left = `${labelAt.x}px`;
          label.style.top = `${labelAt.y}px`;
        }
        this.anchor(anchor);
      });
      body.append(image);
    } else {
      const look = (icon?.url && standIn(icon.url)) || { color: PIN_COLOR };
      // (the API's black is made for a lighter pin)
      if (look.color === PIN_COLOR) ink = "#fff";
      const img = doc.createElement("img");
      const size = icon?.scaledSize ?? icon?.size ?? PIN_SIZE;
      // (the stand-in keeps our pin's proportions in the size the site made room for)
      const height = Math.max(20, Math.min(60, Number(size.height) || PIN_SIZE.height));
      const width = (height * PIN_SIZE.width) / PIN_SIZE.height;
      img.src = svgUrl(pinSvg(marker.getLabel() ? { ...look, glyph: "transparent" } : look));
      img.alt = "";
      img.draggable = false;
      img.width = width;
      img.height = height;
      img.style.cssText = `position:absolute;width:${width}px;height:${height}px;left:${-width / 2}px;top:${-height}px`;
      labelAt = { x: 0, y: -height * 0.66 };
      anchor = { x: 0, y: -height };
      body.append(img);
    }

    const label = this.label();
    if (label) {
      const el = doc.createElement("div");
      el.className = `owm-label ${label.className ?? ""}`.trim();
      el.textContent = label.text;
      el.style.cssText = "position:absolute";
      el.style.left = `${labelAt.x}px`;
      el.style.top = `${labelAt.y}px`;
      el.style.color = label.color ?? ink;
      el.style.fontSize = label.fontSize ?? "14px";
      el.style.fontWeight = label.fontWeight ?? "400";
      el.style.fontFamily = label.fontFamily ?? "Roboto, Arial, sans-serif";
      body.append(el);
    }
    this.body.replaceWith(body);
    this.body = body;
    const opacity = marker.getOpacity();
    this.el.style.opacity = opacity === undefined || opacity === null ? "" : String(opacity);
    const title = marker.getTitle();
    if (title) this.el.title = String(title);
    else this.el.removeAttribute("title");
    this.anchor(anchor);
  }

  /** Where an info window points at: the top centre of the picture. */
  private anchor(at: Px) {
    const now = this.marker.get("anchorPoint") as Px | undefined;
    if (now && now.x === at.x && now.y === at.y) return;
    if (stateOf(this.marker).ownAnchor === undefined)
      stateOf(this.marker).ownAnchor = now !== undefined;
    if (!stateOf(this.marker).ownAnchor) this.marker.set("anchorPoint", new Point(at.x, at.y));
  }

  /** An image, or a part of one (`origin` and `size`: a sprite sheet), its anchor on the position. */
  private image(
    doc: Document,
    icon: IconLike & { url: string },
    placed: (size: Dim, anchor: Px) => void,
  ): HTMLElement {
    const frame = doc.createElement("div");
    frame.style.cssText = "position:absolute;overflow:hidden";
    const img = doc.createElement("img");
    img.alt = "";
    img.draggable = false;
    img.style.position = "absolute";
    const lay = (natural: Dim) => {
      const scaled = icon.scaledSize;
      const size = icon.size ?? scaled ?? natural;
      const anchor = icon.anchor ?? { x: size.width / 2, y: size.height };
      frame.style.width = `${size.width}px`;
      frame.style.height = `${size.height}px`;
      frame.style.left = `${-anchor.x}px`;
      frame.style.top = `${-anchor.y}px`;
      if (scaled) {
        img.style.width = `${scaled.width}px`;
        img.style.height = `${scaled.height}px`;
      }
      img.style.left = `${-(icon.origin?.x ?? 0)}px`;
      img.style.top = `${-(icon.origin?.y ?? 0)}px`;
      placed(size, anchor);
    };
    const known = icon.size ?? icon.scaledSize;
    if (known) queueMicrotask(() => lay(known));
    else {
      frame.style.visibility = "hidden";
      img.addEventListener("load", () => {
        frame.style.visibility = "";
        lay({ width: img.naturalWidth, height: img.naturalHeight });
      });
    }
    if (known) lay(known);
    img.src = icon.url;
    frame.append(img);
    return frame;
  }

  private label(): Label | undefined {
    const label = this.marker.getLabel() as string | Label | null | undefined;
    if (label === null || label === undefined || label === "") return undefined;
    if (typeof label === "object")
      return label.text === undefined || label.text === ""
        ? undefined
        : { ...label, text: String(label.text) };
    return { text: String(label) };
  }

  /** A marker with something behind it can be reached and pressed with the keyboard. */
  interactive() {
    const clickable = this.marker.getClickable();
    const acts = clickable && event.hasListeners(this.marker, "click");
    const { el } = this;
    el.style.pointerEvents = clickable || this.marker.getDraggable() ? "auto" : "none";
    el.toggleAttribute("data-clickable", clickable);
    el.style.cursor = cursorOf(this.marker.getCursor() ?? "");
    if (acts) {
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      const title = this.marker.getTitle();
      if (title) el.setAttribute("aria-label", String(title));
    } else {
      el.removeAttribute("tabindex");
      el.setAttribute("role", "img");
    }
  }

  private animate() {
    const animation = this.marker.getAnimation();
    this.body.className = animation === 1 ? "owm-bounce" : animation === 2 ? "owm-drop" : "";
    if (animation === 2)
      this.body.addEventListener(
        "animationend",
        () => {
          if (this.marker.getAnimation() === 2) this.marker.setAnimation(null);
        },
        { once: true },
      );
  }

  private fire(name: string, e: MouseEvent) {
    take(e);
    const at = this.marker.getPosition() ?? undefined;
    event.trigger(this.marker, name, mouseEvent(this.view, e, at));
  }

  private listen() {
    const { el, marker } = this;
    el.addEventListener("pointerdown", (e) => {
      this.press.down(e);
      if (marker.getDraggable() && e.button === 0) this.drag(e);
    });
    // a draggable marker, not the map under it
    for (const name of ["mousedown", "touchstart"])
      el.addEventListener(name, (e) => marker.getDraggable() && e.stopPropagation(), {
        passive: true,
      });
    el.addEventListener("pointermove", (e) => this.press.move(e));
    el.addEventListener("click", (e) => {
      const click = this.press.isClick(e);
      if (!marker.getClickable()) return;
      if (click) this.fire("click", e);
      else take(e);
    });
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      event.trigger(marker, "click", keyEvent(e, marker.getPosition(), this.map));
    });
    el.addEventListener("dblclick", (e) => {
      if (!marker.getClickable()) return;
      this.fire("dblclick", e);
      e.stopPropagation();
    });
    el.addEventListener("contextmenu", (e) => {
      if (!marker.getClickable()) return;
      if (event.hasListeners(marker, "rightclick") || event.hasListeners(marker, "contextmenu"))
        e.preventDefault();
      this.fire("rightclick", e);
      event.trigger(marker, "contextmenu", mouseEvent(this.view, e));
    });
    for (const name of MOUSE)
      el.addEventListener(
        name === "mouseover" ? "mouseenter" : name === "mouseout" ? "mouseleave" : name,
        (e) => {
          if (marker.getClickable()) this.fire(name, e as MouseEvent);
        },
      );
  }

  private drag(down: PointerEvent) {
    const { marker, view, el } = this;
    const at = marker.getPosition();
    if (!at) return;
    down.stopPropagation();
    const start = view.toContainer(at.lat(), at.lng());
    let dragging = false;
    const doc = el.ownerDocument;
    const args = (e: PointerEvent): MapMouseEvent =>
      mouseEvent(view, e, marker.getPosition() ?? undefined);
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      const dx = e.clientX - down.clientX;
      const dy = e.clientY - down.clientY;
      if (!dragging && Math.hypot(dx, dy) < 4) return;
      this.press.move(e);
      if (!dragging) {
        dragging = true;
        event.trigger(marker, "dragstart", args(e));
      }
      const p = view.fromContainer(start.x + dx, start.y + dy);
      marker.setPosition(new LatLng(p.lat, p.lng));
      event.trigger(marker, "drag", args(e));
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onUp, true);
      if (dragging) event.trigger(marker, "dragend", args(e));
    };
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onUp, true);
  }

  remove() {
    this.view.delete(this);
    this.el.remove();
  }
}

function keyEvent(e: KeyboardEvent, at: LatLng | null | undefined, map: MapImpl) {
  return {
    latLng: at ?? null,
    pixel: at ? map._pixel(at) : null,
    domEvent: e,
    stop: () => e.stopPropagation(),
  };
}

/** `google.maps.MarkerImage`: the way to write an icon until 2012, still in many sites. */
export class MarkerImageImpl {
  declare url: string;
  declare size?: Size;
  declare origin?: Point;
  declare anchor?: Point;
  declare scaledSize?: Size;
  _init(url: string, size?: Size, origin?: Point, anchor?: Point, scaledSize?: Size) {
    this.url = url;
    if (size) this.size = size;
    if (origin) this.origin = origin;
    if (anchor) this.anchor = anchor;
    if (scaledSize) this.scaledSize = scaledSize;
  }
}
export const MarkerImage = publish(MarkerImageImpl, "MarkerImage");
export { Size };
