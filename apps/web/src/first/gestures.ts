/**
 * Moves the start map with fingers, mouse and wheel.
 *
 * The app starts meanwhile and keeps the page's main thread busy, for up to half a second at a
 * time on a slow phone. A map moved by JavaScript would stand still for as long. So the map is
 * a sheet larger than the screen in an element that scrolls: the browser moves that by itself,
 * whatever the page does. Where the sheet is scrolled to is where the map looks. At rest it is
 * drawn anew around that place, with as much room on every side again.
 */
import { type Camera, WORLD } from "./draw.ts";

/** How far the sheet reaches past the screen, in px. */
export const ROOM = 200;
/** How far the element itself does (first.css). */
const EDGE = 10;
/** No `scrollend` in Safari before 26: a pause this long is the end. */
const REST_MS = 140;

export interface Gestures {
  /** A finger is down, or the map still glides. */
  readonly active: boolean;
  /** The screen has another size: the camera stays. */
  resized(): void;
  stop(): void;
}

export interface Sheet {
  /** The element that scrolls, larger inside by `ROOM` on every side. */
  element: HTMLElement;
  camera: Camera;
  /** Keeps a camera where there is a map. */
  limit(camera: Camera): void;
  /** Draws the sheet around this place, or up to a pixel beside it: `middle` says where. */
  draw(middle: Camera): void;
  /** Until the next `draw`: what is drawn, larger by `scale` around a point of the sheet. */
  stretch(scale: number, x: number, y: number): void;
  moved(): void;
  ended(): void;
}

export function listen({ element, camera, limit, draw, stretch, moved, ended }: Sheet): Gestures {
  /** What the sheet's middle shows. */
  const middle = { ...camera };
  /** Around where and when the sheet was drawn last. */
  let drawnZoom = camera.zoom;
  let drawnAt = 0;
  /** Where `center` has scrolled to. */
  let rested = [0, 0];
  let fingers = 0;
  let apart = 0;
  let scrolling = 0;
  let animation = 0;
  let mouse: { x: number; y: number } | undefined;
  let lastTap = { time: 0, x: 0, y: 0 };
  const undo = new AbortController();
  const active = () => fingers > 0 || !!scrolling || !!animation || !!mouse;

  const still = () => element.scrollLeft === rested[0] && element.scrollTop === rested[1];
  const read = () => {
    const world = WORLD(camera.zoom);
    camera.x = middle.x + (element.scrollLeft - ROOM) / world;
    camera.y = middle.y + (element.scrollTop - ROOM) / world;
  };
  /** Draws the sheet around where the map looks now, and puts its middle on the screen's. */
  const center = () => {
    limit(camera);
    Object.assign(middle, camera);
    drawnZoom = camera.zoom;
    drawnAt = performance.now();
    draw(middle);
    const world = WORLD(camera.zoom);
    element.scrollTo(ROOM + (camera.x - middle.x) * world, ROOM + (camera.y - middle.y) * world);
    rested = [element.scrollLeft, element.scrollTop];
  };
  const rest = () => {
    if (active()) return;
    if (!still() || camera.zoom !== drawnZoom) {
      center();
      moved();
    }
    ended();
  };

  /** The point at (x, y) on the screen stays there. */
  const zoomBy = (by: number, screenX: number, screenY: number) => {
    const [x, y] = [screenX + EDGE, screenY + EDGE];
    const dx = x - element.clientWidth / 2;
    const dy = y - element.clientHeight / 2;
    read();
    const before = WORLD(camera.zoom);
    camera.zoom += by;
    limit(camera);
    const after = WORLD(camera.zoom);
    camera.x += dx / before - dx / after;
    camera.y += dy / before - dy / after;
    // the browser goes on scrolling under two fingers: only the sheet's middle moves
    middle.x = camera.x - (element.scrollLeft - ROOM) / after;
    middle.y = camera.y - (element.scrollTop - ROOM) / after;
    middle.zoom = camera.zoom;
    if (performance.now() - drawnAt > 150) {
      drawnZoom = camera.zoom;
      drawnAt = performance.now();
      draw(middle);
      origin = undefined;
    } else {
      origin ??= { x: element.scrollLeft + x, y: element.scrollTop + y };
      stretch(2 ** (camera.zoom - drawnZoom), origin.x, origin.y);
    }
    moved();
  };
  /** Around where the sheet is being stretched. */
  let origin: { x: number; y: number } | undefined;
  const zoomSmoothly = (by: number, x: number, y: number) => {
    cancelAnimationFrame(animation);
    const from = performance.now();
    let done = 0;
    const frame = () => {
      const part = Math.min(1, (performance.now() - from) / 300);
      const eased = 1 - (1 - part) ** 3;
      zoomBy(by * (eased - done), x, y);
      done = eased;
      animation = part < 1 ? requestAnimationFrame(frame) : 0;
      if (!animation) rest();
    };
    animation = requestAnimationFrame(frame);
  };

  // `passive`: a listener the browser had to wait for would bring the busy page back into it
  const on = <K extends keyof HTMLElementEventMap>(
    name: K,
    run: (e: HTMLElementEventMap[K]) => void,
    passive = true,
  ) => element.addEventListener(name, run, { signal: undo.signal, passive });

  const onScroll = () => {
    if (!scrolling && still()) return; // `center` did it
    clearTimeout(scrolling);
    scrolling = window.setTimeout(onScrollEnd, REST_MS);
    read();
    moved();
  };
  const onScrollEnd = () => {
    clearTimeout(scrolling);
    scrolling = 0;
    rest();
  };
  on("scroll", onScroll);
  element.addEventListener("scrollend", onScrollEnd, { signal: undo.signal });

  const distance = ({ touches: [a, b] }: TouchEvent) =>
    a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  on("touchstart", (e) => {
    fingers = e.touches.length;
    apart = distance(e);
    origin = undefined;
  });
  on("touchmove", (e) => {
    const now = distance(e);
    const [a, b] = e.touches;
    if (a && b && apart && now)
      zoomBy(Math.log2(now / apart), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    apart = now;
  });
  const onTouchEnd = (e: TouchEvent) => {
    fingers = e.touches.length;
    apart = distance(e);
    if (!fingers) rest();
  };
  on("touchend", onTouchEnd);
  on("touchcancel", onTouchEnd);
  on("click", (e) => {
    const twice =
      e.timeStamp - lastTap.time < 400 && Math.hypot(e.x - lastTap.x, e.y - lastTap.y) < 30;
    lastTap = twice ? { time: 0, x: 0, y: 0 } : { time: e.timeStamp, x: e.x, y: e.y };
    if (twice) zoomSmoothly(1, e.x, e.y);
  });
  on("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button) return;
    element.setPointerCapture(e.pointerId);
    mouse = { x: e.x, y: e.y };
  });
  on("pointermove", (e) => {
    if (!mouse) return;
    element.scrollBy(mouse.x - e.x, mouse.y - e.y);
    mouse = { x: e.x, y: e.y };
  });
  const onMouseUp = () => {
    if (!mouse) return;
    mouse = undefined;
    rest();
  };
  on("pointerup", onMouseUp);
  on("pointercancel", onMouseUp);
  let wheel = 0;
  on(
    "wheel",
    (e) => {
      e.preventDefault();
      // a wheel's notch is 120 px (or 3 lines), a touchpad sends small steps
      zoomBy(Math.max(-1, Math.min(1, (-e.deltaY * (e.deltaMode ? 40 : 1)) / 450)), e.x, e.y);
      clearTimeout(wheel);
      wheel = window.setTimeout(rest, REST_MS);
    },
    false,
  );

  center();
  return {
    get active() {
      return active();
    },
    resized: center,
    stop() {
      cancelAnimationFrame(animation);
      clearTimeout(scrolling);
      clearTimeout(wheel);
      undo.abort();
    },
  };
}
