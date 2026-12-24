import { text } from "../base/env.ts";
import { event } from "../base/event.ts";
import { type LatLng, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { icon } from "../map/controls.ts";
import { isMap, type MapImpl } from "../map/map.ts";
import { shield } from "../map/mouse.ts";
import type { View } from "../map/view.ts";

type Px = { x: number; y: number };
// biome-ignore lint/suspicious/noExplicitAny: a marker of any kind, or the site's own object
type Anchor = any;

interface OpenOptions {
  map?: MapImpl | null;
  anchor?: Anchor;
  shouldFocus?: boolean | null;
}

const EDGE = 16;
/** Options that change what is in the window, not where it is. */
const FILLED = new Set([
  "content",
  "headerContent",
  "headerDisabled",
  "maxWidth",
  "minWidth",
  "ariaLabel",
]);

/** `google.maps.InfoWindow` */
export class InfoWindowImpl extends MVCObjectImpl {
  override _init(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }

  open(options?: OpenOptions | MapImpl | null, anchor?: Anchor) {
    let map: unknown;
    let on: Anchor;
    let focus: boolean | null | undefined;
    if (options && !isMap(options) && ("anchor" in options || "map" in options)) {
      ({ map, anchor: on, shouldFocus: focus } = options as OpenOptions);
    } else {
      map = options;
      on = anchor;
    }
    map ??= on?.map ?? (typeof on?.getMap === "function" ? on.getMap() : undefined);
    if (!isMap(map)) return;
    const state = stateOf(this);
    const now = state.drawing as Drawing | undefined;
    // already open there: nothing jumps, nothing loads again
    if (now && now.map === map && now.anchor === (on ?? undefined)) return;
    now?.remove();
    state.drawing = undefined;
    this.set("anchor", on ?? null);
    this.set("map", map);
    state.drawing = new Drawing(this, map, on ?? undefined, focus);
    this._told(true);
  }

  /** (Old libraries put a method of that name on the prototype: it stays theirs.) */
  _told(isOpen: boolean) {
    if (typeof this.get("isOpen") !== "function") this.set("isOpen", isOpen);
  }

  close() {
    const state = stateOf(this);
    const drawing = state.drawing as Drawing | undefined;
    if (!drawing) return;
    state.drawing = undefined;
    drawing.remove();
    this.set("map", null);
    this._told(false);
    event.trigger(this, "close");
  }

  /** (From when it was an overlay like the others.) */
  setMap(map: MapImpl | null) {
    if (map) this.open(map, this.get("anchor"));
    else this.close();
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | null | undefined;
  }

  focus() {
    (stateOf(this).drawing as Drawing | undefined)?.focus();
  }
  getContent(): string | Element | Text | null | undefined {
    return this.get("content") as string | undefined;
  }
  setContent(content?: string | Element | Text | null) {
    this.set("content", content);
  }
  getPosition(): LatLng | null | undefined {
    return this.get("position") as LatLng | undefined;
  }
  setPosition(position?: LatLngLike | null) {
    this.set("position", toLatLng(position) ?? null);
  }
  getZIndex(): number {
    return Number(this.get("zIndex") ?? 0);
  }
  setZIndex(zIndex: number) {
    this.set("zIndex", zIndex);
  }
  getHeaderContent(): string | Element | Text | null | undefined {
    return this.get("headerContent") as string | undefined;
  }
  setHeaderContent(content?: string | Element | Text | null) {
    this.set("headerContent", content);
  }
  getHeaderDisabled(): boolean | undefined {
    return this.get("headerDisabled") as boolean | undefined;
  }
  setHeaderDisabled(disabled?: boolean | null) {
    this.set("headerDisabled", disabled);
  }
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }

  override _changed(key: string) {
    const drawing = stateOf(this).drawing as Drawing | undefined;
    if (!drawing) return;
    if (FILLED.has(key)) drawing.fill();
    else if (key === "position" || key === "pixelOffset" || key === "zIndex") drawing.draw();
  }
}
export const InfoWindow = publish(InfoWindowImpl, "InfoWindow", MVCObject);
export type InfoWindow = InfoWindowImpl;

/** Text as HTML, like the API: it is the site's own, on its own page. */
function put(el: HTMLElement, content: unknown) {
  if (content === null || content === undefined) el.replaceChildren();
  else if (typeof content === "object" && "nodeType" in content)
    el.replaceChildren(content as Node);
  else el.innerHTML = String(content);
}

class Drawing {
  readonly map: MapImpl;
  readonly anchor: Anchor;
  private readonly window: InfoWindowImpl;
  private readonly view: View;
  private readonly el: HTMLElement;
  private readonly bubble: HTMLElement;
  private readonly header: HTMLElement;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private readonly bound: Array<{ remove(): void }> = [];
  private readonly before: Element | null;
  private gone = false;
  private observer: ResizeObserver | undefined;

  constructor(window: InfoWindowImpl, map: MapImpl, anchor: Anchor, focus?: boolean | null) {
    this.window = window;
    this.map = map;
    this.anchor = anchor;
    this.view = map._view();
    const doc = this.view.root.ownerDocument;
    this.before = doc.activeElement;
    const make = (className: string, ...children: Node[]) => {
      const el = doc.createElement("div");
      el.className = className;
      el.append(...children);
      return el;
    };
    const close = doc.createElement("button");
    close.type = "button";
    close.className = "gm-ui-hover-effect";
    close.title = text("close");
    close.setAttribute("aria-label", text("close"));
    close.append(icon(doc, "close", 24));
    close.style.cssText = "display:flex;align-items:center;justify-content:center";
    close.addEventListener("click", () => {
      this.window.close();
      event.trigger(this.window, "closeclick");
      if (this.before instanceof HTMLElement && this.before.isConnected) this.before.focus();
    });
    this.title = make("gm-style-iw-ch");
    this.header = make("gm-style-iw-chr", this.title, close);
    this.body = make("gm-style-iw-d");
    this.bubble = make("gm-style-iw gm-style-iw-c", this.header, this.body);
    this.bubble.setAttribute("role", "dialog");
    this.bubble.tabIndex = -1;
    this.el = make(
      "owm-iw",
      make("gm-style-iw-a", make("gm-style-iw-t", this.bubble, make("gm-style-iw-tc"))),
    );
    shield(this.el);
    this.el.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close.click();
    });
    this.view.panes.floatPane.append(this.el);
    this.fill();
    this.view.add(this);
    if (anchor && typeof anchor.addListener === "function")
      for (const name of ["position_changed", "anchorpoint_changed"])
        this.bound.push(anchor.addListener(name, () => this.draw()));
    // a marker taken off the map takes its window along
    if (anchor && typeof anchor.addListener === "function")
      this.bound.push(
        anchor.addListener("map_changed", () => {
          const on = typeof anchor.getMap === "function" ? anchor.getMap() : anchor.map;
          if (!on) this.window.close();
        }),
      );
    // (its content is in the page only now: images and fonts change its size again)
    setTimeout(() => {
      if (this.gone) return;
      event.trigger(this.window, "domready");
      if (this.gone) return;
      this.reveal();
      if (focus) this.focus();
    });
    if (typeof ResizeObserver === "function") {
      let first = true;
      this.observer = new ResizeObserver(() => {
        if (!first) this.limit();
        first = false;
      });
      this.observer.observe(this.body);
    }
  }

  focus() {
    this.bubble.focus({ preventScroll: true });
  }

  fill() {
    const w = this.window;
    put(this.body, w.getContent());
    put(this.title, w.getHeaderContent());
    this.header.style.display = w.getHeaderDisabled() ? "none" : "";
    this.bubble.style.paddingTop = w.getHeaderDisabled() ? "12px" : "";
    const label = w.get("ariaLabel") as string | undefined;
    if (label) this.bubble.setAttribute("aria-label", label);
    else this.bubble.removeAttribute("aria-label");
    this.limit();
    event.trigger(this.window, "owm_filled");
  }

  /** Never larger than the map. */
  private limit() {
    const w = this.window;
    const width = Math.min(
      Number(w.get("maxWidth")) || 654,
      Math.max(100, this.view.width - 2 * EDGE),
    );
    this.bubble.style.maxWidth = `${width}px`;
    const min = Number(w.get("minWidth"));
    this.bubble.style.minWidth = min ? `${Math.min(min, width)}px` : "";
    this.bubble.style.maxHeight = `${Math.max(80, this.view.height - 100)}px`;
  }

  private place(): { at: LatLng; dx: number; dy: number } | undefined {
    const { anchor } = this;
    const read = (key: string) =>
      anchor && (typeof anchor.get === "function" ? anchor.get(key) : anchor[key]);
    const at = toLatLng(anchor ? (read("position") ?? anchor.position) : this.window.getPosition());
    if (!at) return undefined;
    const point = (read("anchorPoint") as Px | undefined) ?? { x: 0, y: 0 };
    const offset = this.window.get("pixelOffset") as { width: number; height: number } | undefined;
    return {
      at,
      dx: (anchor ? point.x : 0) + (offset?.width ?? 0),
      dy: (anchor ? point.y : 0) + (offset?.height ?? 0),
    };
  }

  draw() {
    const place = this.place();
    this.el.style.display = place ? "" : "none";
    if (!place) return;
    const p = this.view.toPane(place.at.lat(), place.at.lng());
    this.el.style.transform = `translate(${Math.round(p.x + place.dx)}px, ${Math.round(p.y + place.dy)}px)`;
    this.el.style.zIndex = String(this.window.getZIndex());
  }

  /** Moves the map as far as it takes to see the whole window. */
  private reveal() {
    if (this.window.get("disableAutoPan")) return;
    const map = this.view.root.getBoundingClientRect();
    const box = this.bubble.getBoundingClientRect();
    if (!box.width || !map.width) return;
    const over = (from: number, to: number, min: number, max: number) =>
      from < min ? from - min : to > max ? Math.min(to - max, from - min) : 0;
    const dx = over(box.left - map.left, box.right - map.left, EDGE, map.width - EDGE);
    const dy = over(box.top - map.top, box.bottom - map.top, EDGE, map.height - EDGE);
    if (dx || dy) this.map.panBy(dx, dy);
  }

  remove() {
    this.gone = true;
    this.observer?.disconnect();
    for (const b of this.bound) b.remove();
    this.view.delete(this);
    this.el.remove();
  }
}
