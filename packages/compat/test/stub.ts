import {
  type Camera,
  type CreateEngine,
  type EngineSetup,
  type Look,
  provideEngine,
} from "../src/map/engine.ts";

/** An engine that draws nothing and writes down what it is told. */
export class StubEngine {
  static all: StubEngine[] = [];
  readonly surface: HTMLElement;
  camera: Camera;
  look: Look;
  setup: EngineSetup;
  removed = false;
  constructor(setup: EngineSetup) {
    this.setup = setup;
    this.camera = setup.camera;
    this.look = setup.look;
    this.surface = setup.host.ownerDocument.createElement("div");
    setup.host.append(this.surface);
    StubEngine.all.push(this);
    queueMicrotask(() => setup.events.onIdle());
  }
  focus() {}
  jumpTo(camera: Camera) {
    this.camera = camera;
    queueMicrotask(() => this.setup.events.onIdle());
  }
  easeTo(camera: Camera) {
    this.camera = camera;
    this.setup.events.onMove(camera);
    this.setup.events.onMoveEnd(false);
    this.setup.events.onIdle();
  }
  /** The visitor moves the map. */
  gesture(camera: Partial<Camera>) {
    this.camera = { ...this.camera, ...camera };
    this.setup.events.onDrag("start");
    this.setup.events.onMove(this.camera);
    this.setup.events.onDrag("move");
    this.setup.events.onDrag("end");
    this.setup.events.onMoveEnd(true);
    this.setup.events.onIdle();
  }
  stop() {}
  setGestures() {}
  setZoomRange() {}
  setLook(look: Look) {
    this.look = look;
  }
  setLayer() {}
  project() {
    return { x: 0, y: 0 };
  }
  unproject() {
    return { lat: 0, lng: 0 };
  }
  resize() {}
  remove() {
    this.removed = true;
  }
}

export function useStubEngine() {
  StubEngine.all = [];
  provideEngine(async () => ((setup) => new StubEngine(setup)) as CreateEngine);
}

/** A box on the page of a size (happy-dom lays nothing out). */
export function box(width = 600, height = 400): HTMLElement {
  const div = document.createElement("div");
  for (const [key, value] of [
    ["clientWidth", width],
    ["clientHeight", height],
    ["offsetWidth", width],
    ["offsetHeight", height],
  ] as const)
    Object.defineProperty(div, key, { configurable: true, value });
  div.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  document.body.append(div);
  return div;
}

/** Until the maps' engines are there and the events of this moment are out. */
export async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r));
}

type Answer = object | ((url: URL) => object);
/** Answers our services' requests by their path; returns the URLs asked. */
export function answerWith(answers: Record<string, Answer>): URL[] {
  const asked: URL[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input), "http://site.example");
    asked.push(url);
    const answer = answers[url.pathname];
    if (!answer) return new Response("", { status: 404 });
    return Response.json(
      typeof answer === "function" ? (answer as (u: URL) => object)(url) : answer,
    );
  }) as typeof fetch;
  return asked;
}
