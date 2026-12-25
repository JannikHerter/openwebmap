import { domainToUnicode } from "node:url";
import type { Doc } from "../crawl/site.ts";
import type { Place } from "../facts.ts";

/**
 * Is this website really this place's, and this page about this branch? A tag can point to a
 * domain that someone else bought since, a chain's page speaks of forty towns, and its menu PDF
 * may be another town's. So nothing is read from a site that doesn't name the place's address or
 * phone, and nothing from a page that names other towns' addresses but not this one.
 */

export const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ae/g, "a")
    .replace(/oe/g, "o")
    .replace(/ue/g, "u");

const street = (s: string) =>
  fold(s)
    .replace(/str(asse|\.)?(?=\W|$)/g, "str")
    .replace(/[^a-z0-9]+/g, "");

/** The last digits of a phone number, without the country's and the trunk prefix. */
const phoneTail = (s: string) => s.replace(/\(0\)/g, "").replace(/\D/g, "").slice(-8);

const GENERIC = new Set(
  "restaurant cafe bar pizzeria hotel gasthaus gasthof ristorante trattoria imbiss bistro museum ulm neu eis eiscafe kebap doner haus the der die das zum zur und am im gmbh backerei".split(
    " ",
  ),
);

/** The words of a name that tell it from others. */
export const nameWords = (name: string) =>
  fold(name)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !GENERIC.has(w));

export interface Signs {
  street: boolean;
  phone: boolean;
  postcode: boolean;
  name: boolean;
}

export function signs(place: Place, text: string): Signs {
  const t = place.tags;
  const flat = street(text);
  const digits = text.replace(/\(0\)/g, "").replace(/[^\d\n]/g, "");
  const road = t["addr:street"] ? street(`${t["addr:street"]} ${t["addr:housenumber"] ?? ""}`) : "";
  const phones = [t.phone, t["contact:phone"], t.mobile, t["contact:mobile"]]
    .filter((p) => p !== undefined)
    .flatMap((p) => p.split(";"))
    .map(phoneTail)
    .filter((p) => p.length >= 6);
  const words = nameWords(t.name ?? "");
  const folded = fold(text);
  return {
    street: road.length > 5 && flat.includes(road),
    phone: phones.some((p) => digits.includes(p)),
    postcode:
      !!t["addr:postcode"] &&
      new RegExp(`\\b${t["addr:postcode"].replace(/\W/g, "")}\\b`).test(text),
    name: words.length > 0 && words.every((w) => folded.includes(w)),
  };
}

/** German, Austrian/Swiss/Belgian/Luxembourgish and Dutch postcodes in front of a town's name. */
const TOWN = /(?<![\d.,-])(\d{5}|\d{4}(?: ?[A-Z]{2})?)\s+(?=\p{Lu}\p{Ll}{2})/gu;

export function postcodes(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(TOWN)) {
    const code = (m[1] ?? "").replace(" ", "");
    // a year in front of a month or a word ("2026 Januar") is no postcode
    if (!/^(19|20)\d\d$/.test(code)) out.add(code);
  }
  return out;
}

/**
 * What is a word as well: "Essen", "Singen", where a text has it in small letters. Not in an
 * address ("hotel-biberach").
 */
export const wordsIn = (text: string) =>
  (text.match(/(?<=\p{L},? )\p{Ll}{5,}(?=[ ,.])/gu) ?? []).map(fold);

/** The towns of the addresses in a text, folded: "88400 Biberach". */
export function townsIn(text: string): string[] {
  return [...text.matchAll(/(?<![\d.,-])\d{5}\s+(\p{Lu}\p{Ll}{4,})(?![\p{L}-])/gu)].map((m) =>
    fold(m[1] ?? ""),
  );
}

/** The town around a place that has no address of its own in OSM, and the names of others. */
export interface Near {
  postcode?: string;
  city?: string;
  towns?: ReadonlySet<string>;
}

export type Trust =
  /** The site has this place's address or phone. */
  | "own"
  /** Several towns: only pages that name this place's address or town. */
  | "chain"
  /** Someone else's, or we can't tell: nothing is read. */
  | "no";

/** The site's own address is the place's name ("tokyo-ulm.de": "TO KYO Ulm Wok Kitchen"). */
function namedAfter(place: Place, docs: Doc[]): boolean {
  const name = fold(place.tags.name ?? "").replace(/[^a-z0-9]/g, "");
  return docs.some((d) => {
    const label =
      domainToUnicode(new URL(d.url).hostname)
        .replace(/^www\./, "")
        .split(".")[0] ?? "";
    const [first = ""] = fold(label).split("-");
    return first.length >= 5 && name.startsWith(first);
  });
}

export function trust(place: Place, docs: Doc[], near: Near = {}): Trust {
  const all = docs.map((d) => `${d.title}\n${d.text}\n${d.jsonLd.join("\n")}`).join("\n");
  const s = signs(place, all);
  // (many sites have the address in a picture: the name and the town have to do)
  const city = place.tags["addr:city"] ?? near.city;
  const town =
    (!!city && new RegExp(`\\b${city.replace(/[^\p{L}\d]+/gu, "\\W")}\\b`, "u").test(all)) ||
    (!!near.postcode && all.includes(near.postcode));
  const named = s.name || namedAfter(place, docs);
  if (!(s.street || s.phone || (named && (s.postcode || town)))) return "no";
  return postcodes(all).size > 6 ? "chain" : "own";
}

/** An address with its letters; one in an old encoding ("%E4") stays as it is. */
const readable = (url: string) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

/** Whether an address has the town in it ("/hotels/hotel-ulm"). */
function hasTown(address: string, city: string): boolean {
  const town = fold(city);
  return (
    town.length > 2 &&
    new RegExp(`(^|[^a-z])${town.replace(/[^a-z]+/g, "\\W?")}([^a-z]|$)`).test(fold(address))
  );
}

/**
 * The map links a page for this town ("ulm.burger.example", "hotels.example/hotel-ulm"): the site
 * has other branches, and their menus and car parks don't always say whose they are.
 */
export function isBranch(place: Place, near: Near = {}): boolean {
  const link = linkOf(place);
  const city = place.tags["addr:city"] ?? near.city;
  return !!city && URL.canParse(link) && hasTown(pageOf(link), city);
}

const linkOf = (place: Place) => place.tags.website ?? place.tags["contact:website"] ?? "";
const partsOf = (address: string) => readable(new URL(address).pathname).split("/").filter(Boolean);
/**
 * The map's link; without the end of "…/ulm/index.html", or "…/ulm/hirsch" of "Gasthof Hirsch".
 * But "…/hotel-ulm/panorama" is one of several in that hotel.
 */
function ownParts(place: Place, city: string): string[] {
  const link = linkOf(place);
  const parts = URL.canParse(link) ? partsOf(link) : [];
  const last = fold(parts.at(-1) ?? "").replace(/\.\w+$/, "");
  const named =
    last.length > 3 &&
    fold(place.tags.name ?? "").includes(last) &&
    !/^(restaurants?|bars?|cafes?|hotels?)$/.test(last) &&
    fold(parts.at(-2) ?? "") === fold(city);
  const says = named || /^(index|home|start|startseite|default)$/.test(last);
  return says && parts.length > 1 ? parts.slice(0, -1) : parts;
}
/**
 * "…/hotel-ulm/restaurants": the place is one of several in there, and "…/hotel-ulm/piano-bar" is
 * another.
 */
function isPart(place: Place, city: string): boolean {
  const parts = ownParts(place, city);
  return parts.slice(0, -1).some((p) => hasTown(p, city)) && !hasTown(parts.at(-1) ?? "", city);
}

/** "burger.example/ulm", and what is below it. */
function isOwnPage(place: Place, url: string, city: string): boolean {
  if (isPart(place, city)) return false;
  const [parts, own] = [partsOf(url), ownParts(place, city)];
  if (hasTown(pageOf(url).split("/")[0] ?? "", city) || hasTown(parts.at(-1) ?? "", city))
    return true;
  return hasTown(own.at(-1) ?? "", city) && own.every((p, i) => parts[i] === p);
}

/** An address without the site's own name: "ulm./hotels" of "ulm.hotels-ulm.example/hotels". */
function pageOf(address: string): string {
  const { hostname, pathname } = new URL(address);
  return `${hostname.split(".").slice(0, -2).join(".")}/${readable(pathname)}`;
}

/** Whether a sentence or a page's address names another town and not this place's. */
export function namesOther(place: Place, text: string, near: Near = {}): boolean {
  const own = fold(`${place.tags.name ?? ""} ${place.tags["addr:city"] ?? near.city ?? ""}`);
  // (a sentence's towns have a capital)
  const names = /[\s]/.test(text) ? (text.match(/\p{Lu}\p{L}{4,}/gu) ?? []).join(" ") : text;
  const words = fold(names).match(/[a-z]{5,}/g) ?? [];
  return (
    !hasTown(text, place.tags["addr:city"] ?? near.city ?? "") &&
    words.some((w) => near.towns?.has(w) && !own.includes(w))
  );
}

/** Whether a page of a trusted site speaks of this place. */
export function speaksOf(place: Place, doc: Doc, level: Trust, near: Near = {}): boolean {
  if (level === "no") return false;
  const text = `${doc.title}\n${doc.text}`;
  const s = signs(place, text);
  if (s.street || s.phone) return true;
  const address = readable(doc.url);
  const city = place.tags["addr:city"];
  if (city && !isPart(place, city) && hasTown(address, city)) return true;
  // (where we only guess the town, "klinik-ulm.example" may be about all there is in it)
  if (!city && near.city && isOwnPage(place, doc.url, near.city)) return true;
  if (namesOther(place, address, near)) return false;
  const own = place.tags["addr:postcode"];
  const others = [...postcodes(text)].filter((p) => p !== own);
  // another town's address, and not ours: another branch
  if (others.length && !(own && text.includes(own))) return false;
  return level === "own";
}
