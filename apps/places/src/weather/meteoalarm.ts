import type { WarningSeverity, WeatherWarning } from "@openwebmap/shared";
import { childrenOf, parseXml, textOf, type XmlNode } from "@openwebmap/shared/xml";
import { type Feed, meteoalarmFeed } from "../feeds.ts";
import { readCapped } from "../proxy.ts";
import { seaCode, seaRegion } from "./dhmz.ts";
import type { MapFeed } from "./map.ts";
import { type CodeAreas, loadCodeAreas } from "./meteoalarm-areas.ts";
import { byType, isCoast, type OsmAreas, type Placed } from "./osm-areas.ts";
import { type Shape, shapeOf } from "./shapes.ts";

/**
 * Official weather warnings of Europe's national services from MeteoAlarm (EUMETNET): an Atom
 * feed per country names the warnings in force, each a CAP 1.2 file. Licence: "terms
 * equivalent to CC BY 4.0" with conditions the apps keep (service, time of issue, link and
 * disclaimer; docs/data-sources/weather.md#meteoalarm). Texts are untrusted (shown as text).
 */

const FEEDS = "https://feeds.meteoalarm.org";

interface Member {
  slug: string;
  /**
   * The service as MeteoAlarm lists it (its "Our Warning Providers"); a CAP file's own sender
   * may be a forecaster's name. Undefined where a country has several: the file's sender then.
   */
  service?: string;
}

/** MeteoAlarm's feeds by country. Liechtenstein's warnings are in MeteoSwiss's. */
export const METEOALARM_MEMBERS: Record<string, Member> = {
  ad: { slug: "andorra", service: "Servei Meteorològic Nacional" },
  at: { slug: "austria", service: "GeoSphere Austria" },
  ba: { slug: "bosnia-herzegovina" },
  be: { slug: "belgium", service: "IRM/KMI" },
  bg: { slug: "bulgaria", service: "NIMH" },
  ch: { slug: "switzerland", service: "MeteoSwiss" },
  cy: { slug: "cyprus", service: "Cyprus Department of Meteorology" },
  cz: { slug: "czechia", service: "Czech Hydrometeorological Institute (CHMI)" },
  de: { slug: "germany", service: "Deutscher Wetterdienst" },
  dk: { slug: "denmark", service: "Danmarks Meteorologiske Institut (DMI)" },
  ee: { slug: "estonia", service: "Estonian Environment Agency" },
  es: { slug: "spain", service: "Agencia Estatal de Meteorología (AEMET)" },
  fi: { slug: "finland", service: "Finnish Meteorological Institute (FMI)" },
  fr: { slug: "france", service: "Météo-France" },
  gb: { slug: "united-kingdom" },
  gr: { slug: "greece", service: "Hellenic National Meteorological Service (HNMS)" },
  hr: { slug: "croatia", service: "Državni hidrometeorološki zavod (DHMZ)" },
  hu: { slug: "hungary", service: "HungaroMet" },
  ie: { slug: "ireland", service: "Met Éireann" },
  is: { slug: "iceland", service: "Icelandic Meteorological Office" },
  it: { slug: "italy", service: "Servizio Meteorologico dell’Aeronautica Militare" },
  li: { slug: "switzerland", service: "MeteoSwiss" },
  lt: { slug: "lithuania", service: "Lietuvos hidrometeorologijos tarnyba (LHMT)" },
  lu: { slug: "luxembourg", service: "MeteoLux" },
  lv: { slug: "latvia", service: "Latvijas Vides, ģeoloģijas un meteoroloģijas centrs (LVĢMC)" },
  md: { slug: "moldova", service: "Autoritatea de Meteorologie și Monitoring de Mediu" },
  me: { slug: "montenegro", service: "Zavod za hidrometeorologiju i seizmologiju" },
  mk: {
    slug: "republic-of-north-macedonia",
    service: "Hydrometeorological Service of Republic of North Macedonia",
  },
  mt: { slug: "malta", service: "Malta Meteorological Office" },
  nl: { slug: "netherlands", service: "KNMI" },
  no: { slug: "norway" },
  pl: { slug: "poland", service: "IMGW-PIB" },
  pt: { slug: "portugal", service: "Instituto Português do Mar e da Atmosfera (IPMA)" },
  ro: { slug: "romania", service: "Administrația Națională de Meteorologie" },
  rs: { slug: "serbia", service: "Republički hidrometeorološki zavod Srbije" },
  se: { slug: "sweden", service: "SMHI" },
  si: { slug: "slovenia", service: "Agencija Republike Slovenije za okolje (ARSO)" },
  sk: { slug: "slovakia", service: "Slovenský hydrometeorologický ústav (SHMÚ)" },
  ua: { slug: "ukraine", service: "Ukrainian Hydrometeorological Center" },
};

/** Countries whose own service we ask directly (dwd.ts): their answers stay as they are. */
export const OWN_FEEDS = ["de", "nl", "at", "lu", "es", "fi"];

/** The feeds to poll for the region's countries, each once. */
export function membersOf(countries: readonly string[]): Member[] {
  const bySlug = new Map<string, Member>();
  for (const code of countries) {
    const member = METEOALARM_MEMBERS[code];
    if (member && !OWN_FEEDS.includes(code)) bySlug.set(member.slug, member);
  }
  return [...bySlug.values()];
}

/** MeteoAlarm's awareness levels 2 yellow, 3 orange, 4 red; 1 (green) ends a warning early. */
const LEVELS: Record<string, WarningSeverity> = { 2: "moderate", 3: "severe", 4: "extreme" };

/** MeteoAlarm's awareness types (CAP profile v2.0, 2.2.17). */
const TYPES: Record<string, string> = {
  1: "WIND",
  2: "SNOW_ICE",
  3: "THUNDERSTORM",
  4: "FOG",
  5: "HEAT",
  6: "FROST",
  7: "COASTAL",
  8: "FIRE",
  9: "AVALANCHE",
  10: "RAIN",
  12: "FLOOD",
  13: "FLOOD",
  14: "MARINE",
  15: "DROUGHT",
};

/** The apps' languages: a warning keeps its own language and these. */
const KEPT_LANGS = ["en", "de", "nl", "fr", "tr", "ar"];

/** A warning file named by a country's feed. */
export interface FeedEntry {
  url: string;
  expires: number;
  /** Severe and extreme ones are fetched first. */
  urgent: boolean;
  polygon: boolean;
  /** "EMMA_ID:BE001", where the area is only a code. */
  codes: string[];
  /** All its areas are the sea or the coast (`isCoast`), by their names in the feed. */
  coast: boolean;
  replacement?: boolean;
}

/**
 * A copy of what is kept from a file. V8 makes a substring a view of the string it was cut
 * from, so a stored URL would keep its whole feed (megabytes) in memory, an identifier its
 * whole file (measured: 50 KB a warning instead of 3).
 */
const kept = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const codesOf = (node: XmlNode) =>
  childrenOf(node, "geocode").map((g) => `${textOf(g, "valueName")}:${textOf(g, "value")}`);

/** A country's Atom feed: one entry per warning file (the feed has one per area). */
export function parseFeed(xml: string): FeedEntry[] {
  const feed = childrenOf(parseXml(xml), "feed")[0];
  if (!feed) throw new Error("no Atom feed");
  const byUrl = new Map<string, FeedEntry>();
  for (const e of childrenOf(feed, "entry")) {
    const url = childrenOf(e, "link").find((l) => l.attrs.type === "application/cap+xml")?.attrs
      .href;
    // only MeteoAlarm's own files: the feed can't send us elsewhere
    if (!url?.startsWith(`${FEEDS}/api/v1/warnings/`)) continue;
    const entry = byUrl.get(url) ?? {
      url: kept(url),
      expires: 0,
      urgent: false,
      polygon: false,
      codes: [],
      coast: true,
    };
    const expires = Date.parse(textOf(e, "expires") ?? "");
    entry.expires = Math.max(entry.expires, Number.isNaN(expires) ? Infinity : expires);
    if (/^(Update|Cancel)$/.test(textOf(e, "message_type") ?? "")) entry.replacement = true;
    entry.urgent ||= /^(Severe|Extreme)$/.test(textOf(e, "severity") ?? "");
    entry.polygon ||= childrenOf(e, "polygon").length > 0;
    const codes = codesOf(e);
    entry.codes.push(...codes);
    entry.coast &&= isCoast(codes, textOf(e, "areaDesc") ?? "");
    byUrl.set(url, entry);
  }
  return [...byUrl.values()];
}

/** "46.8,10.1 47.3,9.9 …" (CAP: latitude first) as a flat lon/lat ring. */
export function parsePolygon(text: string): Float32Array | undefined {
  const pairs = text.trim().split(/\s+/);
  if (pairs.length < 4) return undefined;
  const ring = new Float32Array(pairs.length * 2);
  for (const [i, pair] of pairs.entries()) {
    const [lat, lon, extra] = pair.split(",");
    const x = Number(lon || Number.NaN);
    const y = Number(lat || Number.NaN);
    if (extra !== undefined || !(Math.abs(x) <= 180) || !(Math.abs(y) <= 90)) return undefined;
    ring[2 * i] = x;
    ring[2 * i + 1] = y;
  }
  return ring;
}

/** A warning with the areas it holds for. */
export interface Warned {
  warning: WeatherWarning;
  /** undefined: until the feed drops it. */
  expires?: number;
  shapes: Shape[];
  /**
   * At least one of its areas is EUMETNET's outline of a code: never passed on
   * (meteoalarm-areas.ts). OSM's outlines may be (osm-areas.ts).
   */
  coded?: boolean;
}

export interface Alert {
  identifier: string;
  /** Identifiers of the warnings this one replaces or ends. */
  replaces: string[];
  warnings: Warned[];
  /**
   * When the areas end that couldn't be placed (a code without its outline, a broken polygon):
   * one time (ms) for each, Infinity for one without an end.
   */
  unplaced: number[];
  /** The same for those that are the sea or the coast (`isCoast`): nothing on land is missing. */
  coast: number[];
}

/** Where the outlines of area codes come from. */
export interface Outlines {
  /** Administrative areas from OpenStreetMap, in the repository. */
  osm?: OsmAreas | undefined;
  /** EUMETNET's, only with its permission. */
  eumetnet?: CodeAreas | undefined;
}

const iso = (time: string | undefined) => {
  const ms = Date.parse(time ?? "");
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
};

/** EUMETNET's outlines of an area's codes. */
function fromEumetnet(ids: string[], codes: CodeAreas): Placed {
  let best: Placed = { shapes: [], missing: Math.max(1, ids.length) };
  for (const list of byType(ids)) {
    const shapes = list.map((id) => codes.get(id)).filter((s) => s !== undefined);
    const missing = list.length - shapes.length;
    if (missing < best.missing) best = { shapes, missing };
  }
  return best;
}

/** More codes than this in one `<area>` are no list of areas: it counts as one without an outline. */
const MAX_CODES = 1_000;
/** The most of a warning's area names an answer has; the longest list seen has 435 characters. */
const MAX_NAMES = 1_000;

/** Names as a list, which ends after a whole one when it is too long. */
export function listNames(names: Iterable<string>): string {
  const all = [...new Set(names)].join(", ");
  if (all.length <= MAX_NAMES) return all;
  const end = all.lastIndexOf(", ", MAX_NAMES);
  return end > 0 ? `${all.slice(0, end)}, …` : `${all.slice(0, MAX_NAMES)}…`;
}

/** An info block's areas: polygons, or (a file may ask for them) the outlines of its codes. */
function placed(info: XmlNode, { osm, eumetnet }: Outlines, usePolygon: boolean) {
  const parts: Shape[][] = [];
  const key: string[] = [];
  /** The areas named by codes, in the service's words. */
  const names: string[] = [];
  /** Polygons read so far: a file may repeat them. */
  const read = new Set<string>();
  let unplaced = 0;
  /** How many of them are the sea or the coast. */
  let coast = 0;
  let coded = false;
  let osmUsed = false;
  const dhmz = new Set<Shape>();
  const areas = childrenOf(info, "area");
  // (a file gone wrong: it warns, but doesn't say where)
  if (!areas.length) unplaced++;
  for (const area of areas) {
    const texts = [...new Set(childrenOf(area, "polygon").map((p) => p.text.trim()))];
    const ids = codesOf(area);
    if (texts.length && (usePolygon || !ids.length)) {
      const same = texts.join(" ");
      if (read.has(same)) continue;
      read.add(same);
      key.push(same);
      const rings = texts.map(parsePolygon).filter((r) => r !== undefined);
      if (rings.length < texts.length) unplaced++;
      if (rings.length) parts.push([shapeOf(rings.map((r) => [r]))]);
      continue;
    }
    // (a feed gone wrong: the longest list seen has 30)
    if (ids.length > MAX_CODES) {
      key.push(`${ids.length} codes`);
      unplaced++;
      continue;
    }
    key.push(ids.join());
    const name = textOf(area, "areaDesc") ?? "";
    const marine = seaRegion(ids, name);
    if (marine) {
      dhmz.add(marine);
      continue;
    }
    if (name) names.push(name);
    let found = osm?.place(ids, name) ?? { shapes: [], missing: 1 };
    let own = true;
    if (found.missing && eumetnet) {
      const theirs = fromEumetnet(ids, eumetnet);
      if (theirs.shapes.length && theirs.missing < found.missing) {
        found = theirs;
        own = false;
      }
    }
    if (found.missing) unplaced++;
    if (!found.shapes.length && isCoast(ids, name)) coast++;
    if (!found.shapes.length) continue;
    parts.push(found.shapes);
    if (own) osmUsed = true;
    else coded = true;
  }
  const [only] = parts;
  return {
    // (OSM's outlines are shared by all warnings for an area, and a file may repeat one)
    shapes: parts.length === 1 && only ? only : [...new Set(parts.flat())],
    key: key.join(" "),
    dhmz,
    osmArea: osmUsed ? listNames(names) : undefined,
    unplaced,
    coast,
    coded,
  };
}

/**
 * A CAP file's warnings: one per level, type, time and area, with the texts of the info blocks
 * that say the same in other languages. Files that aren't a public warning in force (a test,
 * a cancellation) and green ones have none, but still say what they replace.
 */
export function parseCap(
  xml: string,
  id: string,
  service: string | undefined,
  outlines: Outlines = {},
): Alert {
  const alert = childrenOf(parseXml(xml), "alert")[0];
  if (!alert) throw new Error("no CAP alert");
  return readCap(alert, id, service, outlines);
}

/** AEMET and FMI supply CAP severity and event codes instead of awareness parameters. */
export interface DirectCap {
  source: "aemet" | "fmi";
  classify: (info: XmlNode) => { severity: WarningSeverity; group: string } | undefined;
}

export function readCap(
  alert: XmlNode,
  id: string,
  service: string | undefined,
  outlines: Outlines,
  direct?: DirectCap,
): Alert {
  const out: Alert = {
    identifier: kept(textOf(alert, "identifier") ?? ""),
    replaces: [],
    warnings: [],
    unplaced: [],
    coast: [],
  };
  const issued = iso(textOf(alert, "sent"));
  const type = textOf(alert, "msgType");
  if (
    textOf(alert, "status") !== "Actual" ||
    !issued ||
    (textOf(alert, "scope") ?? "Public") !== "Public"
  )
    return out;
  if (type === "Update" || type === "Cancel") {
    // "sender,identifier,sent …", in some files with spaces after the commas.
    const refs = (textOf(alert, "references") ?? "").replace(/,\s+/g, ",").split(/\s+/);
    out.replaces = kept(
      refs.flatMap((ref) => {
        const [sender, identifier, sent] = ref.split(",");
        return sender && identifier && iso(sent) && (!direct || sender === textOf(alert, "sender"))
          ? [identifier]
          : [];
      }),
    );
  }
  if (type !== "Alert" && type !== "Update") return out;

  interface Group {
    severity: WarningSeverity;
    group: string;
    onset: string | undefined;
    expires: string | undefined;
    area: ReturnType<typeof placed>;
    infos: { info: XmlNode; lang: string }[];
  }
  const groups = new Map<string, Group>();
  /** How often a language has said the same. */
  const times = new Map<string, number>();
  for (const info of childrenOf(alert, "info")) {
    const parameter = (name: string) => {
      const found = childrenOf(info, "parameter").find((p) => textOf(p, "valueName") === name);
      return found ? textOf(found, "value") : undefined;
    };
    /** "2; yellow; Moderate" → "2" */
    const code = (name: string) => parameter(name)?.split(";")[0]?.trim() ?? "";
    const classification = direct
      ? direct.classify(info)
      : {
          severity: LEVELS[code("awareness_level")],
          group: TYPES[code("awareness_type")] ?? "OTHER",
        };
    if (!classification?.severity) continue;
    const { severity, group } = classification;
    const usePolygon = !!direct || parameter("use_polygon_over_geocode")?.toLowerCase() !== "false";
    const area = placed(info, outlines, usePolygon);
    const onset = iso(textOf(info, "onset")) ?? iso(textOf(info, "effective"));
    const expires = iso(textOf(info, "expires"));
    const lang = (textOf(info, "language") ?? "en").toLowerCase();
    // the same twice in one language: two warnings
    const same = JSON.stringify([severity, group, onset, expires, area.key]);
    const nth = times.get(`${lang} ${same}`) ?? 0;
    times.set(`${lang} ${same}`, nth + 1);
    const key = `${nth} ${same}`;
    const known = groups.get(key);
    if (known) {
      known.infos.push({ info, lang });
      // (a name can be known in one language and not in the other)
      const coast = Math.min(area.coast, known.area.coast);
      if (area.unplaced < known.area.unplaced) known.area = area;
      // (the coast only if it is that in every language)
      known.area.coast = coast;
    } else groups.set(key, { severity, group, onset, expires, area, infos: [{ info, lang }] });
  }

  for (const { severity, group, onset, expires, area, infos } of groups.values()) {
    const ends = expires ? Date.parse(expires) : Number.POSITIVE_INFINITY;
    for (let i = 0; i < area.unplaced; i++) (i < area.coast ? out.coast : out.unplaced).push(ends);
    if (!area.shapes.length && !area.dhmz.size) continue;
    const primary = (lang: string) => lang.split("-")[0] as string;
    // the service's own language first; English is its translation
    const own = infos.find((i) => primary(i.lang) !== "en") ?? infos[0];
    if (!own) continue;
    const texts = (info: XmlNode) => {
      // (generous: MeteoAlarm asks for the texts unchanged; the longest seen has 507)
      const cut = (name: string, max: number) => textOf(info, name)?.slice(0, max);
      const headline = cut("headline", 500) ?? cut("event", 500) ?? "";
      const description = cut("description", 5000);
      const instruction = cut("instruction", 5000);
      return {
        headline,
        ...(description ? { description } : {}),
        ...(instruction ? { instruction } : {}),
      };
    };
    const translations: NonNullable<WeatherWarning["translations"]> = {};
    for (const { info, lang } of infos) {
      const code = primary(lang);
      if (code !== primary(own.lang) && KEPT_LANGS.includes(code))
        translations[code] ??= texts(info);
    }
    const english = infos.find((i) => primary(i.lang) === "en") ?? own;
    const warning: WeatherWarning = {
      id: `${direct?.source ?? "meteoalarm"}:${id}:${out.warnings.length}`,
      group,
      severity,
      ...texts(own.info),
      source: direct?.source ?? "meteoalarm",
      issuer: service ?? textOf(english.info, "senderName") ?? "",
      issued,
      ...(area.unplaced ? { areasMissing: true } : {}),
      lang: primary(own.lang),
      ...(Object.keys(translations).length ? { translations } : {}),
      ...(onset ? { onset } : {}),
      ...(expires ? { expires } : {}),
    };
    // Older clients can credit the land part even if the same CAP names a sea region.
    if (area.dhmz.size && !direct)
      out.warnings.push({
        warning: kept({ ...warning, id: `dhmz:${id}:${out.warnings.length}`, source: "dhmz" }),
        ...(expires ? { expires: ends } : {}),
        shapes: [...area.dhmz],
      });
    if (!area.shapes.length) continue;
    if (area.osmArea !== undefined) warning.osmArea = area.osmArea;
    if (area.dhmz.size) warning.areasMissing = true;
    out.warnings.push({
      warning: kept(warning),
      ...(expires ? { expires: Date.parse(expires) } : {}),
      shapes: area.shapes,
      ...(area.coded ? { coded: true } : {}),
    });
  }
  return out;
}

interface Country extends Member {
  feed: Feed;
  /** By file URL: every file is read once while the feed names it. */
  alerts: Map<string, Alert>;
  /**
   * When the warnings and areas end (ms) that the feed names and that couldn't be placed (only a
   * code) or read.
   */
  unplaced: number[];
  /** Those for the sea or the coast, which aren't in `unplaced`. */
  coast: number[];
  /** When its feed and all of its files were last read (ms). */
  checked?: number;
  nextAt: number;
  failures: number;
  busy: boolean;
}

/**
 * At most ten minutes, five on average, from MeteoAlarm to our users (its terms): each country
 * is asked every 4 minutes, after a failure again after 1, 2 and 4.
 */
const POLL_MS = 240_000;
const RETRY_MS = 60_000;
/** Requests at once: in all, and for one country's files, so that a stormy one leaves room. */
const REQUESTS = 8;
const REQUESTS_PER_COUNTRY = 4;
const MAX_FEED_BYTES = 30_000_000;
const MAX_CAP_BYTES = 4_000_000;
/** Bounds what a feed gone wrong can put in memory; all of Europe on a stormy day is far below. */
const MAX_FILES_PER_COUNTRY = 5_000;
const MAX_POINTS = 3_000_000;

/** The country a feed is of (the first: Liechtenstein's warnings are in Switzerland's). */
const codeOf = (slug: string) =>
  Object.keys(METEOALARM_MEMBERS).find((c) => METEOALARM_MEMBERS[c]?.slug === slug) ?? "eu";

export class MeteoAlarm {
  private codesOfCountries: readonly string[] = [];
  private countries: Country[] = [];
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly outlines: Outlines;
  /** Loads the area codes again; set while they are in use (`start`). */
  private reloadAreas: (() => void) | undefined;
  private points = 0;
  /** The areas in memory: warnings for one administrative area share its outline. */
  private readonly shapes = new Set<Shape>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    countries: readonly string[],
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    osm?: OsmAreas,
  ) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.outlines = { osm };
    this.serve(countries);
  }

  /** The region's countries, when they change: the ones it had keep their warnings. */
  serve(countries: readonly string[]): void {
    this.codesOfCountries = countries.filter((c) => !OWN_FEEDS.includes(c));
    const had = new Map(this.countries.map((c) => [c.slug, c]));
    this.countries = membersOf(countries).map(
      (m) =>
        had.get(m.slug) ?? {
          ...m,
          feed: meteoalarmFeed(codeOf(m.slug), m.slug, m.service),
          alerts: new Map(),
          unplaced: [],
          coast: [],
          nextAt: 0,
          failures: 0,
          busy: false,
        },
    );
    this.reloadAreas?.();
  }

  /** For `/v1/sources`: one per country. */
  feeds(): Feed[] {
    return this.countries.map((c) => c.feed);
  }

  /** The warnings that haven't ended. */
  *warnings(now: number): Generator<Warned> {
    for (const country of this.countries)
      for (const alert of country.alerts.values())
        for (const w of alert.warnings) if (w.expires === undefined || w.expires > now) yield w;
  }

  /** For the map: how each country's feed is, and whether it has warnings we can't draw. */
  mapFeeds(now: number, marine = false): MapFeed[] {
    const bySlug = new Map(this.countries.map((c) => [c.slug, c]));
    const some = (ends: number[]) => ends.some((end) => end > now);
    return this.codesOfCountries.flatMap((code): MapFeed[] => {
      const country = bySlug.get(METEOALARM_MEMBERS[code]?.slug ?? "");
      if (!country) return [];
      const coded = [...country.alerts.values()].some((a) =>
        a.warnings.some((w) => w.coded && (w.expires === undefined || w.expires > now)),
      );
      const sea =
        code === "hr" &&
        [...country.alerts.values()].some((a) =>
          a.warnings.some((w) => w.warning.source === "dhmz" && (w.expires ?? Infinity) > now),
        );
      const feed: MapFeed = {
        source: "meteoalarm",
        country: code,
        checked: country.checked,
        missing: coded || some(country.unplaced),
        coast: some(country.coast) || (sea && !marine),
      };
      return sea && marine ? [feed, { ...feed, source: "dhmz" }] : [feed];
    });
  }

  private async get(url: string, max: number): Promise<string> {
    if (this.running >= REQUESTS) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      const res = await this.fetchImpl(url, {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`HTTP ${res.status}`);
      }
      const body = await readCapped(res, max);
      if (!body) throw new Error("too large");
      return body.toString("utf8");
    } finally {
      // the next one waiting takes over this place
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  /** One country's feed and its files not read yet; what the feed no longer names goes. */
  private async refresh(country: Country, now: number): Promise<void> {
    const entries = parseFeed(
      await this.get(`${FEEDS}/feeds/meteoalarm-legacy-atom-${country.slug}`, MAX_FEED_BYTES),
    );
    const errors: string[] = [];
    if (entries.length > MAX_FILES_PER_COUNTRY) errors.push(`${entries.length} files are too many`);
    const listed = entries
      .sort((a, b) => Number(b.urgent) - Number(a.urgent))
      .slice(0, MAX_FILES_PER_COUNTRY);
    const unplaced: number[] = entries.slice(MAX_FILES_PER_COUNTRY).map((e) => e.expires);
    const coast: number[] = [];
    const active = listed.some((e) => e.expires > now);
    const missing = listed.filter((e) => {
      if (country.alerts.has(e.url)) return false;
      // A cancellation can have neither an area nor any time left. An Icelandic
      // warning can have a polygon in the CAP even when Atom gives only its code.
      if (e.replacement && active) return true;
      if (e.expires <= now) return false;
      if (country.slug === "iceland" || e.codes.some(seaCode)) return true;
      const { osm, eumetnet } = this.outlines;
      if (e.polygon || osm?.knows(e.codes) || e.codes.some((c) => eumetnet?.has(c))) return true;
      // (the feed has one language: whether it is the coast in all of them is in the file)
      if (e.coast) return true;
      unplaced.push(e.expires);
      return false;
    });
    const read = async ({ url }: FeedEntry) => {
      if (this.points > MAX_POINTS) throw new Error("too many areas in memory");
      const id = url.slice(url.lastIndexOf("/") + 1);
      const alert = parseCap(
        await this.get(url, MAX_CAP_BYTES),
        id,
        country.service,
        this.outlines,
      );
      country.alerts.set(url, alert);
      this.count(alert);
    };
    const queue = missing.values();
    await Promise.all(
      Array.from({ length: REQUESTS_PER_COUNTRY }, async () => {
        for (const entry of queue)
          await read(entry).catch((err: unknown) => {
            errors.push(`${entry.url}: ${String(err)}`);
            unplaced.push(entry.expires);
          });
      }),
    );

    const urls = new Set(listed.map((e) => e.url));
    for (const url of country.alerts.keys()) if (!urls.has(url)) country.alerts.delete(url);
    const replaced = new Set(
      [...country.alerts.values()].flatMap((a) => a.replaces.filter((id) => id !== a.identifier)),
    );
    for (const alert of country.alerts.values()) {
      // (kept without its warnings, so that its file isn't read again)
      const over = replaced.has(alert.identifier);
      alert.warnings = alert.warnings.filter((w) => !over && (!w.expires || w.expires > now));
      alert.unplaced = alert.unplaced.filter((ends) => !over && ends > now);
      unplaced.push(...alert.unplaced);
      alert.coast = alert.coast.filter((ends) => !over && ends > now);
      coast.push(...alert.coast);
    }
    country.unplaced = unplaced;
    country.coast = coast;
    this.points = 0;
    this.shapes.clear();
    for (const c of this.countries) for (const a of c.alerts.values()) this.count(a);
    // (a file or two that can't be read: the country's warnings still come)
    if (errors.length * 2 <= listed.length) country.feed.ok(country.alerts.size);
    if (errors.length)
      throw new Error(`${errors.length} of ${listed.length} files not read, e.g. ${errors[0]}`);
  }

  private count(alert: Alert): void {
    for (const shape of alert.warnings.flatMap((w) => w.shapes)) {
      if (this.shapes.has(shape)) continue;
      this.shapes.add(shape);
      this.points += shape.points;
    }
  }

  /** Asks the countries that are due, each on its own: a stormy one doesn't hold up the rest. */
  async poll(now = Date.now(), log: (line: string) => void = () => {}): Promise<void> {
    await Promise.all(
      this.countries.map(async (country) => {
        if (country.busy || country.nextAt > now) return;
        country.busy = true;
        try {
          await country.feed.watch(() => this.refresh(country, now));
          country.checked = now;
          country.failures = 0;
          country.nextAt = now + POLL_MS;
        } catch (err) {
          // (what was read is shown, and the last warnings stay when the feed didn't answer)
          country.nextAt = now + Math.min(POLL_MS, RETRY_MS * 2 ** country.failures++);
          log(`MeteoAlarm ${country.slug} failed: ${String(err)}`);
        } finally {
          country.busy = false;
        }
      }),
    );
  }

  /** "69 warnings from 2 feeds, without an outline: belgium 4, for the sea or coast: poland 8" */
  summary(now = Date.now()): string {
    const list = (title: string, of: "unplaced" | "coast") => {
      const some = this.countries
        .filter((c) => c[of].length)
        .map((c) => `${c.slug} ${c[of].length}`);
      return some.length ? `, ${title}: ${some.join(", ")}` : "";
    };
    return `${[...this.warnings(now)].length} warnings from ${this.countries.length} feeds${list(
      "without an outline",
      "unplaced",
    )}${list("for the sea or coast", "coast")}`;
  }

  /** EUMETNET's outlines of the region's codes (meteoalarm-areas.ts; only with permission). */
  async loadAreas(): Promise<number> {
    const areas = await loadCodeAreas(this.codesOfCountries, this.userAgent, this.fetchImpl);
    this.outlines.eumetnet = areas;
    return areas.size;
  }

  start(codeAreas: boolean, log: (line: string) => void): void {
    const poll = () => void this.poll(Date.now(), log);
    const areas = async (): Promise<void> => {
      try {
        log(`MeteoAlarm: ${await this.loadAreas()} area codes`);
      } catch (err) {
        log(`MeteoAlarm area outlines failed: ${String(err)}`);
        setTimeout(areas, 600_000).unref();
      }
    };
    if (codeAreas) {
      this.reloadAreas = () => void areas();
      void areas();
      // the outlines change a few times a year
      setInterval(areas, 7 * 86_400_000).unref();
    }
    poll();
    setInterval(poll, 20_000).unref();
    const summary = () => {
      if (this.countries.length) log(`MeteoAlarm: ${this.summary()}`);
    };
    setTimeout(summary, 60_000).unref();
    setInterval(summary, 600_000).unref();
  }
}
