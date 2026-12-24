import { tell, text } from "../base/env.ts";
import { event } from "../base/event.ts";
import { type LatLng, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { MVCArray, MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { extrasStreetView } from "../map/map.ts";
import { answer, call } from "./api.ts";

/*
 * Street View has no open counterpart that covers more than a few places. A site that asks gets the
 * API's own answer for "nothing here", which its code has to handle anyway.
 */

/** `google.maps.StreetViewService` */
export class StreetViewServiceImpl {
  _init() {}
  getPanorama(_request: object, callback?: (data: null, status: string) => void) {
    tell("there are no street-level photos: StreetViewService finds nothing");
    return answer(
      "Street View Service",
      Promise.resolve({ status: "ZERO_RESULTS", result: null }),
      callback,
    );
  }
  getPanoramaByLocation(
    _at: LatLngLike,
    _radius: number,
    callback: (data: null, status: string) => void,
  ) {
    void this.getPanorama({}, callback).catch(() => {});
  }
  getPanoramaById(_id: string, callback: (data: null, status: string) => void) {
    void this.getPanorama({}, callback).catch(() => {});
  }
}
export const StreetViewService = publish(StreetViewServiceImpl, "StreetViewService");

/** `google.maps.StreetViewPanorama`: keeps what it is told, and says that there is nothing to see. */
export class StreetViewPanoramaImpl extends MVCObjectImpl {
  declare controls: MVCArray<HTMLElement>[];
  override _init(div?: HTMLElement | null, options?: Record<string, unknown> | null) {
    this.controls = Array.from({ length: 26 }, () => new MVCArray<HTMLElement>());
    this.setValues({ visible: !!div, ...options });
    if (!div || typeof div !== "object" || !("ownerDocument" in div)) return;
    tell("there are no street-level photos: a panorama stays empty");
    const note = div.ownerDocument.createElement("div");
    note.textContent = text("noStreetView");
    note.style.cssText =
      "display:flex;align-items:center;justify-content:center;height:100%;background:#e8e6e0;color:#555;font:400 13px Roboto,Arial,sans-serif;text-align:center";
    div.replaceChildren(note);
    setTimeout(() => {
      this.set("status", "ZERO_RESULTS");
      event.trigger(this, "status_changed");
    });
  }
  getPosition(): LatLng | null | undefined {
    return this.get("position") as LatLng | undefined;
  }
  setPosition(position: LatLngLike | null) {
    this.set("position", toLatLng(position) ?? null);
  }
  getPov() {
    return (this.get("pov") as object | undefined) ?? { heading: 0, pitch: 0 };
  }
  setPov(pov: object) {
    this.set("pov", pov);
  }
  getPhotographerPov() {
    return { heading: 0, pitch: 0 };
  }
  getVisible(): boolean {
    return !!this.get("visible");
  }
  setVisible(visible: boolean) {
    this.set("visible", visible);
  }
  getZoom(): number {
    return Number(this.get("zoom") ?? 1);
  }
  setZoom(zoom: number) {
    this.set("zoom", zoom);
  }
  getPano(): string {
    return String(this.get("pano") ?? "");
  }
  setPano(pano: string) {
    this.set("pano", pano);
  }
  getLinks(): unknown[] {
    return [];
  }
  setLinks() {}
  getLocation() {
    return null;
  }
  getStatus(): string {
    return "ZERO_RESULTS";
  }
  getMotionTracking(): boolean {
    return false;
  }
  setMotionTracking() {}
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  registerPanoProvider() {}
  focus() {}
}
export const StreetViewPanorama = publish(StreetViewPanoramaImpl, "StreetViewPanorama", MVCObject);
extrasStreetView.make = () => new StreetViewPanorama();

export class StreetViewCoverageLayerImpl extends MVCObjectImpl {
  setMap(map: unknown) {
    this.set("map", map);
  }
  getMap(): unknown {
    return this.get("map");
  }
}
export const StreetViewCoverageLayer = publish(
  StreetViewCoverageLayerImpl,
  "StreetViewCoverageLayer",
  MVCObject,
);

/** `google.maps.MaxZoomService`: about aerial images, which there are none of. */
export class MaxZoomServiceImpl {
  _init() {}
  getMaxZoomAtLatLng(_at: LatLngLike, callback?: (result: object) => void) {
    const result = { status: "OK", zoom: 20 };
    return Promise.resolve(result).then((r) => {
      call(callback, r);
      return r;
    });
  }
}
export const MaxZoomService = publish(MaxZoomServiceImpl, "MaxZoomService");

/** `google.maps.ElevationService` */
export class ElevationServiceImpl {
  _init() {}
  getElevationForLocations(_request: object, callback?: (r: null, status: string) => void) {
    tell("heights (ElevationService) aren't available yet");
    return answer(
      "Elevation Service",
      Promise.resolve({ status: "DATA_NOT_AVAILABLE", result: null }),
      callback,
    );
  }
  getElevationAlongPath(request: object, callback?: (r: null, status: string) => void) {
    return this.getElevationForLocations(request, callback);
  }
}
export const ElevationService = publish(ElevationServiceImpl, "ElevationService");
