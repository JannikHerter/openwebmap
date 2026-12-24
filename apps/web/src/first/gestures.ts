/** Moves a camera with fingers, mouse and wheel, with MapLibre's feel (its inertia and limits). */
import { type Camera, WORLD } from "./draw.ts";

const INERTIA_MS = 160;
/** MapLibre's: how much of the speed stays, px/s² and px/s. */
const [LINEARITY, DECELERATION, MAX_SPEED] = [0.3, 2500, 1400];

export interface Gestures {
  /** A finger is down, or the map still glides. */
  readonly active: boolean;
  stop(): void;
}

export function listen(
  element: HTMLElement,
  camera: Camera,
  /** Keeps the camera where there is a map, and shows it. */
  moved: () => void,
  ended: () => void,
): Gestures {
  const pointers = new Map<number, { x: number; y: number }>();
  let trail: Array<[time: number, x: number, y: number]> = [];
  let glide = 0;
  let lastTap = { time: 0, x: 0, y: 0 };
  let start = { time: 0, x: 0, y: 0, moved: false };
  const undo = new AbortController();

  const pan = (dx: number, dy: number) => {
    const world = WORLD(camera.zoom);
    camera.x -= dx / world;
    camera.y -= dy / world;
  };
  /** The point under (x, y) stays there. */
  const zoomBy = (by: number, x: number, y: number) => {
    const dx = x - element.clientWidth / 2;
    const dy = y - element.clientHeight / 2;
    pan(-dx, -dy);
    camera.zoom += by;
    pan(dx, dy);
  };
  const animate = (ms: number, step: (part: number) => void) => {
    cancelAnimationFrame(glide);
    const from = performance.now();
    const frame = () => {
      const part = Math.min(1, (performance.now() - from) / ms);
      step(1 - (1 - part) ** 3);
      moved();
      glide = part < 1 ? requestAnimationFrame(frame) : 0;
      if (!glide) ended();
    };
    glide = requestAnimationFrame(frame);
  };
  const zoomSmoothly = (by: number, x: number, y: number) => {
    let done = 0;
    animate(300, (part) => {
      zoomBy(by * (part - done), x, y);
      done = part;
    });
  };
  /** Middle of the fingers and how far apart they are. */
  const grip = () => {
    const [a, b] = [...pointers.values()];
    if (!a) return { x: 0, y: 0, apart: 0 };
    if (!b) return { ...a, apart: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  const on = <K extends keyof HTMLElementEventMap>(
    name: K,
    run: (e: HTMLElementEventMap[K]) => void,
  ) => element.addEventListener(name, run, { signal: undo.signal, passive: false });

  on("pointerdown", (e) => {
    if (e.button) return;
    cancelAnimationFrame(glide);
    glide = 0;
    try {
      element.setPointerCapture(e.pointerId);
    } catch {
      // the finger is gone already
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    trail = [];
    if (pointers.size === 1)
      start = { time: e.timeStamp, x: e.clientX, y: e.clientY, moved: false };
    else start.moved = true;
  });
  on("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    const before = grip();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const after = grip();
    if (!start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 3) return;
    if (!start.moved) {
      // what the finger moved so far was too little to be a gesture: catch up
      start.moved = true;
      before.x = start.x;
      before.y = start.y;
    }
    pan(after.x - before.x, after.y - before.y);
    if (before.apart && after.apart)
      zoomBy(Math.log2(after.apart / before.apart), after.x, after.y);
    trail.push([e.timeStamp, after.x, after.y]);
    moved();
  });
  const up = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    const recent = trail.filter(([time]) => time > e.timeStamp - INERTIA_MS);
    trail = [];
    if (pointers.size) return;
    if (!start.moved) {
      const tap = { time: e.timeStamp, x: e.clientX, y: e.clientY };
      const twice =
        tap.time - lastTap.time < 500 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 30;
      lastTap = twice ? { time: 0, x: 0, y: 0 } : tap;
      if (twice) return zoomSmoothly(1, tap.x, tap.y);
      return ended();
    }
    const [first, last] = [recent[0], recent.at(-1)];
    const seconds = first && last ? (last[0] - first[0]) / 1000 : 0;
    if (!first || !last || seconds < 0.01) return ended();
    const [dx, dy] = [last[1] - first[1], last[2] - first[2]];
    const distance = Math.hypot(dx, dy);
    const speed = Math.min(MAX_SPEED, (distance * LINEARITY) / seconds);
    const lasts = speed / (DECELERATION * LINEARITY);
    const far = (speed * lasts) / 2;
    if (far < 1) return ended();
    let done = 0;
    animate(lasts * 1000, (part) => {
      pan((dx / distance) * far * (part - done), (dy / distance) * far * (part - done));
      done = part;
    });
  };
  on("pointerup", up);
  on("pointercancel", up);
  on("wheel", (e) => {
    e.preventDefault();
    // a wheel's notch is 120 px (or 3 lines), a touchpad sends small steps
    const by = -e.deltaY * (e.deltaMode ? 40 : 1);
    zoomBy(Math.max(-1, Math.min(1, by / 450)), e.clientX, e.clientY);
    moved();
    ended();
  });

  return {
    get active() {
      return pointers.size > 0 || glide > 0;
    },
    stop() {
      cancelAnimationFrame(glide);
      undo.abort();
    },
  };
}
