import { env } from "../base/env.ts";
import { reportAsync } from "../base/event.ts";
import type { LatLngBoundsLiteral } from "../base/latlng.ts";
import { type Camera, type Engine, type Gestures, type Look, loadEngine } from "./engine.ts";
import { fromWorld, MAX_LAT, TILE, toWorld, type Xy } from "./projection.ts";

/** Something drawn over the base map. */
export interface Drawn {
  /**
   * Put it where it belongs now. Called when it is added, when the scale or size changes and
   * when the map comes to rest; while the map is only dragged, the panes move as a whole.
   */
  draw(): void;
}

/** The layers of HTML over the map, lowest first (`google.maps.MapPanes`). */
export const PANES = [
  "mapPane",
  "overlayLayer",
  "markerLayer",
  // old plugins put a marker's symbol or label there: over the markers, which are in one picture
  // in the API
  "overlayImage",
  "overlayMouseTarget",
  "floatPane",
] as const;
export type Pane = (typeof PANES)[number];

export interface ViewEvents {
  /** `settled`: at rest, nothing will move it by itself. */
  onCamera(settled: boolean, byUser: boolean): void;
  onDrag(phase: "start" | "move" | "end"): void;
  onResize(): void;
  onTilesLoaded(): void;
  onFail(reason: string): void;
}

const SNAP_MS = 180;
/** Longer than a site takes to put its map into another place of the page. */
const AWAY_MS = 10_000;

/**
 * One map on the page: its camera, its size and what lies on it. All of it works without the
 * engine, by arithmetic alone, so a site can put markers on a map in the same moment it makes
 * it, and they show before the base map has loaded (or if it never does, without WebGL).
 */
export class View {
  readonly container: HTMLElement;
  /** Fills the site's element and clips. */
  readonly root: HTMLElement;
  readonly panes: Record<Pane, HTMLElement>;
  camera: Camera = { lat: 0, lng: 0, zoom: 0, heading: 0, tilt: 0 };
  width = 0;
  height = 0;
  /** Whether the zoom may rest between whole numbers. */
  fractional = false;
  minZoom = 0;
  maxZoom = 22;
  restriction: LatLngBoundsLiteral | undefined;
  /** Nothing outside the restriction may be seen. Otherwise one can zoom out until all of it is. */
  strict = false;
  engine: Engine | undefined;
  /** Where the pointer was last, in container pixels: what a wheel zooms around. */
  pointer: Xy | undefined;

  private readonly events: ViewEvents;
  private readonly surface: HTMLElement;
  private readonly host: HTMLElement;
  private readonly paneRoot: HTMLElement;
  private readonly drawn = new Set<Drawn>();
  /** World pixels of the panes' own zero point, at `paneZoom`. */
  private origin: Xy = { x: 0, y: 0 };
  private paneKey = "";
  private gestures: Gestures;
  private look: Look;
  /** Without the engine, because the site has taken the map off the page. */
  private away = false;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  private snapping = false;
  /** Where a movement under way will end: `panTo(place)` and then `setZoom(15)` ends at the place. */
  private goal: Camera | undefined;
  private gliding = false;
  private zoomBefore = 0;

  constructor(container: HTMLElement, events: ViewEvents, gestures: Gestures, look: Look) {
    this.container = container;
    this.events = events;
    this.gestures = gestures;
    this.look = look;
    const doc = container.ownerDocument;
    const layer = (className: string, parent: HTMLElement) => {
      const el = doc.createElement("div");
      el.className = className;
      parent.append(el);
      return el;
    };
    this.root = doc.createElement("div");
    this.root.className = "gm-style owm-compat";
    this.host = layer("owm-base", this.root);
    this.surface = layer("owm-surface", this.root);
    // Terra Draw finds the element the pointer acts on by this, and insists on being hit there
    this.surface.style.zIndex = "3";
    this.paneRoot = layer("owm-panes", this.surface);
    this.panes = Object.fromEntries(
      PANES.map((name, i) => {
        const pane = layer(`owm-pane owm-${name}`, this.paneRoot);
        pane.style.zIndex = String(100 + i);
        return [name, pane];
      }),
    ) as unknown as Record<Pane, HTMLElement>;
    this.surface.addEventListener("mousedown", (e) => {
      if (e.target === this.surface) this.engine?.focus();
    });
    container.append(this.root);
    this.measure();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => {
        this.attend();
        this.resize();
      });
      // (the root too: a site may empty its element, or make a new map in it)
      observer.observe(container);
      observer.observe(this.root);
    }
  }

  /**
   * A browser draws only about 16 maps at a time and takes the picture away from the oldest: a
   * map whose page is gone (sites of one page rarely say so) gives its own back after a while.
   */
  private attend() {
    if (this.root.isConnected) {
      clearTimeout(this.leaving);
      this.leaving = undefined;
      if (this.away) {
        this.away = false;
        this.start();
      }
    } else if (!this.away) this.leaving ??= setTimeout(() => this.release(), AWAY_MS);
  }

  private release() {
    this.leaving = undefined;
    if (this.root.isConnected) return;
    this.away = true;
    if (this.goal || this.gliding) this.setCamera({});
    this.host.after(this.surface);
    this.engine?.remove();
    this.engine = undefined;
  }

  start(): void {
    loadEngine().then(
      (create) => {
        if (this.away || this.engine) return;
        try {
          this.engine = create({
            origin: env.origin,
            language: env.language,
            host: this.host,
            camera: this.camera,
            gestures: this.gestures,
            look: this.look,
            minZoom: this.minZoom,
            maxZoom: this.maxZoom,
            allowed: (camera) => this.allowed(camera),
            events: {
              onMove: (camera) => this.moved(camera),
              onMoveEnd: (byUser) => this.moveEnded(byUser),
              onDrag: (phase) => this.events.onDrag(phase),
              onIdle: () => this.events.onTilesLoaded(),
              onFail: (reason) => this.events.onFail(reason),
            },
          });
        } catch (error) {
          this.events.onFail(String(error));
          return;
        }
        // the surface with its panes goes where the gestures are taken, so that a drag may begin
        // on a marker; it stays the same element, because a site may listen on it already
        move(this.engine.surface, this.surface);
        // (a turned map is only placed right by the engine)
        this.redraw();
        for (const layer of this.pendingLayers) this.engine.setLayer(layer, true);
      },
      (error: unknown) => this.events.onFail(String(error)),
    );
  }

  private measure(): boolean {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    const changed = width !== this.width || height !== this.height;
    this.width = width;
    this.height = height;
    return changed;
  }

  /** The site's element has another size (or the site says so: `event.trigger(map, "resize")`). */
  resize() {
    if (!this.measure()) return;
    this.engine?.resize();
    this.redraw();
    // (it ends a movement under way)
    if (this.goal) this.setCamera({});
    this.events.onResize();
  }

  /** The scale at the camera's zoom: pixels per world coordinate. */
  scale(zoom = this.camera.zoom): number {
    return 2 ** zoom;
  }

  /** Flat and north up: positions are plain arithmetic. */
  get flat(): boolean {
    return this.camera.heading === 0 && this.camera.tilt === 0;
  }

  /** World pixels of the top left corner. */
  private corner(camera = this.camera): Xy {
    const s = this.scale(camera.zoom);
    const c = toWorld(camera.lat, camera.lng);
    return { x: c.x * s - this.width / 2, y: c.y * s - this.height / 2 };
  }

  toContainer(lat: number, lng: number): Xy {
    if (!this.flat && this.engine) return this.engine.project(lat, lng);
    const s = this.scale();
    const p = toWorld(lat, lng);
    const corner = this.corner();
    return { x: this.nearest(p.x * s, corner.x) - corner.x, y: p.y * s - corner.y };
  }

  /** The copy of the world that is closest to the middle of the map. */
  private nearest(x: number, cornerX: number): number {
    const world = TILE * this.scale();
    const middle = cornerX + this.width / 2;
    return x + Math.round((middle - x) / world) * world;
  }

  fromContainer(x: number, y: number): { lat: number; lng: number } {
    if (!this.flat && this.engine) return this.engine.unproject(x, y);
    const s = this.scale();
    const corner = this.corner();
    return fromWorld((corner.x + x) / s, (corner.y + y) / s);
  }

  /** In the panes' own pixels, which don't change while the map is only dragged. */
  toPane(lat: number, lng: number): Xy {
    const p = this.toContainer(lat, lng);
    const shift = this.paneShift();
    return { x: p.x - shift.x, y: p.y - shift.y };
  }

  /**
   * The top left corner of the world, in the panes' pixels: of the copy the camera is in, where
   * `toPane` takes the closest one.
   */
  worldInPane(): Xy {
    const corner = this.corner();
    const shift = this.paneShift();
    return { x: -corner.x - shift.x, y: -corner.y - shift.y };
  }

  fromPane(x: number, y: number): { lat: number; lng: number } {
    const shift = this.paneShift();
    return this.fromContainer(x + shift.x, y + shift.y);
  }

  /** What part of the panes is visible, in their own pixels. */
  paneBox(): { left: number; top: number; right: number; bottom: number } {
    const shift = this.paneShift();
    return {
      left: -shift.x,
      top: -shift.y,
      right: this.width - shift.x,
      bottom: this.height - shift.y,
    };
  }

  private paneShift(): Xy {
    if (!this.flat) return { x: 0, y: 0 };
    const corner = this.corner();
    const world = TILE * this.scale();
    // whole pixels: images and text in the panes stay sharp
    let dx = this.origin.x - corner.x;
    dx -= Math.round(dx / world) * world;
    return { x: Math.round(dx), y: Math.round(this.origin.y - corner.y) };
  }

  bounds(): LatLngBoundsLiteral | undefined {
    if (!this.width || !this.height) return undefined;
    const corners = [
      this.fromContainer(0, 0),
      this.fromContainer(this.width, 0),
      this.fromContainer(0, this.height),
      this.fromContainer(this.width, this.height),
    ];
    const lats = corners.map((c) => c.lat);
    const lngs = corners.map((c) => c.lng);
    return {
      south: Math.max(-90, Math.min(...lats)),
      north: Math.min(90, Math.max(...lats)),
      west: Math.min(...lngs),
      east: Math.max(...lngs),
    };
  }

  /** Under way, by a gesture or to a goal. */
  get moving(): boolean {
    return this.gliding;
  }

  /**
   * Whether setting this would change nothing, within the limits. With a goal it does, unless
   * the page only says again what the map told it on the way.
   */
  rests(next: Partial<Camera>, evenOnTheWay = false): boolean {
    if (this.goal && !evenOnTheWay) return false;
    return this.same(this.allowed({ ...this.camera, ...next }));
  }

  private same(camera: Camera): boolean {
    return Object.entries(camera).every(
      ([key, n]) => Math.abs(this.camera[key as keyof Camera] - n) <= 1e-9,
    );
  }

  /** The camera, made possible: zoom range, no nothing above the poles, inside a restriction. */
  allowed(camera: Camera): Camera {
    let { lat, lng, zoom } = camera;
    zoom = Math.max(this.minZoom, Math.min(this.maxZoom, zoom));
    const r = this.restriction;
    if (r && this.width) {
      const sw = toWorld(r.south, r.west);
      // over the date line it ends in the next copy of the world
      const ne = toWorld(r.north, r.east < r.west ? r.east + 360 : r.east);
      const fit = Math[this.strict ? "max" : "min"](
        this.width / (ne.x - sw.x),
        this.height / (sw.y - ne.y),
      );
      if (Number.isFinite(fit) && fit > 0) zoom = Math.max(zoom, Math.log2(fit));
      const s = 2 ** zoom;
      const c = toWorld(lat, lng);
      const copy = Math.round(((sw.x + ne.x) / 2 - c.x) / TILE) * TILE;
      const halfW = this.width / 2 / s;
      const halfH = this.height / 2 / s;
      const keep = (v: number, min: number, max: number) =>
        min > max ? (min + max) / 2 : Math.max(min, Math.min(max, v));
      const p = fromWorld(
        keep(c.x + copy, sw.x + halfW, ne.x - halfW) - copy,
        keep(c.y, ne.y + halfH, sw.y - halfH),
      );
      lat = p.lat;
      lng = p.lng;
    }
    lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
    return { ...camera, lat, lng, zoom };
  }

  /** At once, from code. */
  setCamera(next: Partial<Camera>) {
    this.snapping = false;
    this.camera = this.allowed({ ...(this.goal ?? this.camera), ...next });
    this.goal = undefined;
    this.gliding = false;
    this.zoomBefore = this.camera.zoom;
    this.engine?.stop();
    this.engine?.jumpTo(this.camera);
    this.place();
    this.events.onCamera(true, false);
  }

  /** In a short movement if there is an engine to move, and it isn't far. */
  ease(next: Partial<Camera>, ms: number, around?: Xy) {
    const to = this.allowed({ ...(this.goal ?? this.camera), ...next });
    const p = this.toContainer(to.lat, to.lng);
    const near =
      Math.abs(p.x - this.width / 2) <= this.width &&
      Math.abs(p.y - this.height / 2) <= this.height;
    if (!this.engine || !near || ms <= 0) {
      this.setCamera(to);
      return;
    }
    this.goal = to;
    this.engine.easeTo(to, ms, around && this.fromContainer(around.x, around.y));
  }

  private moved(camera: Camera) {
    this.gliding = true;
    this.camera = camera;
    this.place();
    this.events.onCamera(false, true);
  }

  private moveEnded(byUser: boolean) {
    this.goal = undefined;
    const { zoom } = this.camera;
    const whole = Math.round(zoom);
    if (byUser && !this.fractional && !this.snapping && Math.abs(zoom - whole) > 0.001) {
      // on to the next whole zoom in the direction the visitor was going: sites count on them
      this.snapping = true;
      const inward = zoom > this.zoomBefore;
      const target = Math.max(
        Math.ceil(this.minZoom),
        Math.min(
          Math.floor(this.maxZoom),
          inward ? Math.ceil(zoom - 0.15) : Math.floor(zoom + 0.15),
        ),
      );
      this.ease({ zoom: target }, SNAP_MS, this.pointer);
      return;
    }
    this.snapping = false;
    this.gliding = false;
    this.zoomBefore = this.camera.zoom;
    this.place(true);
    this.events.onCamera(true, byUser);
  }

  /** Moves the panes with the camera; at another scale, everything in them is placed anew. */
  private place(rest = false) {
    const { zoom, heading, tilt } = this.camera;
    const key = this.flat
      ? `${zoom}`
      : `${zoom} ${heading} ${tilt} ${this.camera.lat} ${this.camera.lng}`;
    const rescaled = key !== this.paneKey;
    if (rescaled) {
      this.paneKey = key;
      this.origin = this.corner();
    }
    const shift = this.paneShift();
    this.paneRoot.style.transform = `translate(${shift.x}px, ${shift.y}px)`;
    if (rescaled || rest) this.drawAll();
  }

  redraw() {
    this.paneKey = "";
    this.place();
  }

  private drawAll() {
    for (const d of [...this.drawn]) this.drawOne(d);
  }

  private drawOne(d: Drawn) {
    if (!this.width || !this.height) return;
    try {
      d.draw();
    } catch (error) {
      reportAsync(error);
    }
  }

  add(drawn: Drawn) {
    this.drawn.add(drawn);
    this.drawOne(drawn);
  }

  delete(drawn: Drawn) {
    this.drawn.delete(drawn);
  }

  setGestures(gestures: Gestures) {
    this.gestures = gestures;
    this.engine?.setGestures(gestures);
  }

  setLook(look: Look) {
    this.look = look;
    this.engine?.setLook(look);
  }

  setZoomRange(min: number, max: number) {
    this.minZoom = min;
    this.maxZoom = max;
    this.engine?.setZoomRange(min, max);
    if (!this.same(this.allowed(this.camera))) this.setCamera({});
  }

  private readonly pendingLayers = new Set<"traffic" | "transit" | "bicycling">();
  setLayer(layer: "traffic" | "transit" | "bicycling", on: boolean) {
    if (on) this.pendingLayers.add(layer);
    else this.pendingLayers.delete(layer);
    this.engine?.setLayer(layer, on);
  }

  /** The zoom and centre that show the whole box. */
  fit(
    box: LatLngBoundsLiteral,
    padding: { top: number; right: number; bottom: number; left: number },
  ): Partial<Camera> {
    const east = box.east < box.west ? box.east + 360 : box.east;
    const sw = toWorld(box.south, box.west);
    const ne = toWorld(box.north, east);
    const w = Math.max(1, this.width - padding.left - padding.right);
    const h = Math.max(1, this.height - padding.top - padding.bottom);
    const fits = Math.log2(
      Math.min(w / Math.max(1e-9, ne.x - sw.x), h / Math.max(1e-9, sw.y - ne.y)),
    );
    let zoom = Math.max(this.minZoom, Math.min(this.maxZoom, fits));
    // a single point would otherwise be shown as close as it goes: so it is in the API
    if (!this.fractional) zoom = Math.max(this.minZoom, Math.floor(zoom + 1e-6));
    const s = 2 ** zoom;
    const x = (sw.x + ne.x) / 2 + (padding.right - padding.left) / 2 / s;
    const y = (sw.y + ne.y) / 2 + (padding.bottom - padding.top) / 2 / s;
    const p = fromWorld(x, y);
    return { lat: p.lat, lng: p.lng, zoom };
  }
}

/** Into another parent, keeping frames and focus where the browser can (`moveBefore`). */
function move(parent: HTMLElement, child: HTMLElement) {
  const p = parent as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
  try {
    if (p.moveBefore) {
      p.moveBefore(child, null);
      return;
    }
  } catch {
    // not in the same document yet
  }
  parent.append(child);
}
