import type { Position } from "@openwebmap/shared";

/**
 * "Is this near the route?" for many points against one long line: the line's segments in a
 * grid of ~1 km cells, so each point is checked against the few segments around it, not all
 * of them. Pure, unit-tested.
 */
const CELL = 0.01;

export class LineIndex {
  private readonly cells = new Map<string, number[]>();
  private readonly line: Position[];
  private readonly withinM: number;
  private readonly kx: number;
  private readonly ky = 110_540;
  /** The line's bbox padded by `withinM`: anything outside can't be near. */
  readonly bbox: [number, number, number, number];

  /** `line` needs two points or more. */
  constructor(line: Position[], withinM: number) {
    this.line = line;
    this.withinM = withinM;
    const lat0 = ((line[0]?.[1] ?? 50) * Math.PI) / 180;
    this.kx = 111_320 * Math.cos(lat0);
    const padX = withinM / this.kx;
    const padY = withinM / this.ky;
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i] as Position;
      const b = line[i + 1] as Position;
      const x0 = Math.min(a[0], b[0]) - padX;
      const x1 = Math.max(a[0], b[0]) + padX;
      const y0 = Math.min(a[1], b[1]) - padY;
      const y1 = Math.max(a[1], b[1]) + padY;
      box[0] = Math.min(box[0], x0);
      box[1] = Math.min(box[1], y0);
      box[2] = Math.max(box[2], x1);
      box[3] = Math.max(box[3], y1);
      for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++)
        for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y++) {
          const key = `${x}:${y}`;
          const list = this.cells.get(key);
          if (list) list.push(i);
          else this.cells.set(key, [i]);
        }
    }
    this.bbox = box;
  }

  /** Whether `p` lies within `withinM` of the line. */
  near(p: Position): boolean {
    return this.nearLonLat(p[0], p[1]);
  }

  nearLonLat(lon: number, lat: number): boolean {
    const segments = this.cells.get(`${Math.floor(lon / CELL)}:${Math.floor(lat / CELL)}`);
    if (!segments) return false;
    for (const i of segments) {
      const a = this.line[i] as Position;
      const b = this.line[i + 1] as Position;
      const ax = (lon - a[0]) * this.kx;
      const ay = (lat - a[1]) * this.ky;
      const dx = (b[0] - a[0]) * this.kx;
      const dy = (b[1] - a[1]) * this.ky;
      const len = dx * dx + dy * dy;
      const t = len > 0 ? Math.max(0, Math.min(1, (ax * dx + ay * dy) / len)) : 0;
      if (Math.hypot(ax - t * dx, ay - t * dy) <= this.withinM) return true;
    }
    return false;
  }
}
