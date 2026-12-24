import { tell } from "../base/env.ts";
import { event } from "../base/event.ts";
import { first } from "../base/first.ts";
import { Point, Size } from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import type { MapImpl } from "./map.ts";
import { TILE } from "./projection.ts";
import type { MapStyleRule } from "./styles.ts";
import type { Drawn, View } from "./view.ts";

/** `google.maps.MapType`: anything that makes an element per tile. */
export interface MapTypeLike {
  getTile?(coord: Point, zoom: number, doc: Document): Element | null;
  releaseTile?(tile: Element | null): void;
  tileSize?: Size | null;
  minZoom?: number;
  maxZoom?: number;
  name?: string | null;
  _opacity?(): number;
}

/** `google.maps.StyledMapType` */
export class StyledMapTypeImpl extends MVCObjectImpl {
  declare styles: MapStyleRule[];
  declare name?: string;
  override _init(styles?: MapStyleRule[] | null, options?: Record<string, unknown> | null) {
    this.styles = styles ?? [];
    this.setValues(options);
  }
  /** (Drawn by the engine, not tile by tile.) */
  getTile(_coord: Point, _zoom: number, doc: Document): Element {
    return doc.createElement("div");
  }
  releaseTile() {}
}
export const StyledMapType = publish(StyledMapTypeImpl, "StyledMapType", MVCObject);

type TileUrl = (coord: Point, zoom: number) => string | null | undefined;

/** `google.maps.ImageMapType` */
export class ImageMapTypeImpl extends MVCObjectImpl {
  declare getTileUrl: TileUrl;
  declare tileSize?: Size;
  declare name?: string;
  declare minZoom?: number;
  declare maxZoom?: number;
  override _init(options: Record<string, unknown> & { getTileUrl: TileUrl }) {
    this.setValues(options);
    // (setValues only stores it: it is called as a method, with the options as `this` in old code)
    this.getTileUrl = options?.getTileUrl;
  }
  getTile(coord: Point, zoom: number, doc: Document): Element {
    const img = doc.createElement("img");
    img.alt = "";
    img.draggable = false;
    const url = this.getTileUrl?.(coord, zoom);
    img.style.visibility = "hidden";
    img.onload = () => {
      img.style.visibility = "";
    };
    // (a missing tile is nothing, not a broken image)
    if (url) img.src = url;
    return img;
  }
  releaseTile(tile: Element | null) {
    tile?.removeAttribute("src");
  }
  _opacity(): number {
    const v = Number(this.get("opacity") ?? 1);
    return Number.isFinite(v) ? v : 1;
  }
  setOpacity(opacity: number) {
    this.set("opacity", opacity);
    event.trigger(this, "owm_opacity");
  }
  getOpacity(): number {
    return this._opacity();
  }
}
export const ImageMapType = publish(ImageMapTypeImpl, "ImageMapType", MVCObject);

/** The tiles of one map type, as elements in the lowest pane. */
class Layer implements Drawn {
  readonly type: MapTypeLike;
  readonly el: HTMLElement;
  private readonly view: View;
  private tiles = new Map<string, HTMLElement>();
  private zoom = -1;
  private readonly opacity: { remove(): void } | undefined;

  constructor(view: View, type: MapTypeLike) {
    this.view = view;
    this.type = type;
    this.el = view.root.ownerDocument.createElement("div");
    this.el.className = "owm-tiles";
    this.el.style.cssText = "position:absolute;left:0;top:0";
    view.panes.mapPane.append(this.el);
    this.setOpacity();
    if (type._opacity)
      this.opacity = event.addListener(type, "owm_opacity", () => this.setOpacity());
    view.add(this);
  }

  private setOpacity() {
    this.el.style.opacity = String(this.type._opacity?.() ?? 1);
  }

  draw() {
    const { view, type } = this;
    if (typeof type.getTile !== "function" || !view.flat) return;
    const zoom = Math.max(0, Math.round(view.camera.zoom));
    const size = type.tileSize instanceof Size ? type.tileSize.width : TILE;
    // (512 px tiles: their zoom is the map's, as the API passes it; the grid is coarser)
    const scale = 2 ** (view.camera.zoom - zoom);
    const step = size * scale;
    const zero = view.toPane(85.0511287798066, -180);
    const out =
      zoom < Number(type.minZoom ?? 0) ||
      zoom > Number(type.maxZoom ?? 99) ||
      !Number.isFinite(step);
    const wanted = new Set<string>();
    if (zoom !== this.zoom) this.clear();
    this.zoom = zoom;
    if (out) return;
    const box = view.paneBox();
    const count = (TILE * 2 ** zoom) / size;
    const x0 = Math.floor((box.left - zero.x) / step);
    const x1 = Math.floor((box.right - zero.x) / step);
    const y0 = Math.max(0, Math.floor((box.top - zero.y) / step));
    const y1 = Math.min(Math.ceil(count) - 1, Math.floor((box.bottom - zero.y) / step));
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const key = `${x}/${y}`;
        wanted.add(key);
        let tile = this.tiles.get(key);
        if (!tile) {
          const node = type.getTile(new Point(x, y), zoom, this.el.ownerDocument);
          if (!node) continue;
          tile = node as HTMLElement;
          tile.style.position = "absolute";
          this.tiles.set(key, tile);
          this.el.append(tile);
        }
        tile.style.left = `${zero.x + x * step}px`;
        tile.style.top = `${zero.y + y * step}px`;
        tile.style.width = `${Math.ceil(step)}px`;
        tile.style.height = `${Math.ceil(step)}px`;
      }
    for (const [key, tile] of this.tiles)
      if (!wanted.has(key)) {
        this.release(tile);
        this.tiles.delete(key);
      }
  }

  private release(tile: HTMLElement) {
    try {
      this.type.releaseTile?.(tile);
    } finally {
      tile.remove();
    }
  }

  private clear() {
    for (const tile of this.tiles.values()) this.release(tile);
    this.tiles.clear();
  }

  remove() {
    this.view.delete(this);
    this.opacity?.remove();
    this.clear();
    this.el.remove();
  }
}

/** The map's custom base map (`mapTypes`) and `overlayMapTypes`. */
export class TileLayers {
  private layers: Layer[] = [];
  private readonly map: MapImpl;
  private readonly view: View;
  private readonly custom: (id: string) => MapTypeLike | undefined;

  constructor(map: MapImpl, view: View, custom: (id: string) => MapTypeLike | undefined) {
    this.map = map;
    this.view = view;
    this.custom = custom;
  }

  update() {
    const id = this.map.getMapTypeId();
    const base = this.custom(id);
    const wanted = [
      ...(base && !(base instanceof StyledMapType) ? [base] : []),
      ...this.map.overlayMapTypes.getArray().filter((t): t is MapTypeLike => !!t),
    ];
    if (wanted.some((t) => typeof t.getTile !== "function"))
      tell("a map type without getTile() isn't drawn");
    const old = this.layers;
    this.layers = wanted.map(
      (type) => first(old, (l) => l.type === type) ?? new Layer(this.view, type),
    );
    for (const layer of old) if (!this.layers.includes(layer)) layer.remove();
    for (const layer of this.layers) this.view.panes.mapPane.append(layer.el);
  }
}
