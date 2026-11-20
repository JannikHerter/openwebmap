import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * Traffic icons are drawn on a canvas at runtime instead of shipping a sprite sheet.
 */

type Painter = (ctx: CanvasRenderingContext2D, s: number) => void;

const RED = "#dc2626";
const ORANGE = "#ea580c";
const AMBER = "#f59e0b";

function circle(ctx: CanvasRenderingContext2D, s: number, fill: string) {
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s / 2 - 1.5 * (s / 32), 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 2 * (s / 32);
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
}

const painters: Record<string, Painter> = {
  "owm-closure": (ctx, s) => {
    circle(ctx, s, RED);
    ctx.fillStyle = "#fff";
    ctx.fillRect(s * 0.25, s * 0.42, s * 0.5, s * 0.16);
  },
  "owm-roadworks": (ctx, s) => {
    ctx.beginPath();
    ctx.moveTo(s / 2, s * 0.08);
    ctx.lineTo(s * 0.94, s * 0.88);
    ctx.lineTo(s * 0.06, s * 0.88);
    ctx.closePath();
    ctx.fillStyle = ORANGE;
    ctx.fill();
    ctx.lineWidth = 2 * (s / 32);
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.fillRect(s * 0.3, s * 0.62, s * 0.4, s * 0.1);
    ctx.fillRect(s * 0.44, s * 0.38, s * 0.12, s * 0.26);
  },
  "owm-jam": (ctx, s) => {
    circle(ctx, s, RED);
    ctx.fillStyle = "#fff";
    for (const x of [0.3, 0.5, 0.7]) {
      ctx.beginPath();
      ctx.arc(s * x, s / 2, s * 0.07, 0, Math.PI * 2);
      ctx.fill();
    }
  },
  "owm-slow": (ctx, s) => {
    circle(ctx, s, AMBER);
    ctx.fillStyle = "#fff";
    for (const x of [0.35, 0.65]) {
      ctx.beginPath();
      ctx.arc(s * x, s / 2, s * 0.07, 0, Math.PI * 2);
      ctx.fill();
    }
  },
  "owm-accident": (ctx, s) => {
    circle(ctx, s, RED);
    ctx.fillStyle = "#fff";
    ctx.font = `bold ${s * 0.6}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", s / 2, s * 0.54);
  },
  "owm-hazard": (ctx, s) => {
    circle(ctx, s, AMBER);
    ctx.fillStyle = "#fff";
    ctx.font = `bold ${s * 0.6}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", s / 2, s * 0.54);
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

export function installTrafficIcons(map: MapLibreMap): () => void {
  const addAll = () => {
    for (const [id, paint] of Object.entries(painters)) {
      if (map.hasImage(id)) continue;
      const ratio = 2;
      const size = 24 * ratio;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      paint(ctx, size);
      map.addImage(id, ctx.getImageData(0, 0, size, size), { pixelRatio: ratio });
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
