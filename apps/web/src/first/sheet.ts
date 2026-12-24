/**
 * The start map's canvas: larger than the screen by ROOM on every side (gestures.ts). Drawing
 * all of it takes three times as long as the screen alone, so the screen comes first and the
 * room around it after that, a side at a time,
 * when the starting app leaves the processor alone or a finger needs it. After a move the picture is pushed along, and
 * only what is new gets drawn.
 */
import { type Box, type Camera, type Drawing, WORLD } from "./draw.ts";
import { ROOM } from "./gestures.ts";

export function sheetOn(canvas: HTMLCanvasElement, drawing: Drawing, screen: HTMLElement) {
  const context = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D;
  let stopped = false;
  /** What is on the canvas, where it isn't in `missing`. */
  let drawn: Camera | undefined;
  let missing: Box[] = [];
  let cancel = () => {};
  /** Somebody moves the map: the room around the screen is needed now. */
  let hurried = false;

  const paint = (part: Box) =>
    drawing.draw(
      context,
      drawn as Camera,
      screen.clientWidth + 2 * ROOM,
      screen.clientHeight + 2 * ROOM,
      devicePixelRatio,
      part,
    );
  /** One part per task: a tap or a key gets in between. */
  const later = (parts: Box[]) => {
    missing = parts;
    context.fillStyle = drawing.background;
    for (const [left, top, right, bottom] of parts)
      context.fillRect(left, top, right - left, bottom - top);
    next();
  };
  const next = () => {
    cancel();
    if (!missing.length || stopped) return;
    cancel = whenIdle(() => {
      paint(missing.shift() as Box);
      next();
    }, hurried);
  };

  return {
    /** Draws around `middle`, which it moves to a whole pixel of what is drawn already. */
    draw(middle: Camera) {
      if (stopped) return;
      hurried = false;
      canvas.style.transform = "";
      const ratio = devicePixelRatio;
      const width = Math.round((screen.clientWidth + 2 * ROOM) * ratio);
      const height = Math.round((screen.clientHeight + 2 * ROOM) * ratio);
      const world = WORLD(middle.zoom) * ratio;
      if (
        drawn?.zoom === middle.zoom &&
        canvas.width === width &&
        canvas.height === height &&
        !missing.length
      ) {
        const x = Math.round((middle.x - drawn.x) * world);
        const y = Math.round((middle.y - drawn.y) * world);
        if (Math.abs(x) < width / 2 && Math.abs(y) < height / 2) {
          middle.x = drawn.x + x / world;
          middle.y = drawn.y + y / world;
          drawn = { ...middle };
          if (x || y) context.drawImage(canvas, -x, -y);
          const parts: Box[] = [];
          if (x) parts.push(x > 0 ? [width - x, 0, width, height] : [0, 0, -x, height]);
          if (y) parts.push(y > 0 ? [0, height - y, width, height] : [0, 0, width, -y]);
          return later(parts);
        }
      }
      if (canvas.width !== width || canvas.height !== height)
        [canvas.width, canvas.height] = [width, height];
      drawn = { ...middle };
      const room = Math.floor(ROOM * ratio);
      const [right, bottom] = [width - room, height - room];
      paint([room, room, right, bottom]);
      later([
        [room, 0, right, room],
        [room, bottom, right, height],
        [0, 0, room, height],
        [right, 0, width, height],
      ]);
    },
    /** Until the next `draw`: what is drawn, larger by `scale` around a point of the canvas. */
    stretch(scale: number, x: number, y: number) {
      canvas.style.transformOrigin = `${x}px ${y}px`;
      canvas.style.transform = `scale(${scale})`;
    },
    stop() {
      stopped = true;
      cancel();
    },
    hurry() {
      if (hurried) return;
      hurried = true;
      next();
    },
  };
}

/** Lets the app start first. Safari knows no `requestIdleCallback`. */
function whenIdle(run: () => void, now: boolean): () => void {
  if (!now && "requestIdleCallback" in window) {
    const id = requestIdleCallback(run);
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, now ? 0 : 300);
  return () => clearTimeout(id);
}
