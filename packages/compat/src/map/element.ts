import { event } from "../base/event.ts";
import { type LatLng, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { ControlPosition } from "../constants.ts";
import { AdvancedMarkerElement, Base, pairOf } from "../overlays/advancedMarker.ts";
import { GoogleMap, type MapImpl } from "./map.ts";

/** `google.maps.MapElement`: `<gmp-map center="52.5,13.4" zoom="12">`, a map as an element. */
export class MapElement extends Base {
  static observedAttributes = ["center", "zoom", "map-id"];
  readonly innerMap: MapImpl;
  private readonly box: HTMLElement;
  private readonly watch: MutationObserver;

  constructor(options?: { center?: LatLngLike; zoom?: number; mapId?: string } | null) {
    super();
    this.box = this.ownerDocument.createElement("div");
    this.box.style.cssText = "position:absolute;inset:0";
    this.innerMap = new GoogleMap(this.box, { ...options });
    event.addListener(this.innerMap, "zoom_changed", () =>
      this.dispatchEvent(new Event("gmp-zoomchange")),
    );
    this.watch = new MutationObserver(() => this.take());
  }

  connectedCallback() {
    // (an element may not touch itself in its constructor when the page's parser makes it)
    const { display, position } = getComputedStyle(this);
    if (!display || display === "inline") this.style.display = "block";
    if (!position || position === "static") this.style.position = "relative";
    if (!this.style.height && !this.offsetHeight) this.style.height = "100%";
    if (this.box.parentNode !== this) this.append(this.box);
    this.take();
    this.watch.observe(this, { childList: true });
  }
  disconnectedCallback() {
    this.watch.disconnect();
  }

  /** Markers go onto the map, elements with a place among the controls to that place. */
  private take() {
    for (const child of [...this.children] as HTMLElement[]) {
      if (child instanceof AdvancedMarkerElement) child.map = this.innerMap;
      const at = /^control-(.+)$/.exec(child.slot)?.[1]?.toUpperCase().replaceAll("-", "_");
      const position = at && (ControlPosition as Record<string, number>)[at];
      if (position) this.innerMap.controls[position]?.push(child);
    }
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (value === null) return;
    if (name === "center") this.center = pairOf(value) ?? null;
    else if (name === "zoom") this.zoom = Number(value);
    else this.mapId = value;
  }
  get center(): LatLng | null {
    return this.innerMap.getCenter() ?? null;
  }
  set center(center: LatLngLike | null) {
    const at = toLatLng(center);
    if (at) this.innerMap.setCenter(at);
  }
  get zoom(): number | null {
    return this.innerMap.getZoom() ?? null;
  }
  set zoom(zoom: number | null) {
    if (zoom !== null && Number.isFinite(zoom)) this.innerMap.setZoom(zoom);
  }
  get mapId(): string | null {
    return (this.innerMap.get("mapId") as string | undefined) ?? null;
  }
  set mapId(id: string | null) {
    this.innerMap.set("mapId", id);
  }
}

export function defineMapElement() {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("gmp-map")) customElements.define("gmp-map", MapElement);
}
