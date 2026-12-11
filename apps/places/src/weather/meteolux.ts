import type { WarningSeverity, WeatherWarning } from "@openwebmap/shared";
import { berlinToIso } from "../air/uba.ts";
import { type Area, areaOf, type Ring } from "./areas.ts";

/**
 * Official weather warnings ("vigilances") for Luxembourg from MeteoLux's API
 * (Administration de la navigation aérienne): `metweb/warnings` answers for a point with the
 * warnings of its region, "north", "south" or "all". Licence CC0 (stated by the API itself;
 * data.public.lu lists the same warnings as an EU high-value dataset). No key.
 *
 * The country has two warning regions. Their border is the parallel 49.8204° N: MeteoAlarm's
 * areas "Luxembourg-North" and "Luxembourg-South" (EMMA LU001/LU002, which MeteoLux feeds)
 * meet on that line. One point in each region is asked, in French (the texts' main language)
 * and in German and English.
 */
export const METEOLUX_WARNINGS_URL = "https://metapi.ana.lu/api/v1/metweb/warnings";
export const METEOLUX_SPLIT_LAT = 49.8204;
/** Clervaux and Luxembourg City: one point in each warning region. */
export const METEOLUX_POINTS: Array<{ lat: number; long: number }> = [
  { lat: 50.055, long: 6.03 },
  { lat: 49.611, long: 6.13 },
];
export const METEOLUX_LANGS = ["fr", "de", "en"] as const;
export type MeteoluxLang = (typeof METEOLUX_LANGS)[number];

/** `type`, as MeteoLux's app names them (vigilance.type.<type>.<level>). */
const GROUP: Record<number, string> = {
  2: "WIND",
  3: "RAIN",
  4: "SNOWFALL",
  5: "SLIPPERINESS",
  6: "THUNDERSTORM",
  9: "HEAT",
  10: "FROST",
};
/** `level`: 2 yellow ("potential danger"), 3 orange, 4 red; 1 is "no warning". */
const LEVEL: Record<number, WarningSeverity> = { 2: "moderate", 3: "severe", 4: "extreme" };

export interface Vigilance {
  datetimeStart?: string;
  datetimeEnd?: string;
  level?: number;
  type?: number;
  /** 0 weather, 1 floods, 2 air quality. */
  group?: number;
  region?: string;
  description?: string;
}

/** A time with or without its zone; without one it is Luxembourg's (as Berlin's) local time. */
function isoTime(s: string | undefined): string | undefined {
  if (!s) return undefined;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
  }
  return berlinToIso(s.replace("T", " "));
}

/** The part of a ring north (or south) of a parallel (Sutherland–Hodgman on one edge). */
export function clipRing(ring: Ring, lat: number, north: boolean): Ring {
  const inside = (p: [number, number]) => (north ? p[1] >= lat : p[1] < lat);
  const out: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] as [number, number];
    const b = ring[(i + 1) % ring.length] as [number, number];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) {
      const t = (lat - a[1]) / (b[1] - a[1]);
      out.push([a[0] + t * (b[0] - a[0]), lat]);
    }
  }
  return out.length >= 3 ? out : [];
}

/** The country's outline cut to a warning region. */
export function regionRings(country: Ring[], region: string): Ring[] {
  if (region === "north" || region === "south")
    return country
      .map((r) => clipRing(r, METEOLUX_SPLIT_LAT, region === "north"))
      .filter((r) => r.length);
  return region === "all" ? country : [];
}

const clean = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

/**
 * The fixture is written by hand after the API's spec: a value the tables don't know (the
 * first real warnings will tell) is logged once, not dropped without a word.
 */
const unknownSeen = new Set<string>();
function unknown(what: string, value: unknown): void {
  const k = `${what}=${String(value)}`;
  if (unknownSeen.has(k)) return;
  unknownSeen.add(k);
  console.warn(`${new Date().toISOString()} weather warnings: MeteoLux sent an unknown ${k}`);
}

/**
 * The weather warnings (not the flood and air-quality ones) of the answers in each language,
 * one area per region and warning. `country`: Luxembourg's outline (rings of lon/lat).
 */
export function parseMeteolux(
  byLang: Partial<Record<MeteoluxLang, Vigilance[]>>,
  country: Ring[],
  /** Counts the warnings left out for a value the tables don't know (for the poll's log). */
  stats: { unknown: number } = { unknown: 0 },
): Area[] {
  const region = (v: Vigilance) =>
    String(v.region ?? "")
      .trim()
      .toLowerCase();
  const key = (v: Vigilance) => `${region(v)}:${v.type}:${v.level}:${v.datetimeStart}`;
  const texts = new Map<string, Partial<Record<MeteoluxLang, string>>>();
  for (const lang of METEOLUX_LANGS)
    for (const v of byLang[lang] ?? []) {
      const text = clean(v.description, 1000);
      if (!text) continue;
      const t = texts.get(key(v)) ?? {};
      t[lang] ??= text;
      texts.set(key(v), t);
    }
  const out: Area[] = [];
  const seen = new Set<string>();
  // left out for an unknown value: counted once, not once per language
  const skipped = new Set<string>();
  const skip = (k: string) => {
    if (!skipped.has(k)) stats.unknown++;
    skipped.add(k);
  };
  for (const lang of METEOLUX_LANGS)
    for (const v of byLang[lang] ?? []) {
      const k = key(v);
      const severity = LEVEL[Number(v.level)];
      // group 0: weather; 1 floods, 2 air quality (left out). Without one: the weather's, as
      // the spec gives each a group
      const group = v.group == null ? 0 : Number(v.group);
      if (v.group == null || ![0, 1, 2].includes(group)) unknown("group", v.group);
      if (seen.has(k) || group !== 0) {
        if (!seen.has(k) && ![1, 2].includes(group)) skip(k);
        continue;
      }
      if (!severity) {
        if (Number(v.level) !== 1) {
          unknown("level", v.level);
          skip(k);
        }
        continue;
      }
      seen.add(k);
      if (!GROUP[Number(v.type)]) unknown("type", v.type);
      if (!["north", "south", "all"].includes(region(v))) {
        unknown("region", v.region);
        stats.unknown++;
      }
      const t = texts.get(k) ?? {};
      const own = t.fr ?? t.de ?? t.en;
      const ownLang: MeteoluxLang = t.fr ? "fr" : t.de ? "de" : "en";
      const warning: WeatherWarning = {
        id: `meteolux:${k}`,
        group: GROUP[Number(v.type)] ?? "OTHER",
        severity,
        headline: own ?? "",
        source: "meteolux",
        lang: ownLang,
      };
      const translations: NonNullable<WeatherWarning["translations"]> = {};
      for (const l of METEOLUX_LANGS) {
        const text = t[l];
        if (l !== ownLang && text) translations[l] = { headline: text };
      }
      if (Object.keys(translations).length) warning.translations = translations;
      const onset = isoTime(v.datetimeStart);
      if (onset) warning.onset = onset;
      const expires = isoTime(v.datetimeEnd);
      if (expires) warning.expires = expires;
      const area = areaOf(
        warning,
        regionRings(country, region(v)).map((r) => [r]),
      );
      if (area) out.push(area);
    }
  return out;
}
