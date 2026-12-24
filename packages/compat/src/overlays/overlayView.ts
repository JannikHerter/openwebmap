import { event, reportAsync } from "../base/event.ts";
import { LatLng, type LatLngLike, Point, toLatLng } from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { isMap, type MapImpl } from "../map/map.ts";
import { shield } from "../map/mouse.ts";
import type { View } from "../map/view.ts";

/** `google.maps.MapCanvasProjection` */
class CanvasProjection {
  private readonly view: View;
  constructor(view: View) {
    this.view = view;
  }
  fromLatLngToDivPixel(at: LatLngLike | null): Point | null {
    const p = toLatLng(at);
    if (!p) return null;
    const xy = this.view.toPane(p.lat(), p.lng());
    return new Point(xy.x, xy.y);
  }
  fromLatLngToContainerPixel(at: LatLngLike | null): Point | null {
    const p = toLatLng(at);
    if (!p) return null;
    const xy = this.view.toContainer(p.lat(), p.lng());
    return new Point(xy.x, xy.y);
  }
  fromDivPixelToLatLng(pixel: Point | null, noWrap?: boolean): LatLng | null {
    if (!pixel) return null;
    const p = this.view.fromPane(pixel.x, pixel.y);
    return new LatLng(p.lat, p.lng, noWrap);
  }
  fromContainerPixelToLatLng(pixel: Point | null, noWrap?: boolean): LatLng | null {
    if (!pixel) return null;
    const p = this.view.fromContainer(pixel.x, pixel.y);
    return new LatLng(p.lat, p.lng, noWrap);
  }
  getWorldWidth(): number {
    return 256 * this.view.scale();
  }
  getVisibleRegion() {
    const { width, height } = this.view;
    const at = (x: number, y: number) => {
      const p = this.view.fromContainer(x, y);
      return new LatLng(p.lat, p.lng);
    };
    return {
      farLeft: at(0, 0),
      farRight: at(width, 0),
      nearLeft: at(0, height),
      nearRight: at(width, height),
      latLngBounds: undefined as unknown,
    };
  }
}

/** The site's code, run so that its mistake doesn't stop ours. */
function guarded(run: () => void) {
  try {
    run();
  } catch (error) {
    reportAsync(error);
  }
}

/**
 * `google.maps.OverlayView`: the site draws its own HTML on the map. The base of clusterers, rich
 * markers and info boxes, so of much of what is built on the API.
 */
export class OverlayViewImpl extends MVCObjectImpl {
  setMap(map: MapImpl | null | undefined) {
    this.set("map", map ?? null);
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | null | undefined;
  }
  /** (Copied onto objects that aren't ours by old code, so nothing here counts on `instanceof`.) */
  map_changed() {
    const state = stateOf(this);
    const map = this.getMap();
    const next = isMap(map) ? map : undefined;
    const now = state.on as MapImpl | undefined;
    if (now === next) return;
    // like the API, not before the caller is done: it may set its content after setMap()
    state.on = next;
    if (state.waiting) return;
    state.waiting = true;
    const go = () => {
      state.waiting = false;
      attach(this, state.on as MapImpl | undefined);
    };
    queueMicrotask(() => {
      const map = state.on as MapImpl | undefined;
      // onAdd() and draw() ask the map for its bounds: not before it has some
      if (!map || map.getBounds()) go();
      else event.addListenerOnce(map, "bounds_changed", go);
    });
  }
  getPanes() {
    const view = stateOf(this).view as View | undefined;
    if (!view) return null;
    const p = view.panes;
    return {
      mapPane: p.mapPane,
      overlayLayer: p.overlayLayer,
      markerLayer: p.markerLayer,
      overlayMouseTarget: p.overlayMouseTarget,
      floatPane: p.floatPane,
      // names from before 2012 that old plugins still use
      overlayImage: p.overlayImage,
      floatShadow: p.floatPane,
      overlayShadow: p.overlayLayer,
    };
  }
  getProjection(): CanvasProjection | undefined {
    return stateOf(this).projection as CanvasProjection | undefined;
  }
  onAdd() {}
  draw() {}
  onRemove() {}
}

const drawings = new WeakMap<object, { draw(): void }>();

function attach(overlay: OverlayViewImpl, map: MapImpl | undefined) {
  const state = stateOf(overlay);
  const old = state.view as View | undefined;
  const view = map?._view();
  if (old === view) return;
  if (old) {
    const drawn = drawings.get(overlay);
    if (drawn) old.delete(drawn);
    drawings.delete(overlay);
    guarded(() => overlay.onRemove?.());
    state.view = undefined;
    state.projection = undefined;
  }
  if (!view) return;
  state.view = view;
  state.projection = new CanvasProjection(view);
  guarded(() => overlay.onAdd?.());
  // onAdd may have taken it off again
  if (state.view !== view) return;
  const drawn = { draw: () => overlay.draw?.() };
  drawings.set(overlay, drawn);
  view.add(drawn);
}

export const OverlayView = publish(OverlayViewImpl, "OverlayView", MVCObject, {
  preventMapHitsFrom: (el: HTMLElement) => shield(el),
  preventMapHitsAndGesturesFrom: (el: HTMLElement) => shield(el),
});
/*
 * Old clusterers copy `for (k in OverlayView.prototype)` onto their own prototype *after* they
 * have defined these three there: what we have must not show up in the loop.
 */
for (const name of ["onAdd", "draw", "onRemove"] as const)
  Object.defineProperty(OverlayView.prototype, name, { enumerable: false });
