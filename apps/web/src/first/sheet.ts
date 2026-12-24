/**
 * The start map's canvas: larger than the screen by ROOM on every side (gestures.ts). Drawing
 * all of it takes three times as long as the screen alone, so the screen comes first and the
 * room around it when the starting app leaves the processor alone, or when a finger needs it.
 * After a move the picture is pushed along, and only what is new gets drawn.
 */
import { type Box, type Camera, type Drawing, WORLD } from "./draw.ts";
import { ROOM } from "./gestures.ts";

/**
 * `room`, around the screen: drawn in idle time, only when a finger needs it, or at once. That is
 * for tiles: most of a tile's cost is the same for any part of it, and only those on the screen are
 * there.
 */
export function sheetOn(drawing: Drawing, screen: HTMLElement, room: "idle" | "finger" | "now") {
  const canvas = document.createElement("canvas");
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
      canvas.width / devicePixelRatio,
      canvas.height / devicePixelRatio,
      devicePixelRatio,
      part,
    );
  const visible = (): Box => {
    const edge = Math.floor(ROOM * devicePixelRatio);
    return [edge, edge, canvas.width - edge, canvas.height - edge];
  };
  /** One part per task: a tap or a key gets in between. What is on the screen comes first. */
  const next = () => {
    cancel();
    if (!missing.length || stopped) return;
    const urgent = missing.findIndex((part) => !isEmpty(overlap(part, visible())));
    if (room === "finger" && !hurried && urgent < 0) return;
    cancel = whenIdle(
      () => {
        paint(missing.splice(Math.max(urgent, 0), 1)[0] as Box);
        next();
      },
      hurried || urgent >= 0,
    );
  };
  const later = (parts: Box[]) => {
    missing.push(...parts);
    context.fillStyle = drawing.background;
    for (const [left, top, right, bottom] of parts)
      context.fillRect(left, top, right - left, bottom - top);
    next();
  };

  return {
    /** Draws around `middle`, which it moves to a whole pixel of what is drawn already. */
    draw(middle: Camera) {
      if (stopped) return;
      canvas.style.transform = "";
      const ratio = devicePixelRatio;
      const width = Math.round((screen.clientWidth + 2 * ROOM) * ratio);
      const height = Math.round((screen.clientHeight + 2 * ROOM) * ratio);
      const world = WORLD(middle.zoom) * ratio;
      if (drawn?.zoom === middle.zoom && canvas.width === width && canvas.height === height) {
        const x = Math.round((middle.x - drawn.x) * world);
        const y = Math.round((middle.y - drawn.y) * world);
        if (Math.abs(x) < width / 2 && Math.abs(y) < height / 2) {
          middle.x = drawn.x + x / world;
          middle.y = drawn.y + y / world;
          drawn = { ...middle };
          if (!x && !y) return;
          context.drawImage(canvas, -x, -y);
          const all: Box = [0, 0, width, height];
          missing = missing
            .map((b) => overlap([b[0] - x, b[1] - y, b[2] - x, b[3] - y], all))
            .filter((b) => !isEmpty(b));
          const parts: Box[] = [];
          if (x) parts.push(x > 0 ? [width - x, 0, width, height] : [0, 0, -x, height]);
          if (y) parts.push(y > 0 ? [0, height - y, width, height] : [0, 0, width, -y]);
          return later(parts);
        }
      }
      // only now: without anything on it a canvas is black
      if (!canvas.isConnected) screen.append(canvas);
      if (canvas.width !== width || canvas.height !== height)
        [canvas.width, canvas.height] = [width, height];
      drawn = { ...middle };
      missing = [];
      if (room === "now") return paint([0, 0, width, height]);
      const [left, top, right, bottom] = visible();
      paint([left, top, right, bottom]);
      later([
        [left, 0, right, top],
        [left, bottom, right, height],
        [0, 0, left, height],
        [right, 0, width, height],
      ]);
    },
    /** More of the map is there, in this part of the world's square. */
    refresh(x: number, y: number, size: number) {
      if (!drawn || stopped) return;
      const world = WORLD(drawn.zoom) * devicePixelRatio;
      const left = (x - drawn.x) * world + canvas.width / 2;
      const top = (y - drawn.y) * world + canvas.height / 2;
      // rounded as in `Drawing`: a pixel more would draw the tile beside it again
      const tile = [left, top, left + size * world, top + size * world].map(Math.round) as Box;
      const inside = overlap(tile, [0, 0, canvas.width, canvas.height]);
      if (!isEmpty(inside)) paint(inside);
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

const overlap = (a: Box, b: Box): Box => [
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1]),
  Math.min(a[2], b[2]),
  Math.min(a[3], b[3]),
];
const isEmpty = (box: Box) => box[0] >= box[2] || box[1] >= box[3];

/** Lets the app start first. Safari knows no `requestIdleCallback`. */
function whenIdle(run: () => void, now: boolean): () => void {
  if (!now && "requestIdleCallback" in window) {
    const id = requestIdleCallback(run);
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, now ? 0 : 300);
  return () => clearTimeout(id);
}
