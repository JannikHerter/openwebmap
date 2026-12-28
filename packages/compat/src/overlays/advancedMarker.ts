import { event } from "../base/event.ts";
import { type LatLng, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { isMap, type MapImpl } from "../map/map.ts";
import { mouseEvent, Press, take } from "../map/mouse.ts";
import type { View } from "../map/view.ts";
import { PIN_COLOR, PIN_SIZE, pinSvg, standIn } from "./pin.ts";
import { track } from "./shapes.ts";

/** (A page rendered on a server has no HTMLElement: the script must still load there.) */
export const Base = (
  typeof HTMLElement === "function" ? HTMLElement : class {}
) as typeof HTMLElement;

/** "52.5,13.4", as the attributes of the elements write a place. */
export function pairOf(value: string): LatLngLike | undefined {
  const [lat, lng] = value.split(",").map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng)
    ? { lat: lat as number, lng: lng as number }
    : undefined;
}

type PinOptions = {
  background?: string | null;
  borderColor?: string | null;
  glyph?: string | Element | URL | null;
  glyphText?: string | null;
  glyphColor?: string | null;
  scale?: number | null;
};

/** `google.maps.marker.PinElement` */
export class PinElement extends Base {
  static observedAttributes = ["background", "border-color", "glyph-color", "scale"];
  private look: PinOptions;
  constructor(options?: PinOptions | null) {
    super();
    this.look = { ...options };
    if (options) this.render();
  }
  /** (Made by the page's HTML it mustn't have anything in it before.) */
  connectedCallback() {
    if (!this.firstElementChild) this.render();
  }
  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    const key = name.replace(/-c/, "C") as "background" | "borderColor" | "glyphColor" | "scale";
    this.look = { ...this.look, [key]: value };
    if (this.isConnected) this.render();
  }
  /** (Until 2025 the pin was a property of the object, not the object itself.) */
  get element(): HTMLElement {
    return this;
  }
  private render() {
    const { background, borderColor, glyph, glyphText, glyphColor } = this.look;
    const scale = Number(this.look.scale ?? 1);
    const text = glyphText ?? (typeof glyph === "string" ? glyph : undefined);
    // (a picture on Google's servers would tell Google about every visitor: the dot stays instead)
    const own =
      glyph && typeof glyph === "object" && !(glyph instanceof URL && standIn(glyph.href))
        ? glyph
        : undefined;
    this.style.cssText = `display:block;position:relative;width:${PIN_SIZE.width * scale}px;height:${PIN_SIZE.height * scale}px`;
    this.innerHTML = pinSvg({
      color: background ?? PIN_COLOR,
      ...(borderColor ? { border: borderColor } : {}),
      ...(own || text ? { glyph: "transparent" } : glyphColor ? { glyph: glyphColor } : {}),
      ...(text ? { text, textColor: glyphColor ?? "#fff" } : {}),
    });
    const svg = this.firstElementChild;
    svg?.setAttribute("width", "100%");
    svg?.setAttribute("height", "100%");
    if (!own) return;
    const holder = this.ownerDocument.createElement("div");
    holder.style.cssText = `position:absolute;left:50%;top:${(13 / PIN_SIZE.height) * 100}%;transform:translate(-50%,-50%);color:${glyphColor ?? "#fff"}`;
    if (own instanceof URL) {
      const img = this.ownerDocument.createElement("img");
      img.src = own.href;
      img.style.cssText = `width:${14 * scale}px;height:${14 * scale}px`;
      holder.append(img);
    } else holder.append(own);
    this.append(holder);
  }
}
for (const key of [
  "background",
  "borderColor",
  "glyph",
  "glyphText",
  "glyphColor",
  "scale",
] as const)
  Object.defineProperty(PinElement.prototype, key, {
    configurable: true,
    enumerable: true,
    get(this: { look: PinOptions }) {
      return this.look[key] ?? null;
    },
    set(this: { look: PinOptions; render(): void }, value) {
      (this.look as Record<string, unknown>)[key] = value;
      this.render();
    },
  });

/** `google.maps.marker.AdvancedMarkerElement`: the element itself stands on the map. */
export class AdvancedMarkerElement extends Base {
  static observedAttributes = ["position", "gmp-clickable", "gmp-draggable"];
  private _map: MapImpl | null = null;
  private _position: LatLng | null = null;
  private _content: Node | null = null;
  private _zIndex: number | null = null;
  private view: View | undefined;
  private readonly press = new Press();
  private readonly pin = document.createElement("div");
  gmpClickable = false;
  gmpDraggable = false;
  collisionBehavior: string | null = null;

  private dressed = false;

  constructor(options?: Record<string, unknown> | null) {
    super();
    this.listen();
    this.pin.append(new PinElement({}));
    for (const [key, value] of Object.entries(options ?? {}))
      if (key !== "map") (this as unknown as Record<string, unknown>)[key] = value;
    if (options) this.dress();
    if (options?.map) this.map = options.map as MapImpl;
  }

  /** Not in the constructor when the page's HTML makes it: there it mustn't have anything yet. */
  private dress() {
    if (this.dressed) return;
    this.dressed = true;
    this.style.cssText += ";position:absolute;left:0;top:0;display:block";
    if (this._content) return;
    // what stands in the element in the page's HTML
    const own = [...this.children];
    if (own.length) this._content = own[0] ?? null;
    else this.content = null;
  }
  connectedCallback() {
    if (!this.dressed)
      // the page's parser may be here before the element's children
      new MutationObserver((changes, watch) => {
        const own = changes
          .flatMap((c) => [...c.addedNodes])
          .filter((n) => n.nodeType === 1 && n !== this.pin && n.parentNode === this);
        if (this._content) watch.disconnect();
        else if (own[0]) this.content = own[0];
      }).observe(this, { childList: true });
    this.dress();
  }
  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (name === "position") this.position = value === null ? null : pairOf(value);
    else if (name === "gmp-clickable") this.gmpClickable = value !== null;
    else this.gmpDraggable = value !== null;
    this.reach();
  }

  get element(): HTMLElement {
    return this;
  }
  get map(): MapImpl | null {
    return this._map;
  }
  set map(map: MapImpl | null | undefined) {
    this.dress();
    this._map = map ?? null;
    this.view?.delete(this);
    this.view = undefined;
    this.remove();
    if (isMap(map)) {
      this.view = map._view();
      this.view.panes.markerLayer.append(this);
      this.view.add(this);
      this.reach();
    }
    event.trigger(this, "map_changed");
  }
  get position(): LatLng | null {
    return this._position;
  }
  set position(position: LatLngLike | null | undefined) {
    this._position = toLatLng(position) ?? null;
    this.draw();
    event.trigger(this, "position_changed");
  }
  get content(): Node | null {
    return this._content;
  }
  set content(content: Node | null | undefined) {
    // (an old-style pin object with its element inside)
    const node = (content as { element?: Node } | null)?.element ?? content ?? this.pin;
    this._content = content ? node : null;
    this.replaceChildren(node);
  }
  get zIndex(): number | null {
    return this._zIndex;
  }
  set zIndex(zIndex: number | null | undefined) {
    this._zIndex = zIndex ?? null;
    this.draw();
  }
  /** What an info window points at. */
  get anchorPoint() {
    return { x: 0, y: -this.offsetHeight };
  }

  draw() {
    const { view, _position: at } = this;
    this.style.visibility = at ? "" : "hidden";
    if (!view || !at) return;
    const p = view.toPane(at.lat(), at.lng());
    this.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    this.style.zIndex = String(
      this._zIndex === null ? Math.round(p.y) + 100_000 : Number(this._zIndex) + 1_000_000,
    );
  }

  addListener(name: string, handler: (...args: never[]) => unknown) {
    return event.addListener(this, name, handler);
  }
  _listened() {
    this.reach();
  }
  // biome-ignore lint/suspicious/noExplicitAny: the DOM's own overloads
  override addEventListener(type: string, listener: any, options?: any) {
    if (type === "gmp-click") this.gmpClickable = true;
    super.addEventListener(type, listener, options);
    this.reach();
  }

  private get acts(): boolean {
    return this.gmpClickable || event.hasListeners(this, "click");
  }
  /** Reachable by keyboard when something happens on a click. */
  private reach() {
    if (!this.view) return;
    this.toggleAttribute("data-clickable", this.acts);
    if (!this.acts) return;
    this.tabIndex = 0;
    this.setAttribute("role", "button");
    if (this.title) this.setAttribute("aria-label", this.title);
  }

  private clicked(e: MouseEvent | KeyboardEvent) {
    if (!this.view) return;
    take(e);
    const args = mouseEvent(this.view, e as MouseEvent, this._position ?? undefined);
    event.trigger(this, "click", args);
    if (this.gmpClickable) this.dispatchEvent(new Event("gmp-click", { bubbles: true }));
  }

  private listen() {
    super.addEventListener("pointerdown", (e) => {
      this.press.down(e);
      const { view } = this;
      if (!this.gmpDraggable || !view) return;
      e.stopPropagation();
      const args = (now: MouseEvent) => mouseEvent(view, now, this._position ?? undefined);
      let moved = false;
      track(view, e, {
        move: (at, now) => {
          if (!moved) event.trigger(this, "dragstart", args(now));
          moved = true;
          this.press.move(now);
          this.position = at;
          event.trigger(this, "drag", args(now));
        },
        end: (up) => {
          if (moved) event.trigger(this, "dragend", args(up));
        },
      });
    });
    for (const name of ["mousedown", "touchstart"])
      super.addEventListener(name, (e) => this.gmpDraggable && e.stopPropagation(), {
        passive: true,
      });
    super.addEventListener("pointermove", (e) => this.press.move(e));
    super.addEventListener("click", (e) => {
      const click = this.press.isClick(e);
      if (click && this.acts) this.clicked(e);
    });
    super.addEventListener("keydown", (e) => {
      if (e.target !== this || !this.acts || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      this.clicked(e);
    });
  }
}

/** Once per page, and never over a site's own element of that name. */
export function defineElements() {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("gmp-advanced-marker"))
    customElements.define("gmp-advanced-marker", AdvancedMarkerElement);
  if (!customElements.get("gmp-pin")) customElements.define("gmp-pin", PinElement);
}
