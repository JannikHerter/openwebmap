import { decodePolyline, encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import { type LngLat, parseLngLat } from "../lib/geo.ts";
import { setTripNames, tripNamesFrom } from "../lib/tripNames.ts";

/**
 * The embeddable map (`/embed`, a page of its own: embed.html, src/embed/main.ts) and the
 * snippet that puts it on another website.
 *
 * Its address takes the app's own link parameters (src/lib/url.ts), so "View larger map"
 * opens the same place or trip in the app:
 *   /embed?place=lon,lat&name=…&osm=n123&cat=…          a place with a pin
 *   /embed?dir=lon,lat;lon,lat&names=A|B&mode=auto&shape=<polyline5>   a route
 *   /embed#map=zoom/lat/lon                               just a view
 * plus two of its own, which the larger map doesn't get:
 *   shape   the route's line (encoded polyline, precision 5): drawn as it was when the
 *           snippet was made, so an embed costs no routing request per visitor
 *   theme   light | dark; left out = the visitor's colour scheme (prefers-color-scheme)
 */

export type EmbedTheme = "light" | "dark";

export interface EmbedWaypoint {
  lngLat: LngLat;
  name?: string;
}

export type EmbedContent =
  | { kind: "view" }
  | { kind: "place"; lngLat: LngLat; name?: string; approximate?: boolean }
  | { kind: "route"; waypoints: EmbedWaypoint[]; shape: LngLat[] };

export interface EmbedParams {
  content: EmbedContent;
  theme?: EmbedTheme;
  /** The query for the full app ("View larger map"): everything but the embed's own keys. */
  appQuery: string;
}

/** Parameters only the embed reads. */
const EMBED_KEYS = ["shape", "theme"];
/** Never passed on (see shareableUrl in src/lib/url.ts). */
const PRIVATE_KEYS = ["live", "simulate", "rules"];

/** A shape longer than this is cut off (a snippet's URL can't carry more anyway). */
const MAX_SHAPE_POINTS = 5000;

function decodeShape(encoded: string): LngLat[] {
  if (!encoded || !/^[?-~]+$/.test(encoded)) return [];
  const points: LngLat[] = [];
  for (const [lon, lat] of decodePolyline(encoded, 5)) {
    if (lon === undefined || lat === undefined) continue;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return [];
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return [];
    points.push([lon, lat]);
    if (points.length >= MAX_SHAPE_POINTS) break;
  }
  return points.length >= 2 ? points : [];
}

export function parseEmbed(search: string): EmbedParams {
  const params = new URLSearchParams(search);
  const themeParam = params.get("theme");
  const theme: EmbedTheme | undefined =
    themeParam === "light" || themeParam === "dark" ? themeParam : undefined;
  const app = new URLSearchParams(params);
  for (const key of [...EMBED_KEYS, ...PRIVATE_KEYS]) app.delete(key);
  const base = { appQuery: app.toString(), ...(theme ? { theme } : {}) };

  const place = parseLngLat(params.get("place") ?? "");
  if (place) {
    const name = params.get("name")?.trim();
    return {
      ...base,
      content: {
        kind: "place",
        lngLat: place,
        ...(name ? { name } : {}),
        ...(params.get("approx") === "1" ? { approximate: true } : {}),
      },
    };
  }
  const dir = params.get("dir");
  if (dir) {
    const parts = dir.split(";");
    const names = tripNamesFrom(params, parts.length);
    const waypoints = parts.flatMap((part, i): EmbedWaypoint[] => {
      const lngLat = parseLngLat(part);
      if (!lngLat) return [];
      const name = names[i]?.trim();
      return [{ lngLat, ...(name ? { name } : {}) }];
    });
    if (waypoints.length >= 2)
      return {
        ...base,
        content: { kind: "route", waypoints, shape: decodeShape(params.get("shape") ?? "") },
      };
  }
  return { ...base, content: { kind: "view" } };
}

/**
 * The route's line for the snippet's URL, at most `maxChars` long: simplified only as much as
 * that needs (a city trip stays exact to a few metres, a 600 km one to some 100 m, which a
 * map the size of an embed can't show anyway).
 */
export function encodeShape(shape: LngLat[], maxChars = 2000): string {
  // each round simplifies the last one's line (fast: a route of 10,000 points is a few
  // hundred after the first); the errors add up to less than twice the last tolerance
  let line = shape;
  for (let tolerance = 2; ; tolerance *= 2) {
    line = simplifyLine(line, tolerance) as LngLat[];
    const encoded = encodePolyline(line, 5);
    if (encoded.length <= maxChars || line.length <= 2) return encoded;
  }
}

/** The embed's address for the app link `appUrl` (a place or trip link, see shareUrl). */
export function embedUrl(
  appUrl: string,
  options: { shape?: LngLat[]; theme?: EmbedTheme | undefined } = {},
): string {
  const app = new URL(appUrl);
  const url = new URL("/embed", app.origin);
  for (const [k, v] of app.searchParams) if (!PRIVATE_KEYS.includes(k)) url.searchParams.set(k, v);
  for (const key of EMBED_KEYS) url.searchParams.delete(key);
  if (options.shape && options.shape.length >= 2)
    url.searchParams.set("shape", encodeShape(options.shape));
  if (options.theme) url.searchParams.set("theme", options.theme);
  // no place or trip: the link's view (#map=…)
  if (!url.searchParams.has("place") && !url.searchParams.has("dir")) url.hash = app.hash;
  return url.toString();
}

/** Sizes offered for the snippet, in CSS pixels. */
export const EMBED_SIZES = {
  small: { width: 400, height: 300 },
  medium: { width: 600, height: 450 },
  large: { width: 800, height: 600 },
} as const;

export type EmbedSize = keyof typeof EMBED_SIZES;

/** A custom size stays between a thumbnail and a full-HD page. */
export function clampEmbedSize(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(1920, Math.max(150, value)));
}

function escapeAttribute(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * The HTML to paste into a website. `loading="lazy"`: a map further down the page loads
 * (tiles included) only when a visitor scrolls to it. No `referrerpolicy`: the browser's
 * default sends us only the embedding site's origin (not the page), which is what lets the
 * gateway tell one very busy site's embeds apart (ADR 0016).
 */
export function embedSnippet(options: {
  src: string;
  width: number;
  height: number;
  title: string;
}): string {
  return (
    `<iframe src="${escapeAttribute(options.src)}" width="${options.width}" ` +
    `height="${options.height}" style="border:0" loading="lazy" ` +
    `title="${escapeAttribute(options.title)}"></iframe>`
  );
}

export interface EmbedView {
  center: LngLat;
  zoom: number;
}

/** `#map=zoom/lat/lon` (the app's hash, MapLibre's format); bearing and pitch are ignored. */
export function viewFromHash(hash: string): EmbedView | undefined {
  const match = /(?:^#|&)map=([^&]+)/.exec(hash);
  const [zoom, lat, lon] = (match?.[1] ?? "").split("/").map(Number);
  if (zoom === undefined || lat === undefined || lon === undefined) return undefined;
  if (![zoom, lat, lon].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return undefined;
  return { center: [lon, lat], zoom: Math.min(22, Math.max(0, zoom)) };
}

/** The same view as a hash for the app ("View larger map" opens where the visitor looks). */
export function hashOfView(view: EmbedView): string {
  return `#map=${view.zoom.toFixed(2)}/${view.center[1].toFixed(5)}/${view.center[0].toFixed(5)}`;
}

/** Directions to the place in the app, the start left for the visitor to fill in. */
export function directionsQuery(
  lngLat: LngLat,
  name: string | undefined,
  approximate = false,
): string {
  const q = new URLSearchParams();
  q.set("dir", `;${lngLat[0].toFixed(6)},${lngLat[1].toFixed(6)}`);
  if (name) setTripNames(q, ["", name]);
  if (approximate) q.set("approx", "1");
  return q.toString();
}
