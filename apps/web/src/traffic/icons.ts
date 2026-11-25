import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * Traffic icons are drawn on a canvas at runtime instead of shipping a sprite sheet.
 */

type Painter = (ctx: CanvasRenderingContext2D, s: number) => void;

const RED = "#dc2626";
const ORANGE = "#ea580c";
const AMBER = "#f59e0b";
/** Dark ink for glyphs on amber (white on amber is ~2:1 contrast) and for the outer keyline. */
const INK = "#111827";

/**
 * Filled circle with a white rim and a thin dark keyline outside it, so the marker stands
 * out on light and on dark map styles.
 */
function circle(ctx: CanvasRenderingContext2D, s: number, fill: string) {
  const u = s / 32;
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s / 2 - 1 * u, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill(); // keyline
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s / 2 - 2 * u, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill(); // white rim
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s / 2 - 4 * u, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function dots(ctx: CanvasRenderingContext2D, s: number, xs: number[], color: string) {
  ctx.fillStyle = color;
  for (const x of xs) {
    ctx.beginPath();
    ctx.arc(s * x, s / 2, s * 0.075, 0, Math.PI * 2);
    ctx.fill();
  }
}

const painters: Record<string, Painter> = {
  // red disc with a white bar — the "no entry" sign everybody knows
  "owm-closure": (ctx, s) => {
    circle(ctx, s, RED);
    ctx.fillStyle = "#fff";
    ctx.fillRect(s * 0.27, s * 0.42, s * 0.46, s * 0.16);
  },
  "owm-roadworks": (ctx, s) => {
    const u = s / 32;
    const triangle = (inset: number) => {
      ctx.beginPath();
      ctx.moveTo(s / 2, s * 0.06 + inset * 1.6);
      ctx.lineTo(s * 0.96 - inset * 1.4, s * 0.9 - inset * 0.7);
      ctx.lineTo(s * 0.04 + inset * 1.4, s * 0.9 - inset * 0.7);
      ctx.closePath();
    };
    ctx.lineJoin = "round";
    triangle(0);
    ctx.fillStyle = INK;
    ctx.fill();
    triangle(1 * u);
    ctx.fillStyle = "#fff";
    ctx.fill();
    triangle(2.6 * u);
    ctx.fillStyle = ORANGE;
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillRect(s * 0.32, s * 0.64, s * 0.36, s * 0.09);
    ctx.fillRect(s * 0.445, s * 0.4, s * 0.11, s * 0.26);
  },
  // jam: three packed dots (queue); slow: two spread dots
  "owm-jam": (ctx, s) => {
    circle(ctx, s, RED);
    dots(ctx, s, [0.32, 0.5, 0.68], "#fff");
  },
  "owm-slow": (ctx, s) => {
    circle(ctx, s, AMBER);
    dots(ctx, s, [0.28, 0.72], INK);
  },
  // accident: white diagonal cross (distinct shape, not just colour)
  "owm-accident": (ctx, s) => {
    circle(ctx, s, RED);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = s * 0.085;
    ctx.lineCap = "round";
    const a = s * 0.3;
    const b = s * 0.7;
    ctx.beginPath();
    ctx.moveTo(a, a);
    ctx.lineTo(b, b);
    ctx.moveTo(b, a);
    ctx.lineTo(a, b);
    ctx.stroke();
  },
  // other hazard: dark exclamation mark on amber
  "owm-hazard": (ctx, s) => {
    circle(ctx, s, AMBER);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(s * 0.455, s * 0.25, s * 0.09, s * 0.32, s * 0.045);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(s / 2, s * 0.69, s * 0.055, 0, Math.PI * 2);
    ctx.fill();
  },
};

/** Renders one traffic icon to a canvas (also used by the dev icon sheet). */
export function drawTrafficIcon(id: string, size: number): HTMLCanvasElement | undefined {
  const paint = painters[id];
  if (!paint) return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  paint(ctx, size);
  return canvas;
}

export const TRAFFIC_ICON_IDS = Object.keys(painters);

/**
 * Drawn once per page, not on every style swap: reading pixels back from a canvas is slow
 * (a GPU canvas stalls until the drawing is done; `willReadFrequently` keeps it on the CPU).
 */
const drawn = new Map<string, ImageData>();
const ICON_RATIO = 2;

function iconImage(id: string, paint: (ctx: CanvasRenderingContext2D, size: number) => void) {
  const cached = drawn.get(id);
  if (cached) return cached;
  const size = 24 * ICON_RATIO;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return undefined;
  paint(ctx, size);
  const image = ctx.getImageData(0, 0, size, size);
  drawn.set(id, image);
  return image;
}

export function installTrafficIcons(map: MapLibreMap): () => void {
  const addAll = () => {
    for (const [id, paint] of Object.entries(painters)) {
      if (map.hasImage(id)) continue;
      const image = iconImage(id, paint);
      if (image) map.addImage(id, image, { pixelRatio: ICON_RATIO });
    }
  };
  addAll();
  // images are dropped when the style is swapped (light/dark)
  map.on("style.load", addAll);
  return () => {
    map.off("style.load", addAll);
  };
}

export function iconForKind(kind: string): string {
  switch (kind) {
    case "closure":
      return "owm-closure";
    case "roadworks":
      return "owm-roadworks";
    case "jam":
      return "owm-jam";
    case "slow-traffic":
      return "owm-slow";
    case "accident":
      return "owm-accident";
    default:
      return "owm-hazard";
  }
}
