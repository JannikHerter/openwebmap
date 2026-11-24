/**
 * Grows a bbox to a grid of cells about two screen tiles wide at this zoom, so nearby views
 * share one request URL (and with it the browser's and a CDN's cache).
 */
export function snapToGrid(
  bbox: [number, number, number, number],
  zoom: number,
): [number, number, number, number] {
  const cell = 720 / 2 ** Math.max(0, Math.floor(zoom));
  const down = (v: number) => Math.floor(v / cell) * cell;
  const up = (v: number) => Math.ceil(v / cell) * cell;
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return [round(down(bbox[0])), round(down(bbox[1])), round(up(bbox[2])), round(up(bbox[3]))];
}
