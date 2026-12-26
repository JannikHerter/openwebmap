import type { MapStyleRule } from "./styles.ts";

/** Where the map looks. Zoom as the API counts it. */
export interface Camera {
  lat: number;
  lng: number;
  zoom: number;
  heading: number;
  tilt: number;
}

export interface Gestures {
  drag: boolean;
  wheel: boolean;
  doubleClick: boolean;
  keyboard: boolean;
  /** The page scrolls unless Ctrl is held, or two fingers are used. */
  cooperative: boolean;
  rotate: boolean;
}

export type BaseMap = "roadmap" | "satellite" | "hybrid" | "terrain" | "none";

export interface Look {
  base: BaseMap;
  dark: boolean;
  styles: MapStyleRule[];
}

/** What draws the base map and takes the gestures; everything on top of it is ours (view.ts). */
export interface Engine {
  /** The element that takes the gestures: what lies on the map goes inside, so it can be dragged by it. */
  readonly surface: HTMLElement;
  /** For the arrow keys, after a click on what lies over the map. */
  focus(): void;
  jumpTo(camera: Camera): void;
  easeTo(camera: Camera, ms: number, around?: { lat: number; lng: number }): void;
  stop(): void;
  setGestures(gestures: Gestures): void;
  setZoomRange(min: number, max: number): void;
  setLook(look: Look): void;
  /** A traffic or transit overlay of the base map. */
  setLayer(layer: "traffic" | "transit" | "bicycling", on: boolean): void;
  /** Only asked while the map is turned or tilted: otherwise the view knows (projection.ts). */
  project(lat: number, lng: number): { x: number; y: number };
  unproject(x: number, y: number): { lat: number; lng: number };
  resize(): void;
  remove(): void;
}

export interface EngineEvents {
  /** The camera moved, by a gesture or an animation (not by `jumpTo`). */
  onMove(camera: Camera): void;
  onMoveEnd(byUser: boolean): void;
  onDrag(phase: "start" | "move" | "end"): void;
  onIdle(): void;
  onFail(reason: string): void;
}

export interface EngineSetup {
  /** Where tiles, fonts and symbols come from. (The engine is a bundle of its own: no shared `env`.) */
  origin: string;
  language: string;
  host: HTMLElement;
  camera: Camera;
  gestures: Gestures;
  look: Look;
  minZoom: number;
  maxZoom: number;
  /** The nearest camera the site's limits allow, for each step of a gesture. */
  allowed(camera: Camera): Camera;
  events: EngineEvents;
}

export type CreateEngine = (setup: EngineSetup) => Engine;

let load: (() => Promise<CreateEngine>) | undefined;
let loading: Promise<CreateEngine> | undefined;

/** How the engine is loaded: the build's own file (index.ts), a stub in tests. */
export function provideEngine(loader: () => Promise<CreateEngine>) {
  load = loader;
  loading = undefined;
}

export function loadEngine(): Promise<CreateEngine> {
  if (!load) return Promise.reject(new Error("no map engine"));
  loading ??= load().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
