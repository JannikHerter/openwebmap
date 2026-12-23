import type { StreetPicture } from "@openwebmap/shared";
import { allowedSource } from "./proxy.ts";
import { openLicense, stripHtml } from "./sources.ts";

/**
 * 360° pictures from Wikimedia Commons (files with {{Pano360}}), for where Panoramax has
 * none: Berlin's squares and landmarks, among them Mapillary sequences that their
 * photographers re-published under CC BY-SA. Commons knows no camera heading and no
 * sequence, so these come without a direction and without neighbours to walk to.
 */

const API = "https://commons.wikimedia.org/w/api.php";
/** Commons serves thumbnails in fixed steps; 3840 px is the largest below our 4096 texture. */
const WIDTH = 3840;
const LIMIT = 50;

interface CommonsPage {
  pageid?: number;
  title?: string;
  imageinfo?: Array<{
    width?: number;
    height?: number;
    mime?: string;
    url?: string;
    thumburl?: string;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: string }>;
  }>;
  coordinates?: Array<{ lat?: number; lon?: number; primary?: boolean | string }>;
}

/** Commons files with {{Pano360}} within `radius` metres of a point, with what we show. */
export function commonsSearchUrl(lon: number, lat: number, radius: number): string {
  const search = `hastemplate:Pano360 nearcoord:${radius}m,${lat.toFixed(5)},${lon.toFixed(5)}`;
  return (
    `${API}?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6` +
    `&gsrlimit=${LIMIT}&gsrsearch=${encodeURIComponent(search)}` +
    `&prop=imageinfo|coordinates&colimit=max&iiprop=url|size|mime|extmetadata` +
    `&iiurlwidth=${WIDTH}&iiextmetadatafilter=Artist|LicenseShortName|DateTimeOriginal`
  );
}

/** "2022-05-12…", or Commons' "Taken on 12 May 2022, 15:51:35": the day it was taken. */
function takenAt(value: string | undefined): string | undefined {
  const text = stripHtml(value)?.replace(/^Taken on\s*/i, "");
  if (!text) return undefined;
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text)?.[1];
  // a date alone is read as UTC midnight; the written-out one needs telling
  const time = Date.parse(iso ?? `${text.replace(/,.*$/, "")} UTC`);
  if (!Number.isFinite(time)) return undefined;
  const year = new Date(time).getUTCFullYear();
  return year >= 1990 && time <= Date.now() ? new Date(time).toISOString() : undefined;
}

/** An equirectangular Commons file as a street picture; undefined for anything else. */
export function parseCommonsPanorama(
  page: CommonsPage,
  imageUrl: (src: string) => string,
): StreetPicture | undefined {
  const info = page.imageinfo?.[0];
  const where = page.coordinates?.find((c) => c.primary !== undefined) ?? page.coordinates?.[0];
  const src = info?.thumburl ?? info?.url;
  if (!page.pageid || !info || !src || where?.lat === undefined || where.lon === undefined)
    return undefined;
  const { width = 0, height = 0 } = info;
  // a whole sphere is twice as wide as high; partial panoramas would look stretched
  if (height < 1000 || Math.abs(width / height - 2) > 0.02) return undefined;
  if (!/^image\/(jpeg|png|webp)$/.test(info.mime ?? "") || !allowedSource(src)) return undefined;
  const meta = info.extmetadata ?? {};
  const license = stripHtml(meta.LicenseShortName?.value);
  if (!openLicense(license)) return undefined;
  const picture: StreetPicture = {
    collection: "commons",
    id: String(page.pageid),
    lngLat: [where.lon, where.lat],
    url: imageUrl(src),
    panorama: true,
    source: "Wikimedia Commons",
    sourceUrl:
      info.descriptionurl ??
      `https://commons.wikimedia.org/wiki/${encodeURIComponent((page.title ?? "").replaceAll(" ", "_"))}`,
  };
  // the first line, as for place photos: some uploaders add reuse notes below their name
  const author = stripHtml(meta.Artist?.value?.split(/<br\s*\/?>/i)[0]);
  const date = takenAt(meta.DateTimeOriginal?.value);
  if (author) picture.author = author.slice(0, 120);
  if (license) picture.license = license;
  if (date) picture.takenAt = date;
  return picture;
}

/** 360° Commons pictures close to a point: within 30 m if there are any, else 150 m. */
export async function commonsPanoramas(
  fetchJson: (url: string) => Promise<unknown>,
  lon: number,
  lat: number,
  imageUrl: (src: string) => string,
  radii = [30, 150],
): Promise<StreetPicture[]> {
  for (const radius of radii) {
    const json = (await fetchJson(commonsSearchUrl(lon, lat, radius))) as {
      query?: { pages?: CommonsPage[] };
    };
    const pictures = (json.query?.pages ?? []).flatMap(
      (p) => parseCommonsPanorama(p, imageUrl) ?? [],
    );
    if (pictures.length) return pictures;
  }
  return [];
}
