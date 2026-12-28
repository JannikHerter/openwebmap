import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { Look } from "../map/engine.ts";
import type { MapStyleRule } from "../map/styles.ts";

/**
 * A site's `styles` on our own map style. The API's map has other layers than ours, so this aims at
 * the same impression, not at the same picture: which kinds of things show, and in which colours.
 */

type Kind = { features: string[]; element: "geometry" | "labels" };

/** What one of our layers shows, in the API's words, from general to special. */
export function kindOf(layer: LayerSpecification): Kind {
  const id = layer.id;
  const element = layer.type === "symbol" ? "labels" : "geometry";
  const of = (...features: string[]): Kind => ({ features: ["all", ...features], element });
  if (layer.type === "background") return of("landscape", "landscape.natural");
  if (id === "earth" || id.includes("backdrop-earth")) return of("landscape", "landscape.natural");
  if (id.includes("water")) return of("water");
  if (id.includes("buildings")) return of("landscape", "landscape.man_made");
  if (id.includes("landuse_park") || id.includes("landuse_urban_green") || id.includes("golf"))
    return of("poi", "poi.park");
  if (id.includes("hospital")) return of("poi", "poi.medical");
  if (id.includes("school")) return of("poi", "poi.school");
  if (id.includes("aerodrome") || id.includes("runway") || id.includes("taxiway"))
    return of("transit", "transit.station", "transit.station.airport");
  if (id.includes("landcover") || id.includes("landuse"))
    return of("landscape", "landscape.natural");
  if (id.includes("rail") || id.includes("transit") || id.includes("ferry"))
    return of("transit", "transit.line");
  if (id.startsWith("roads") || id.includes("shield") || id.includes("roads_"))
    return id.includes("highway")
      ? of("road", "road.highway")
      : id.includes("major")
        ? of("road", "road.arterial")
        : of("road", "road.local");
  if (id.includes("pois") || id.includes("poi")) return of("poi", "poi.business");
  if (id.includes("country")) return of("administrative", "administrative.country");
  if (id.includes("region")) return of("administrative", "administrative.province");
  if (id.includes("neighbourhood") || id.includes("subplace"))
    return of("administrative", "administrative.neighborhood");
  if (id.includes("places") || id.includes("locality"))
    return of("administrative", "administrative.locality");
  if (id.includes("boundar")) return of("administrative", "administrative.province");
  return of();
}

interface Change {
  hidden?: boolean;
  color?: string;
  hue?: string;
  lightness: number;
  saturation: number;
  gamma: number;
  invert?: boolean;
  weight?: number;
}

const matches = (rule: MapStyleRule, kind: Kind) => {
  const feature = rule.featureType || "all";
  return kind.features.includes(feature);
};

/** All rules for a layer, in their order, for one part of it: `geometry.fill`, `labels.text.stroke` … */
export function changeFor(rules: MapStyleRule[], kind: Kind, part: string): Change | undefined {
  let change: Change | undefined;
  for (const rule of rules) {
    if (!rule || !matches(rule, kind)) continue;
    const element = rule.elementType || "all";
    if (element !== "all" && part !== element && !part.startsWith(`${element}.`)) continue;
    change ??= { lightness: 0, saturation: 0, gamma: 1 };
    for (const styler of rule.stylers ?? []) {
      if ("visibility" in styler)
        change.hidden =
          styler.visibility === "off" ||
          (styler.visibility === "simplified" && part.startsWith("labels.icon"));
      if (typeof styler.color === "string") {
        change.color = styler.color;
        delete change.hue;
        change.lightness = 0;
        change.saturation = 0;
      }
      if (typeof styler.hue === "string") change.hue = styler.hue;
      if (styler.lightness !== undefined) change.lightness += Number(styler.lightness) || 0;
      if (styler.saturation !== undefined) change.saturation += Number(styler.saturation) || 0;
      if (styler.gamma !== undefined) change.gamma *= Number(styler.gamma) || 1;
      if (styler.invert_lightness) change.invert = true;
      if (styler.weight !== undefined) change.weight = Number(styler.weight);
    }
  }
  return change;
}

type Hsla = [h: number, s: number, l: number, a: number];

export function parseColor(text: string): Hsla | undefined {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text)?.[1];
  let rgb: number[] | undefined;
  let a = 1;
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    rgb = [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
    if (full.length === 8) a = Number.parseInt(full.slice(6), 16) / 255;
  }
  const f = /^rgba?\(([^)]+)\)$/i
    .exec(text)?.[1]
    ?.split(/[\s,/]+/)
    .map(Number);
  if (f && f.length >= 3) {
    rgb = f.slice(0, 3);
    a = f[3] ?? 1;
  }
  const h = /^hsla?\(([^)]+)\)$/i
    .exec(text)?.[1]
    ?.split(/[\s,/]+/)
    .map(Number.parseFloat);
  if (h && h.length >= 3)
    return [h[0] as number, (h[1] as number) / 100, (h[2] as number) / 100, h[3] ?? 1];
  if (!rgb || rgb.some((v) => !Number.isFinite(v))) return undefined;
  const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l, a];
  const s = d / (1 - Math.abs(2 * l - 1));
  const hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, s, l, a];
}

const unit = (v: number) => Math.max(0, Math.min(1, v));

export function recolor(text: string, change: Change): string {
  const own = parseColor(change.color ?? text);
  if (!own) return text;
  let [h, s, l] = own;
  const a = change.color ? (parseColor(text)?.[3] ?? 1) : own[3];
  if (change.invert) l = 1 - l;
  if (change.hue) h = parseColor(change.hue)?.[0] ?? h;
  const { saturation, lightness, gamma } = change;
  s = unit(saturation < 0 ? s * (1 + saturation / 100) : s + ((1 - s) * saturation) / 100);
  l = lightness < 0 ? l * (1 + lightness / 100) : l + ((1 - l) * lightness) / 100;
  if (gamma !== 1) l = l ** (1 / gamma);
  return `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(unit(l) * 1000) / 10}%, ${a})`;
}

/** Every colour in a style value: a text, or an expression with colours in it. */
function recolorValue(value: unknown, change: Change): unknown {
  if (typeof value === "string") return parseColor(value) ? recolor(value, change) : value;
  if (Array.isArray(value)) return value.map((v) => recolorValue(v, change));
  if (value && typeof value === "object" && "stops" in value)
    return {
      ...value,
      stops: (value.stops as unknown[][]).map(([z, v]) => [z, recolorValue(v, change)]),
    };
  return value;
}

/** Which part of the API's `elementType` a paint colour is. */
const PARTS: Record<string, string> = {
  "background-color": "geometry.fill",
  "fill-color": "geometry.fill",
  "fill-outline-color": "geometry.stroke",
  "fill-extrusion-color": "geometry.fill",
  "line-color": "geometry.fill",
  "text-color": "labels.text.fill",
  "text-halo-color": "labels.text.stroke",
  "icon-color": "labels.icon",
};

export function applyRules(style: StyleSpecification, rules: MapStyleRule[]): StyleSpecification {
  if (!rules.length) return style;
  const layers = style.layers.flatMap((layer): LayerSpecification[] => {
    const kind = kindOf(layer);
    const casing = layer.type === "line" && layer.id.includes("casing");
    const parts =
      layer.type === "symbol"
        ? ["labels.text.fill", "labels.icon"]
        : [casing ? "geometry.stroke" : "geometry.fill"];
    const changes = parts.map((p) => changeFor(rules, kind, p));
    const hidden = changes.map((c) => !!c?.hidden);
    // never the ground itself: without it there is no map
    if (hidden.every(Boolean)) return layer.type === "background" ? [layer] : [];
    const next = { ...layer, paint: { ...layer.paint } } as LayerSpecification & {
      paint: Record<string, unknown>;
      layout?: Record<string, unknown>;
    };
    if (layer.type === "symbol") {
      next.layout = { ...(layer.layout as Record<string, unknown>) };
      if (hidden[0]) delete next.layout["text-field"];
      if (hidden[1]) delete next.layout["icon-image"];
    }
    for (const [key, value] of Object.entries(next.paint)) {
      const part = key === "line-color" && casing ? "geometry.stroke" : PARTS[key];
      const change = part && changeFor(rules, kind, part);
      if (change) next.paint[key] = recolorValue(value, change);
    }
    return [next];
  });
  return { ...style, layers };
}

export function restyle(style: StyleSpecification, look: Look): StyleSpecification {
  if (look.base === "none")
    // the site's own tiles are the map: only a ground under them
    return {
      version: 8,
      sources: {},
      layers: [{ id: "background", type: "background", paint: { "background-color": "#e8e6e0" } }],
    };
  return applyRules(style, look.styles);
}
