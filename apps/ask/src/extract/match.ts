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

/** `near`: the town around a place that has no address of its own in OSM. */
export function trust(
  place: Place,
  docs: Doc[],
  near: { postcode?: string; city?: string } = {},
): Trust {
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

/** Whether a page of a trusted site speaks of this place. */
export function speaksOf(place: Place, doc: Doc, level: Trust): boolean {
  if (level === "no") return false;
  const text = `${doc.title}\n${doc.text}`;
  const s = signs(place, text);
  if (s.street || s.phone) return true;
  const city = fold(place.tags["addr:city"] ?? "");
  const address = fold(readable(doc.url));
  const inUrl =
    city.length > 2 &&
    new RegExp(`(^|[^a-z])${city.replace(/[^a-z]+/g, "\\W?")}([^a-z]|$)`).test(address);
  if (inUrl) return true;
  const own = place.tags["addr:postcode"];
  const others = [...postcodes(text)].filter((p) => p !== own);
  // another town's address, and not ours: another branch
  if (others.length && !(own && text.includes(own))) return false;
  return level === "own";
}
