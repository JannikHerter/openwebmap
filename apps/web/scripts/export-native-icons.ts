/**
 * Writes the Android app's icons (apps/android/app/src/main/res/drawable/ic_*.xml) as vector
 * drawables from the same sources as the web app's: Lucide (ISC licence) and our own maneuver
 * icons (src/ui/customIcons.ts). Run after adding an icon to the list below:
 *
 *   pnpm --filter @openwebmap/web export-native-icons
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { positionIcons } from "../src/nav/positionIcons.ts";
import { custom } from "../src/ui/customIcons.ts";

/**
 * Android drawable name (without `ic_`) → Lucide icon file, or a name in customIcons.ts.
 * `solid:` in front of a Lucide name fills its outline (a saved place's star).
 */
const ICONS: Record<string, string> = {
  search: "search",
  close: "x",
  back: "arrow-left",
  directions: "route",
  car: "car",
  bike: "bike",
  walk: "footprints",
  swap: "arrow-down-up",
  refresh: "rotate-cw",
  plus: "plus",
  minus: "minus",
  locate: "locate-fixed",
  layers: "layers",
  satellite: "satellite",
  star: "star",
  star_filled: "solid:star",
  bus: "bus",
  train: "train-front",
  tram: "tram-front",
  plane: "plane",
  cable: "cable-car",
  chevron_right: "chevron-right",
  check: "check",
  drag_handle: "grip-vertical",
  tune: "sliders-horizontal",
  route: "route",
  arrow_up: "arrow-up",
  arrow_down: "arrow-down",
  mountain: "mountain",
  indoor: "door-open",
  cube: "box",
  image: "image",
  cloud: "cloud-sun",
  rain: "cloud-rain",
  wind: "wind",
  wind_down: "wind-arrow-down",
  thermometer: "thermometer",
  accessibility: "accessibility",
  home: "house",
  work: "briefcase-business",
  share: "share-2",
  phone: "phone",
  globe: "globe",
  clock: "clock",
  pin: "map-pin",
  plus_code: "grid-3x3",
  food: "utensils",
  cafe: "coffee",
  cart: "shopping-basket",
  fuel: "fuel",
  charging: "plug-zap",
  parking: "square-parking",
  pharmacy: "pill",
  drugstore: "soap-dispenser-droplet",
  bed: "bed-double",
  atm: "banknote",
  toilets: "toilet",
  post: "mailbox",
  warning: "triangle-alert",
  info: "info",
  // a place's features (place/attributes.ts) and its card's footer
  leaf: "leaf",
  sun: "sun",
  bag: "shopping-bag",
  calendar: "calendar-check",
  wifi: "wifi",
  card: "credit-card",
  edit: "pencil",
  // the route's traffic lights (RoadBreakdown.tsx)
  traffic_light: "traffic-cone",
  download: "download",
  // the reachable area and distance measuring (reach/ReachPanel.tsx, measure/MeasureTool.tsx)
  timer: "timer",
  ruler: "ruler",
  // contour lines (map/contours.ts)
  contours: "custom:contours",
  // street photos (street/StreetViewer.tsx)
  camera: "camera",
  chevron_left: "chevron-left",
  navigation: "navigation",
  north: "navigation-2",
  settings: "settings",
  history: "history",
  trash: "trash-2",
  volume: "volume-2",
  bell: "bell",
  volume_off: "volume-x",
  eye: "eye",
  eye_off: "eye-off",
  map: "map",
  traffic: "custom:traffic",
  // maneuvers (directions/maneuvers.ts)
  arrow_straight: "arrow-up",
  arrow_left: "corner-up-left",
  arrow_right: "corner-up-right",
  arrow_slight_left: "arrow-up-left",
  arrow_slight_right: "arrow-up-right",
  arrow_sharp_left: "custom:arrow-sharp-left",
  arrow_sharp_right: "custom:arrow-sharp-right",
  uturn_left: "custom:uturn-left",
  uturn_right: "custom:uturn-right",
  arrive: "flag",
  depart: "circle-dot",
  merge: "merge",
  merge_left: "custom:merge-left",
  merge_right: "custom:merge-right",
  keep_left: "custom:keep-left",
  keep_right: "custom:keep-right",
  roundabout_enter: "custom:roundabout-enter",
  roundabout_exit: "custom:roundabout-exit",
  roundabout_enter_clockwise: "custom:roundabout-enter-clockwise",
  roundabout_exit_clockwise: "custom:roundabout-exit-clockwise",
  ferry: "ship",
  // route options (directions/DirectionsPanel.tsx)
  eco: "gauge",
  chevron_down: "chevron-down",
  // the rain radar's time bar (weather/RadarLayer.tsx)
  play: "play",
  pause: "pause",
};

type Node = [tag: string, attrs: Record<string, string | number>];
interface Path {
  d: string;
  faded?: boolean;
  filled?: boolean;
  /** Filled and outlined: the outline keeps the shape as large as the unfilled icon. */
  solid?: boolean;
}

const n = (v: string | number | undefined) => Number(v ?? 0);

/** One SVG shape as path data (vector drawables only have paths). */
function toPath([tag, a]: Node): Path {
  const filled = a.fill !== undefined && a.fill !== "none";
  const out = (d: string): Path => (filled ? { d, filled } : { d });
  switch (tag) {
    case "path":
      return out(String(a.d));
    case "circle": {
      const [cx, cy, r] = [n(a.cx), n(a.cy), n(a.r)];
      return out(`M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`);
    }
    case "ellipse": {
      const [cx, cy, rx, ry] = [n(a.cx), n(a.cy), n(a.rx), n(a.ry)];
      return out(`M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`);
    }
    case "line":
      return out(`M${n(a.x1)} ${n(a.y1)}L${n(a.x2)} ${n(a.y2)}`);
    case "rect": {
      const [x, y, w, h] = [n(a.x), n(a.y), n(a.width), n(a.height)];
      const r = Math.min(n(a.rx ?? a.ry), w / 2, h / 2);
      if (!r) return out(`M${x} ${y}h${w}v${h}h${-w}z`);
      return out(
        `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
          `h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`,
      );
    }
    case "polyline":
    case "polygon": {
      const points = String(a.points)
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      let d = "";
      for (let i = 0; i + 1 < points.length; i += 2)
        d += `${i ? "L" : "M"}${points[i]} ${points[i + 1]}`;
      return out(tag === "polygon" ? `${d}z` : d);
    }
    default:
      throw new Error(`unsupported SVG element <${tag}>`);
  }
}

/**
 * SVG allows adjacent one-digit arc flags and coordinates (010 means 0 1 0).
 * Android reads them as one number. Each A/a can contain several seven-argument arcs.
 */
function expandArcFlags(d: string): string {
  const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
  return d.replace(/[Aa][\d.,+\seE-]+/g, (arc) => {
    const args: string[] = [];
    let rest = arc.slice(1).trim();
    let compact = false;
    while (rest) {
      const index = args.length % 7;
      const flag = index === 3 || index === 4;
      const value = (flag ? /^[01]/ : number).exec(rest)?.[0];
      if (!value) throw new Error(`Invalid SVG arc: ${arc}`);
      args.push(value);
      rest = rest.slice(value.length);
      // Android already splits at a minus sign. Leave those arcs as they are.
      if (flag && /^[\d.+]/.test(rest)) compact = true;
      rest = rest.replace(/^[,\s]+/, "");
    }
    if (args.length % 7 !== 0) throw new Error(`Incomplete SVG arc: ${arc}`);
    return compact ? arc.charAt(0) + args.join(" ") : arc;
  });
}

/** Black on transparent: the app tints icons (`tint`, `LocalContentColor`). */
function drawable(paths: Path[]): string {
  const body = paths
    .map((p) => {
      const d = expandArcFlags(p.d);
      const alpha = p.faded ? '\n        android:strokeAlpha="0.4"' : "";
      if (p.solid)
        return `    <path\n        android:fillColor="#FF000000"\n        android:pathData="${d}"\n        android:strokeColor="#FF000000"\n        android:strokeLineCap="round"\n        android:strokeLineJoin="round"\n        android:strokeWidth="1.75" />`;
      return p.filled
        ? `    <path\n        android:fillColor="#FF000000"\n        android:pathData="${d}" />`
        : `    <path\n        android:pathData="${d}"\n        android:strokeColor="#FF000000"\n        android:strokeLineCap="round"\n        android:strokeLineJoin="round"${alpha}\n        android:strokeWidth="1.75" />`;
    })
    .join("\n");
  return vector(body, 24);
}

function vector(body: string, size: number): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by apps/web/scripts/export-native-icons.ts: edit the list there, not this file. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${size}dp"
    android:height="${size}dp"
    android:viewportWidth="${size}"
    android:viewportHeight="${size}">
${body}
</vector>
`;
}

const lucideDir = new URL("../node_modules/lucide-react/dist/esm/icons/", import.meta.url);

/** The shapes of a Lucide icon; an icon Lucide renamed is a module that re-exports the new one. */
async function lucide(name: string): Promise<Node[]> {
  const file = new URL(`${name}.mjs`, lucideDir);
  const icon = (await import(file.href)) as { __iconData?: { node: Node[] } };
  if (icon.__iconData) return icon.__iconData.node;
  const alias = /from '\.\/([a-z0-9-]+)\.mjs'/.exec(readFileSync(file, "utf8"));
  if (!alias?.[1]) throw new Error(`no icon data in Lucide's "${name}"`);
  return lucide(alias[1]);
}

const outDir = new URL("../../android/app/src/main/res/drawable/", import.meta.url);
mkdirSync(outDir, { recursive: true });
for (const [name, source] of Object.entries(ICONS)) {
  let paths: Path[];
  if (source.startsWith("custom:")) {
    const drawn = custom[source.slice(7)];
    if (!drawn) throw new Error(`no custom icon "${source}"`);
    paths = drawn;
  } else if (source.startsWith("solid:")) {
    paths = (await lucide(source.slice(6))).map(toPath).map((path) => ({ ...path, solid: true }));
  } else {
    paths = (await lucide(source)).map(toPath);
  }
  writeFileSync(new URL(`ic_${name}.xml`, outDir), drawable(paths));
}
// Navigation markers keep their colours and white outlines on the map.
for (const [name, paths] of Object.entries(positionIcons)) {
  const body = paths
    .map(({ fill, d, outline }) => {
      const stroke = outline
        ? ` android:strokeColor="${fill}" android:strokeWidth="4" android:strokeLineJoin="round"`
        : "";
      return `    <path android:fillColor="${fill}" android:pathData="${d}"${stroke} />`;
    })
    .join("\n");
  writeFileSync(new URL(`nav_${name}.xml`, outDir), vector(body, 48));
}
console.log(
  `wrote ${Object.keys(ICONS).length} icons and ${Object.keys(positionIcons).length} navigation markers to ${outDir.pathname}`,
);
