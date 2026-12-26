import type { LngLat } from "../lib/geo.ts";
import { type ImportItem, makeItem, noteFrom, number, validLngLat } from "./item.ts";

/*
 * What Google Takeout says about a place. The CSV files of "Saved" have no coordinates, only a link
 * to Google Maps. Most links carry Google's feature id, whose first half is a cell of the S2 grid
 * (s2geometry.io) near the place: measured on well-known sights it is 6 m to 3.4 km away from
 * them. So that is a hint for our search, never the place itself. Nothing here asks Google.
 */

/** So far from the place a feature id's cell can be (Neuschwanstein: 3.4 km). */
export const CELL_ERROR_M = 5000;

const NUMBER = "([+-]?\\d+(?:\\.\\d+)?)";
const EXACT = [
  new RegExp(`!3d${NUMBER}!4d${NUMBER}`),
  new RegExp(`/maps/(?:search|place)/${NUMBER},\\s*${NUMBER}(?:[/?]|$)`),
  new RegExp(`[?&](?:q|query)=${NUMBER},\\s*${NUMBER}(?:&|$)`),
];
const FEATURE = /(?:!1s|[?&]ftid=)0x([0-9a-f]{1,16}):0x([0-9a-f]{1,16})/i;

function decoded(url: string): string {
  const spaced = url.replace(/\+/g, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

/** A link to a place on Google Maps, not to a film or a web page saved on the same list. */
export function isMapsLink(url: string): boolean {
  return (
    /^https?:\/\/(?:(?:www|maps)\.)?google\.[a-z.]{2,6}\/(?:maps\b|\?(?:.*&)?(?:q|cid|ftid)=)/i.test(
      url,
    ) || /^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(url)
  );
}

interface Linked {
  lngLat?: LngLat;
  approximate?: boolean;
  cid?: string;
  name?: string;
  address?: string;
}

/** What a Google Maps link says by itself. */
export function readLink(link: string): Linked {
  const url = decoded(link);
  const feature = FEATURE.exec(url);
  const cid = feature?.[2] ? BigInt(`0x${feature[2]}`).toString() : /[?&]cid=(\d+)/.exec(url)?.[1];
  const query = /[?&](?:q|query)=([^&]*)/.exec(url)?.[1]?.trim() ?? "";
  const name = /\/maps\/place\/([^/?@]+)/.exec(url)?.[1]?.trim();
  const said: Linked = {
    ...(cid ? { cid } : {}),
    ...(name ? { name } : {}),
    ...(/[a-z]|[^\x20-\x7f]/i.test(query) ? { address: query } : {}),
  };
  for (const pattern of EXACT) {
    const [, lat, lon] = pattern.exec(url) ?? [];
    const lngLat = validLngLat(number(lon), number(lat));
    if (lngLat) return { ...said, lngLat };
  }
  const near = feature?.[1] ? cellCenter(feature[1]) : undefined;
  return near ? { ...said, lngLat: near, approximate: true } : said;
}

/** For each way the Hilbert curve can lie in a square: which quarter (i, j) it enters 1st … 4th. */
const QUARTERS = [
  [0, 1, 3, 2],
  [0, 2, 3, 1],
  [3, 2, 0, 1],
  [3, 1, 0, 2],
];
/** How it lies in that quarter: swapped (1), inverted (2), both or as before. */
const TURNS = [1, 0, 0, 3];

/**
 * The middle of an S2 cell (id in hex): 3 bits name a side of a cube around the earth, then two
 * bits each say in which quarter of the square the curve goes on.
 */
export function cellCenter(hex: string): LngLat | undefined {
  const id = BigInt(`0x${hex}`);
  const face = Number(id >> 61n);
  if (id === 0n || face > 5) return undefined;
  let lie = face & 1;
  let i = 0;
  let j = 0;
  for (let shift = 59n; shift > 0n; shift -= 2n) {
    const step = Number((id >> shift) & 3n);
    const quarter = QUARTERS[lie]?.[step] ?? 0;
    i = i * 2 + (quarter >> 1);
    j = j * 2 + (quarter & 1);
    lie ^= TURNS[step] ?? 0;
  }
  // S2 stretches the square so that its cells are of about the same size everywhere
  const onCube = (k: number) => {
    const s = (k + 0.5) / 2 ** 30;
    return s >= 0.5 ? (4 * s * s - 1) / 3 : (1 - 4 * (1 - s) ** 2) / 3;
  };
  const u = onCube(i);
  const v = onCube(j);
  const [x, y, z] = [
    [1, u, v],
    [-u, 1, v],
    [-u, -v, 1],
    [-1, -v, -u],
    [v, -1, -u],
    [v, u, -1],
  ][face] as [number, number, number];
  const degrees = 180 / Math.PI;
  return validLngLat(Math.atan2(y, x) * degrees, Math.atan2(z, Math.hypot(x, y)) * degrees);
}

/** A place from Google: what the file says about it, and what its link adds. */
export function googleItem(from: {
  link: string;
  name?: string | undefined;
  lngLat?: LngLat | undefined;
  address?: string | undefined;
  note?: string | undefined;
  list?: string | undefined;
}): ImportItem | undefined {
  const linked = readLink(from.link);
  const address = from.address || linked.address;
  const item = makeItem({
    name: from.name || linked.name || address,
    lngLat: from.lngLat ?? linked.lngLat,
    address,
    note: from.note,
    lists: [from.list],
  });
  if (!item) return undefined;
  if (!from.lngLat && linked.approximate) item.approximate = true;
  if (linked.cid) item.cid = linked.cid;
  return item;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const string = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const linkOf = (props: Json) => string(props.google_maps_url) || string(props["Google Maps URL"]);

/** Whether a GeoJSON feature is Google's: a starred place, or a review. */
export const isGoogleFeature = (props: Json) => linkOf(props) !== "";

/**
 * A starred place ("Saved Places.json"), as Takeout writes it now or did until about 2022.
 * Undefined for a review, which looks the same: reviewed is not saved.
 */
export function googleFeature(props: Json, lngLat: LngLat | undefined): ImportItem | undefined {
  if (Object.keys(props).some((k) => /^(?:five_star_rating|review_text|Star Rating)/.test(k)))
    return undefined;
  const old = object(props.Location);
  const now = object(props.location);
  const geo = object(old["Geo Coordinates"]);
  const comment = string(props.Comment);
  return googleItem({
    link: linkOf(props),
    name: string(now.name) || string(props.Title) || string(old["Business Name"]),
    lngLat: lngLat ?? validLngLat(number(String(geo.Longitude)), number(String(geo.Latitude))),
    address: string(now.address) || string(old.Address),
    note: noteFrom(/^No location information/.test(comment) ? "" : comment),
  });
}

/** (not the Polish "dom": a German's "Dom" is a cathedral) */
const HOME =
  /^(?:home|zuhause|zu hause|thuis|domicile|maison|ev|المنزل|casa|hogar|domov|hjem|hem)$/i;
const WORK =
  /^(?:work|arbeit|werk|travail|bureau|iş|العمل|lavoro|trabajo|trabalho|praca|práce|arbejde|arbete)$/i;

/** One of "My labelled places": the user's own word for an address, home and work among them. */
export function labelledItem(name: string, address: string, lngLat: LngLat | undefined) {
  const [first = "", ...rest] = address.split(",");
  return makeItem({
    name: first || name,
    lngLat,
    address: rest.join(","),
    extra: HOME.test(name)
      ? { label: "home" }
      : WORK.test(name)
        ? { label: "work" }
        : { ownLabel: name.slice(0, 40).trim() },
  });
}
