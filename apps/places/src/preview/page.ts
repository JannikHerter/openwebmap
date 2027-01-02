import { streetLine, townLine } from "@openwebmap/shared/addresses";
import { IMAGE_HEIGHT, IMAGE_WIDTH, MAX_ZOOM, project } from "./map-image.ts";

/**
 * The page a messenger's link preview reads for a shared place link (`/?place=lon,lat&name=…`,
 * apps/web/src/lib/url.ts): the place's name, its address and a map image as Open Graph tags.
 * The gateway sends only link-preview fetchers here (infra/caddy/Caddyfile `@linkPreview`);
 * people get the app.
 */

export interface PlaceLink {
  lon: number;
  lat: number;
  /** As the link names it; none for a dropped pin. */
  name?: string;
  approximate?: boolean;
  /** `n123`, `w45`, `r6`. */
  osm?: string;
  /** The OSM category the app shows the place as (`railway=station`). */
  cat?: string;
  /** A place from Overture Maps: its source and id, passed on (the app checks the source). */
  ov?: string;
  ovid?: string;
}

/** Longer names are cut (the app's own names are far shorter). */
const MAX_NAME = 120;

/** The place of a link's query, or undefined when it names none. */
export function parsePlaceLink(query: URLSearchParams): PlaceLink | undefined {
  const m = /^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,2}(?:\.\d+)?)$/.exec(query.get("place") ?? "");
  if (!m) return undefined;
  const lon = Number(m[1]);
  const lat = Number(m[2]);
  if (Math.abs(lon) > 180 || Math.abs(lat) > 85) return undefined;
  const name = (query.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  const osm = /^[nwr]\d{1,12}$/.exec(query.get("osm") ?? "")?.[0];
  const cat = /^[a-z0-9_:]{1,40}=[a-z0-9_;:-]{1,40}$/i.exec(query.get("cat") ?? "")?.[0];
  // (an OSM id wins, as in the app)
  const ov = osm ? undefined : /^[A-Za-z][\w-]{0,31}$/.exec(query.get("ov") ?? "")?.[0];
  const ovid = ov ? /^[\w-]{1,64}$/.exec(query.get("ovid") ?? "")?.[0] : undefined;
  return {
    lon,
    lat,
    ...(name ? { name } : {}),
    ...(query.get("approx") === "1" ? { approximate: true } : {}),
    ...(osm ? { osm } : {}),
    ...(cat ? { cat } : {}),
    ...(ov ? { ov } : {}),
    ...(ovid ? { ovid } : {}),
  };
}

/** What the geocoder's /reverse says about the spot (Photon's properties, the ones we use). */
export interface Address {
  name?: string;
  street?: string;
  housenumber?: string;
  postcode?: string;
  city?: string;
  country?: string;
  countrycode?: string;
  osm_type?: string;
  osm_id?: number;
  /** [west, north, east, south] */
  extent?: [number, number, number, number];
}

/** "Schützenstraße 4, 88212 Ravensburg, Germany", from what the address has, in its country's order. */
export function addressLine(a: Address): string {
  const street = streetLine(a.countrycode, a.street, a.housenumber);
  const town = townLine(a.countrycode, a.postcode, a.city);
  return [street, town, a.country].filter(Boolean).join(", ");
}

/** Whether the geocoder's answer is the linked place itself (same OSM object). */
export function isSamePlace(link: PlaceLink, a: Address): boolean {
  return (
    !!link.osm &&
    !!a.osm_type &&
    a.osm_id !== undefined &&
    link.osm === `${a.osm_type.toLowerCase()}${a.osm_id}`
  );
}

/**
 * The zoom that shows the place's extent (when the geocoder knows the place itself) with room
 * around it; 16 for a point.
 */
export function previewZoom(link: PlaceLink, a: Address | undefined): number {
  if (!a?.extent || !isSamePlace(link, a)) return 16;
  const [w, n, e, s] = a.extent;
  const [x0, y0] = project(w, n);
  const [x1, y1] = project(e, s);
  // at zoom z one zoom-0 pixel is 2^z CSS px, 2^(z+1) image px; the place fills at most
  // half the image
  const fit = Math.min(
    (IMAGE_WIDTH * 0.5) / Math.max(1e-9, Math.abs(x1 - x0)),
    (IMAGE_HEIGHT * 0.5) / Math.max(1e-9, Math.abs(y1 - y0)),
  );
  const z = Math.log2(fit) - 1;
  return Math.round(Math.max(13, Math.min(MAX_ZOOM - 1, z)) * 2) / 2;
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

/** The link's own query again, in the app's order (place, name, approx, osm, ov, ovid, cat). */
export function appQuery(link: PlaceLink): string {
  const q = new URLSearchParams({ place: `${link.lon.toFixed(6)},${link.lat.toFixed(6)}` });
  if (link.name) q.set("name", link.name);
  if (link.approximate) q.set("approx", "1");
  if (link.osm) q.set("osm", link.osm);
  if (link.ov) q.set("ov", link.ov);
  if (link.ovid) q.set("ovid", link.ovid);
  if (link.cat) q.set("cat", link.cat);
  // the app writes the comma as it is
  return q.toString().replaceAll("%2C", ",");
}

/** The image's query: what the map shows (rounded, so that one place's previews share it). */
export function imageQuery(link: PlaceLink, zoom: number): string {
  const q = new URLSearchParams({
    lon: link.lon.toFixed(6),
    lat: link.lat.toFixed(6),
    z: String(zoom),
  });
  if (link.name) q.set("name", link.name);
  return q.toString();
}

/**
 * The page: Open Graph and Twitter tags (absolute URLs, as the fetchers need them), and the
 * same as text for those that read the body.
 */
export function previewPage(opts: {
  link: PlaceLink;
  address: Address | undefined;
  zoom: number;
  /** `https://openwebmap.org` */
  origin: string;
  /** Where the gateway serves this service (`/api/places`). */
  prefix: string;
}): string {
  const { link, address, origin } = opts;
  const coords = `${link.lat.toFixed(5)}, ${link.lon.toFixed(5)}`;
  // the house number only of the place itself: the nearest object's may be a neighbour's
  const line = link.approximate
    ? "Approximate position"
    : address
      ? addressLine(isSamePlace(link, address) ? address : { ...address, housenumber: undefined })
      : "";
  const title = link.name ?? (line || coords);
  const description = link.name ? line || coords : line ? coords : "";
  const url = `${origin}/?${appQuery(link)}`;
  const image = `${origin}${opts.prefix}/v1/preview/map.png?${imageQuery(link, opts.zoom)}`;
  const meta = (attr: "property" | "name", key: string, value: string) =>
    `<meta ${attr}="${key}" content="${escapeHtml(value)}">`;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} – OpenWebMap</title>
${description ? meta("name", "description", description) : ""}
${meta("property", "og:type", "website")}
${meta("property", "og:site_name", "OpenWebMap")}
${meta("property", "og:title", title)}
${description ? meta("property", "og:description", description) : ""}
${meta("property", "og:url", url)}
${meta("property", "og:image", image)}
${meta("property", "og:image:type", "image/png")}
${meta("property", "og:image:width", String(IMAGE_WIDTH))}
${meta("property", "og:image:height", String(IMAGE_HEIGHT))}
${meta("property", "og:image:alt", `Map: ${title}`)}
${meta("name", "twitter:card", "summary_large_image")}
<link rel="canonical" href="${escapeHtml(url)}">
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${description ? `<p>${escapeHtml(description)}</p>` : ""}
<p><a href="${escapeHtml(url)}">Open in OpenWebMap</a></p>
</body>
</html>
`;
}
