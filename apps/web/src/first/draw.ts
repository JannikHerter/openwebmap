/** Draws vector tiles on a canvas the way MapLibre draws our style: areas, lines, place names. */
import { evaluate, type Feature, propsRead } from "./expression.ts";
import { readTile, type TileFeature } from "./tile.ts";

/** Where the map looks: the centre in the world's square (0 … 1, Web Mercator). */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface FirstLayer {
  id: string;
  type: "background" | "fill" | "line" | "symbol";
  /** The layer in the tiles. */
  from?: string;
  minzoom?: number;
  filter?: unknown;
  /** The style's paint and layout, in one. */
  look: Record<string, unknown>;
}

/** Features that look the same at every zoom, as one path. */
interface Group {
  feature: Feature;
  path: Path2D;
  order: number;
}
interface Label {
  feature: Feature;
  /** in the world's square */
  x: number;
  y: number;
  text: string;
  order: number;
}
interface Tile {
  /** its corner and size in the world's square */
  x: number;
  y: number;
  size: number;
  groups: Map<FirstLayer, { extent: number; groups: Group[] }>;
  labels: Map<FirstLayer, Label[]>;
}

/** Left, top, right, bottom. */
export type Box = [number, number, number, number];

export const WORLD = (zoom: number) => 512 * 2 ** zoom;

/** `scale`: CSS pixels per unit of the path. */
function drawGroup(
  g: CanvasRenderingContext2D,
  { type, look }: FirstLayer,
  { feature, path }: Group,
  zoom: number,
  scale: number,
) {
  const at = (name: string, otherwise: unknown, z = zoom) =>
    evaluate(look[name] ?? otherwise, z, feature);
  g.globalAlpha = at(`${type}-opacity`, 1) as number;
  if (!g.globalAlpha) return;
  if (type === "fill") {
    g.fillStyle = at("fill-color", "#000") as string;
    g.fill(path);
    const outline = at("fill-outline-color", undefined);
    if (!outline) return;
    g.strokeStyle = outline as string;
    g.lineWidth = 0.5 / scale;
    g.setLineDash([]);
    return g.stroke(path);
  }
  const width = at("line-width", 1) as number;
  if (width <= 0) return;
  g.strokeStyle = at("line-color", "#000") as string;
  g.lineWidth = width / scale;
  g.lineJoin = at("line-join", "miter") as CanvasLineJoin;
  g.lineCap = at("line-cap", "butt") as CanvasLineCap;
  g.miterLimit = 2;
  // MapLibre keeps the dashes of the whole zoom level and lets them grow with the map
  const whole = Math.floor(zoom);
  const dash = ((at("line-width", 1, whole) as number) * 2 ** (zoom - whole)) / scale;
  g.setLineDash(((at("line-dasharray", []) as number[]) ?? []).map((d) => d * dash));
  g.stroke(path);
}

/** The name in the interface's language, as `text-field` has it (map/basemap/layers.ts). */
function nameOf({ props }: Feature, language: string): string {
  return String(
    props[`name:${language}`] ?? (props.script && props["name:en"]) ?? props.name ?? "",
  );
}

export class Drawing {
  readonly tiles: Tile[] = [];
  private readonly layers: FirstLayer[];
  private readonly language: string;
  private readonly font: string;

  constructor(layers: FirstLayer[], language: string, font: string) {
    this.layers = layers;
    this.language = language;
    this.font = font;
  }

  /** The colour under everything, the same at every zoom. */
  get background(): string {
    return evaluate(this.layers[0]?.look["background-color"], 0, { type: 0, props: {} }) as string;
  }

  /** Returns the tile's size in the world's square. `filterZoom`: what the style's filters see, the tile's own zoom unless it covers several. */
  add(bytes: Uint8Array, z: number, x: number, y: number, filterZoom = z): number {
    const source = readTile(bytes);
    const size = 1 / 2 ** z;
    const tile: Tile = {
      x: x * size,
      y: y * size,
      size,
      groups: new Map(),
      labels: new Map(),
    };
    for (const layer of this.layers) {
      const from = source.get(layer.from ?? "");
      if (!from) continue;
      const features = from.features.filter(
        (f) =>
          (layer.type === "fill" ? f.type === 3 : layer.type === "line" ? f.type > 1 : true) &&
          (!layer.filter || evaluate(layer.filter, filterZoom, f)),
      );
      if (layer.type === "symbol")
        tile.labels.set(layer, this.labelsOf(features, layer, tile, from.extent, filterZoom));
      else
        tile.groups.set(layer, {
          extent: from.extent,
          groups: groupsOf(features, layer, filterZoom),
        });
    }
    this.tiles.push(tile);
    return size;
  }

  private labelsOf(
    features: TileFeature[],
    layer: FirstLayer,
    tile: Tile,
    extent: number,
    zoom: number,
  ): Label[] {
    const unit = tile.size / extent;
    return features.flatMap((feature) => {
      const text = nameOf(feature, this.language);
      if (!text || feature.type !== 1) return [];
      const label: Label = {
        feature,
        x: 0,
        y: 0,
        text: layer.look["text-transform"] === "uppercase" ? text.toLocaleUpperCase() : text,
        order: Number(evaluate(layer.look["symbol-sort-key"] ?? 0, zoom, feature) ?? 0),
      };
      feature.draw({
        moveTo(x, y) {
          label.x = tile.x + x * unit;
          label.y = tile.y + y * unit;
        },
        lineTo() {},
        closePath() {},
      });
      // one behind the edge is in the next tile too
      const inside = (at: number, from: number) => at >= from && at < from + tile.size;
      return inside(label.x, tile.x) && inside(label.y, tile.y) ? label : [];
    });
  }

  /**
   * `ratio`: device pixels per CSS pixel. The canvas shows `width` × `height` around the camera.
   * Only `part` of it is drawn (device pixels).
   */
  draw(
    g: CanvasRenderingContext2D,
    camera: Camera,
    width: number,
    height: number,
    ratio: number,
    part: Box,
  ) {
    g.save();
    g.beginPath();
    g.rect(part[0], part[1], part[2] - part[0], part[3] - part[1]);
    g.clip();
    const { zoom } = camera;
    const world = WORLD(zoom);
    const left = camera.x * world - width / 2;
    const top = camera.y * world - height / 2;
    g.globalAlpha = 1;
    g.fillStyle = this.background;
    g.fillRect(part[0], part[1], part[2] - part[0], part[3] - part[1]);
    for (const tile of this.tiles) {
      const size = tile.size * world * ratio;
      const x = tile.x * world * ratio - left * ratio;
      const y = tile.y * world * ratio - top * ratio;
      // what reaches over its edges is in the next tile too. On whole pixels: no seams
      const edges = [x, y, x + size, y + size].map(Math.round) as Box;
      if (edges[0] >= part[2] || edges[1] >= part[3] || edges[2] <= part[0] || edges[3] <= part[1])
        continue;
      g.save();
      g.beginPath();
      g.rect(edges[0], edges[1], edges[2] - edges[0], edges[3] - edges[1]);
      g.clip();
      for (const [layer, { extent, groups }] of tile.groups) {
        if ((layer.minzoom ?? 0) > zoom) continue;
        const scale = size / extent;
        g.setTransform(scale, 0, 0, scale, x, y);
        for (const group of groups) drawGroup(g, layer, group, zoom, scale / ratio);
      }
      g.restore();
    }
    g.globalAlpha = 1;
    g.setLineDash([]);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.drawLabels(g, zoom, world, left, top, width, height);
    g.restore();
  }

  /** The names that fit, the most important first: MapLibre's order and its boxes. */
  private drawLabels(
    g: CanvasRenderingContext2D,
    zoom: number,
    world: number,
    left: number,
    top: number,
    width: number,
    height: number,
  ) {
    const taken: Box[] = [];
    const free = (box: Box) =>
      box[2] > 0 &&
      box[3] > 0 &&
      box[0] < width &&
      box[1] < height &&
      !taken.some((b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1]);
    g.lineJoin = "round";
    g.textBaseline = "alphabetic";
    g.textAlign = "center";
    // the last layer of the style is placed first
    for (const layer of this.layers.filter((l) => l.type === "symbol").reverse()) {
      if ((layer.minzoom ?? 0) > zoom) continue;
      const labels = this.tiles
        .flatMap((tile) => tile.labels.get(layer) ?? [])
        .sort((a, b) => a.order - b.order);
      for (const { feature, x, y, text } of labels) {
        const at = (name: string, otherwise: unknown) =>
          evaluate(layer.look[name] ?? otherwise, zoom, feature);
        const px = x * world - left;
        const py = y * world - top;
        if (px < -200 || py < -100 || px > width + 200 || py > height + 100) continue;
        const size = at("text-size", 16) as number;
        const spacing = (at("text-letter-spacing", 0) as number) * size;
        g.font = `500 ${size}px ${this.font}`;
        g.letterSpacing = `${spacing}px`;
        const lines = wrap(g, text, (at("text-max-width", 10) as number) * size);
        const wide = Math.max(...lines.map((line) => g.measureText(line).width));
        const line = size * 1.2;
        const tall = lines.length * line;
        const pad = at("text-padding", 2) as number;
        const icon = at("icon-image", "") as string;
        const dot = icon ? 24 * 0.5 * (at("icon-size", 1) as number) : 0;
        const dotBox: Box = [px - dot / 2, py - dot / 2, px + dot / 2, py + dot / 2];
        if (dot && !free(dotBox)) continue;
        const anchors = (at("text-variable-anchor", null) as string[] | null) ?? ["center"];
        // `text-radial-offset`, and how far MapLibre moves the text towards the point again (7/24)
        const away = (at("text-radial-offset", 0) as number) * size + (dot ? 3.3 : 0);
        const near = (7 / 24) * size;
        for (const anchor of anchors) {
          const cx =
            anchor === "left"
              ? px + away + wide / 2
              : anchor === "right"
                ? px - away - wide / 2
                : px;
          const cy =
            anchor === "bottom"
              ? py - away + near - tall / 2
              : anchor === "top"
                ? py + away - near + tall / 2
                : py;
          const box: Box = [
            cx - wide / 2 - pad,
            cy - tall / 2 - pad,
            cx + wide / 2 + pad,
            cy + tall / 2 + pad,
          ];
          if (!free(box)) continue;
          taken.push(box);
          if (dot) {
            taken.push(dotBox);
            drawDot(
              g,
              px,
              py,
              at("text-color", "#000") as string,
              at("text-halo-color", "#fff") as string,
              icon === "capital",
            );
          }
          g.strokeStyle = at("text-halo-color", "#fff") as string;
          g.lineWidth = 2 * (at("text-halo-width", 0) as number);
          g.fillStyle = at("text-color", "#000") as string;
          for (const paint of ["strokeText", "fillText"] as const)
            lines.forEach((words, i) => {
              g[paint](words, cx + spacing / 2, cy - tall / 2 + (i + 0.5) * line + 0.35 * size);
            });
          break;
        }
      }
    }
    g.letterSpacing = "0px";
  }
}

function drawDot(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  halo: string,
  _capital: boolean,
) {
  for (const [radius, fill] of [
    [4, halo],
    [2.7, color],
  ] as const) {
    g.fillStyle = fill;
    g.beginPath();
    g.arc(x, y, radius, 0, 7);
    g.fill();
  }
}

/** Breaks a name into lines of about the same length, at most `max` wide where it can. */
function wrap(g: CanvasRenderingContext2D, text: string, max: number): string[] {
  const total = g.measureText(text).width;
  const count = Math.max(1, Math.ceil(total / max));
  if (count === 1) return [text];
  const target = total / count;
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const longer = line ? `${line} ${word}` : word;
    if (line && lines.length < count - 1) {
      const with_ = g.measureText(longer).width;
      const without = g.measureText(line).width;
      if (Math.abs(with_ - target) > Math.abs(without - target)) {
        lines.push(line);
        line = word;
        continue;
      }
    }
    line = longer;
  }
  lines.push(line);
  return lines;
}

function groupsOf(features: TileFeature[], layer: FirstLayer, zoom: number): Group[] {
  const names = [
    ...Object.values(layer.look).reduce<Set<string>>((s, e) => propsRead(e, s), new Set()),
  ];
  const groups = new Map<string, Group>();
  for (const feature of features) {
    const key = names.map((name) => feature.props[name]).join("|");
    let group = groups.get(key);
    if (!group) {
      const order = Number(evaluate(layer.look["line-sort-key"] ?? 0, zoom, feature));
      group = { feature, path: new Path2D(), order };
      groups.set(key, group);
    }
    feature.draw(group.path);
  }
  return [...groups.values()].sort((a, b) => a.order - b.order);
}
