import { event } from "../base/event.ts";
import { LatLng, Point } from "../base/latlng.ts";
import type { MapImpl } from "./map.ts";
import type { View } from "./view.ts";

/** `google.maps.MapMouseEvent` */
export interface MapMouseEvent {
  latLng: LatLng;
  pixel: Point;
  domEvent: Event;
  stop(): void;
}

/** DOM events something on the map (a marker, a shape, an info window) already took. */
const taken = new WeakSet<Event>();
export const take = (e: Event) => taken.add(e);
export const isTaken = (e: Event) => taken.has(e);

export function mouseEvent(view: View, e: MouseEvent, at?: LatLng): MapMouseEvent {
  const box = view.root.getBoundingClientRect();
  const x = e.clientX - box.left;
  const y = e.clientY - box.top;
  let latLng = at;
  if (!latLng) {
    const p = view.fromContainer(x, y);
    latLng = new LatLng(p.lat, p.lng);
  }
  return {
    latLng,
    pixel: new Point(x, y),
    domEvent: e,
    stop() {
      take(e);
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();
    },
  };
}

/** Further than this between pressing and letting go, it was a drag and not a click. */
const CLICK_PX = 4;

/** Whether the click that comes now ends a drag. Shared with markers and shapes. */
export class Press {
  private at: { x: number; y: number } | undefined;
  private moved = false;
  down(e: MouseEvent) {
    this.at = { x: e.clientX, y: e.clientY };
    this.moved = false;
  }
  move(e: MouseEvent) {
    if (this.at && Math.hypot(e.clientX - this.at.x, e.clientY - this.at.y) > CLICK_PX)
      this.moved = true;
  }
  isClick(e: MouseEvent): boolean {
    this.move(e);
    // (a click by keyboard or from code has no press before it)
    const click = !this.moved;
    this.moved = false;
    this.at = undefined;
    return click;
  }
}

/** The map's own mouse events, from the DOM's. */
export class DomEvents {
  constructor(map: MapImpl, view: View) {
    const press = new Press();
    const { root } = view;
    const fire = (name: string) => (e: MouseEvent) => {
      if (!isTaken(e)) event.trigger(map, name, mouseEvent(view, e));
    };
    root.addEventListener(
      "pointerdown",
      (e) => {
        press.down(e);
        this.track(view, e);
      },
      true,
    );
    root.addEventListener(
      "pointermove",
      (e) => {
        press.move(e);
        this.track(view, e);
      },
      true,
    );
    root.addEventListener("wheel", (e) => this.track(view, e), { capture: true, passive: true });
    root.addEventListener("click", (e) => {
      const click = press.isClick(e);
      if (!click || isTaken(e) || isControl(e.target)) return;
      event.trigger(map, "click", mouseEvent(view, e));
    });
    root.addEventListener("dblclick", (e) => {
      if (!isControl(e.target)) fire("dblclick")(e);
    });
    root.addEventListener("contextmenu", (e) => {
      if (isTaken(e) || isControl(e.target)) return;
      if (event.hasListeners(map, "rightclick") || event.hasListeners(map, "contextmenu"))
        e.preventDefault();
      const args = mouseEvent(view, e);
      event.trigger(map, "rightclick", args);
      event.trigger(map, "contextmenu", args);
    });
    for (const name of ["mousemove", "mousedown", "mouseup"] as const)
      root.addEventListener(name, fire(name));
    root.addEventListener("mouseenter", fire("mouseover"));
    root.addEventListener("mouseleave", fire("mouseout"));
  }

  private track(view: View, e: MouseEvent) {
    const box = view.root.getBoundingClientRect();
    view.pointer = { x: e.clientX - box.left, y: e.clientY - box.top };
  }
}

const isControl = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.(".owm-controls, .owm-credit");

/** Keeps what happens on `el` from moving the map or reaching it. */
export function shield(el: HTMLElement, clicksToo = true) {
  for (const name of ["mousedown", "touchstart", "touchmove", "pointerdown", "dblclick", "wheel"])
    el.addEventListener(name, (e) => e.stopPropagation(), { passive: true });
  if (clicksToo) {
    for (const name of ["click", "contextmenu", "mousemove", "mouseup"])
      el.addEventListener(name, take);
  }
}
