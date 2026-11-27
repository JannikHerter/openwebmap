import type * as maplibregl from "maplibre-gl";

/** A rounded box that stretches around the label text (`icon-text-fit`). */
export function addPill(map: maplibregl.Map, id: string, color: string) {
  if (map.hasImage(id)) return;
  const ratio = 2;
  const w = 24 * ratio;
  const h = 20 * ratio;
  const r = 10 * ratio;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.fill();
  map.addImage(id, ctx.getImageData(0, 0, w, h), {
    pixelRatio: ratio,
    // the straight middle stretches, the rounded ends don't
    stretchX: [[r, w - r]],
    stretchY: [[r - 1, r + 1]],
    content: [r, 2 * ratio, w - r, h - 2 * ratio],
  });
}
