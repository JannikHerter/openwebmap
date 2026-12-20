import type { BBox, Position } from "@openwebmap/shared";

type Node = { box: BBox } & ({ left: Node; right: Node } | { start: number; end: number });

/** Split in route order. The two halves share a vertex, but no segment. */
function build(line: Position[], start: number, end: number, padX: number, padY: number): Node {
  if (end - start <= 4) {
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (let i = start; i <= end; i++) {
      const p = line[i] as Position;
      west = Math.min(west, p[0]);
      south = Math.min(south, p[1]);
      east = Math.max(east, p[0]);
      north = Math.max(north, p[1]);
    }
    return { box: [west - padX, south - padY, east + padX, north + padY], start, end };
  }
  const mid = Math.floor((start + end) / 2);
  const left = build(line, start, mid, padX, padY);
  const right = build(line, mid, end, padX, padY);
  const a = left.box;
  const b = right.box;
  return {
    box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])],
    left,
    right,
  };
}

/**
 * Adjacent route segments usually stay close together. A tree of padded bounding boxes
 * lets a point skip whole stretches of the route. Each segment belongs to one leaf even
 * for a 5 km detour, where a grid would copy it into many cells.
 */
export class LineIndex {
  private readonly root: Node;
  private readonly line: Position[];
  private readonly withinM: number;
  private readonly kx: number;
  private readonly ky = 110_540;
  /** The line's bbox padded by `withinM`: anything outside can't be near. */
  readonly bbox: BBox;

  /** `line` needs two points or more. */
  constructor(line: Position[], withinM: number) {
    this.line = line;
    this.withinM = withinM;
    const lat0 = ((line[0]?.[1] ?? 50) * Math.PI) / 180;
    this.kx = 111_320 * Math.cos(lat0);
    this.root = build(line, 0, line.length - 1, withinM / this.kx, withinM / this.ky);
    this.bbox = this.root.box;
  }

  /** Whether `p` lies within `withinM` of the line. */
  near(p: Position): boolean {
    return this.nearLonLat(p[0], p[1]);
  }

  nearLonLat(lon: number, lat: number): boolean {
    return this.nearNode(this.root, lon, lat);
  }

  private nearNode(node: Node, lon: number, lat: number): boolean {
    const box = node.box;
    if (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3]) return false;
    if ("left" in node)
      return this.nearNode(node.left, lon, lat) || this.nearNode(node.right, lon, lat);
    for (let i = node.start; i < node.end; i++) {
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
