import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { webUrl } from "./attributes.ts";
import { levelsOfPlace } from "./inside.ts";

/**
 * Small facts of a place card from its OSM tags: the floor, when somebody last checked the opening
 * hours, its pages on Instagram and Facebook. Android's core/text/CardFacts.kt is a port.
 */

/**
 * "Floor 2", "Floor 0 / 1". Nothing for the ground floor alone, where people look first (nearly
 * half of all values), nor for a place on more than three floors: that is the whole building.
 */
export function floorLabel(place: Place): string | undefined {
  const levels = levelsOfPlace(place);
  if (!levels.length || levels.length > 3 || levels.every((l) => Number(l) === 0)) return;
  return t("indoorLevelN", { n: levels.join(" / ") });
}

const RECENT_MONTHS = 12;
const OLD_MONTHS = 36;

/**
 * The month in which a mapper last compared the opening hours with the door
 * (`check_date:opening_hours`), as its first day in UTC. Only when it says something: lately, so
 * they can be trusted, or years ago, so better call first.
 */
export function hoursChecked(tags: Record<string, string>, now = new Date()): Date | undefined {
  const day = /^(\d{4})-(0[1-9]|1[0-2])(-\d\d)?$/.exec(tags["check_date:opening_hours"] ?? "");
  if (!day) return;
  const [year, month] = [Number(day[1]), Number(day[2]) - 1];
  const age = (now.getUTCFullYear() - year) * 12 + now.getUTCMonth() - month;
  if (age < 0 || (age > RECENT_MONTHS && age < OLD_MONTHS)) return;
  return new Date(Date.UTC(year, month));
}

const NETWORKS = [
  { name: "Instagram", key: "contact:instagram", host: "instagram.com" },
  { name: "Facebook", key: "contact:facebook", host: "facebook.com" },
];

export interface SocialLink {
  name: string;
  url: string;
}

/**
 * A place's pages on Instagram and Facebook, from a link or a user name ("@cafe.krone"). A link
 * to any other site is left out: the card says "Instagram" on it. So is one the website already
 * is, and what a shared link carries along (`?igsh=…`, `?fbclid=…`).
 */
export function socialLinks(tags: Record<string, string>): SocialLink[] {
  const site = pageOf(webUrl(tags.website ?? tags["contact:website"]));
  return NETWORKS.flatMap(({ name, key, host }) => {
    const value = tags[key]?.split(";")[0]?.trim() ?? "";
    // a user name may have dots, like a domain: only one with a slash or the network's name is a link
    const isLink = value.includes("/") || value.toLowerCase().endsWith(host);
    const page = isLink
      ? pageOf(/^https?:/i.test(value) ? value : `https://${value}`)
      : /^@?[\p{L}\p{N}._-]+$/u.test(value)
        ? pageOf(`https://www.${host}/${value.replace("@", "")}`)
        : undefined;
    if (!page || !`.${page.host}`.endsWith(`.${host}`) || page.path === "/") return [];
    if (site?.host === page.host && site.path === page.path) return [];
    return [{ name, url: `https://${page.host}${page.path}` }];
  });
}

/** The host without "www.", and the path with the one parameter that names a page (`profile.php?id=`). */
function pageOf(link: string | undefined): { host: string; path: string } | undefined {
  try {
    const { hostname, pathname, searchParams } = new URL(link ?? "");
    const id = pathname.endsWith(".php") && searchParams.get("id");
    return {
      host: hostname.replace(/^www\./, ""),
      path: pathname.replace(/(.)\/$/, "$1") + (id ? `?id=${encodeURIComponent(id)}` : ""),
    };
  } catch {
    return undefined;
  }
}
