import { createHash } from "node:crypto";
import { decode, type Page, parsePage, tidy } from "./html.ts";
import { type Fetched, fetchPublic, Refused, type Send } from "./net.ts";
import { bansMining, pageRules, parseTdmrep } from "./reserved.ts";
import { parseRobots, type Robots, reservesMining } from "./robots.ts";
import { Turns } from "./turns.ts";

/** Reads one business's website: the page OSM links, then the few that hold facts. */

export interface Doc {
  url: string;
  kind: "html" | "pdf";
  fetchedAt: string;
  sha256: string;
  title: string;
  lang?: string;
  text: string;
  jsonLd: string[];
  /** The page forbids snippets: facts may be kept, its words may not be shown. */
  noSnippet?: true;
}

export interface Site {
  start: string;
  outcome: "ok" | "platform" | "reserved" | "robots" | "error" | "empty";
  detail?: string;
  docs: Doc[];
  requests: number;
  bytes: number;
}

export interface CrawlOptions {
  userAgent: string;
  /** The name robots.txt files know us by, lower case. */
  bot: string;
  /** Documents per site, the first page too. */
  maxDocs?: number;
  /** Shared by all sites that are read side by side. */
  turns?: Turns;
  pdfText: (body: Uint8Array) => Promise<string>;
  send?: Send;
  resolve?: (host: string) => Promise<string[]>;
  now?: () => Date;
}

const MAX_DELAY_S = 60;
/**
 * Pages, imprint, redirects and the rules of every host. With the longest pause a site may ask for
 * that still ends within the hour, and no site sends us from one subdomain to the next for ever.
 */
const MAX_REQUESTS = 40;

/**
 * Pages on other companies' platforms: their terms and their database, not the place's own site.
 */
const PLATFORMS =
  /(^|\.)(facebook|instagram|twitter|x|tiktok|youtube|linkedin|tripadvisor|yelp|google|goo|booking|airbnb|hrs|expedia|lieferando|thuisbezorgd|takeaway|ubereats|wolt|deliveroo|just-eat|opentable|thefork|quandoo|foursquare|speisekarte|restaurantguru|pizzeria|golocal|gelbeseiten|dasoertliche|11880|jameda|doctolib|treatwell|linktr|wikipedia|wikidata)\.[a-z.]{2,6}$/i;

export const isPlatform = (host: string) => PLATFORMS.test(host);

/** Words in a link's text or address that promise facts, and how much. */
const PROMISING: Array<[RegExp, number]> = [
  [
    /speise|getr[aä]nke|\bmenu|\bmenü|men(ue|u)?karte|\bkaart|\bcarte\b|\bkarte\b|mittagstisch|lunch|dinner|gerechten|\bplats\b|fr[uü]hst[uü]ck|brunch|pizz/i,
    10,
  ],
  [/preis|eintritt|tarif|prijs|prices|tickets|admission/i, 8],
  [/[oö]e?ffnungszeit|opening|openingstijd|horaires|\bhours\b/i, 7],
  [/barriere|rollstuhl|accessib|toegankelijk|inklusi/i, 7],
  [/famili|kinder|\bkids\b|children|enfants|\bfaq\b|h[aä]ufige.fragen|\bhund/i, 5],
  [
    /[uü]e?ber.uns|\babout|restaurant|gastronomie|\bcaf[eé]\b|service|ausstattung|biergarten|terrass|angebot|besuch|visit/i,
    3,
  ],
  [/kontakt|contact|anfahrt/i, 2],
];
const LEGAL =
  /impressum|imprint|legal.?notice|nutzungsbedingungen|terms|\bagb\b|colofon|mentions.l[ée]gales|voorwaarden/i;
const DULL =
  /datenschutz|privacy|cookie|login|warenkorb|\bcart\b|checkout|karriere|\bjobs?\b|stellen|presse|gutschein|voucher|blog|news|galerie|gallery|\.(jpe?g|png|gif|webp|zip|mp4|ics|docx?)$/i;

function* linksOf(page: Page, base: URL): Generator<{ url: URL; words: string }> {
  for (const link of page.links) {
    let url: URL;
    try {
      url = new URL(link.href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || !sameSite(url.hostname, base.hostname)) continue;
    url.hash = "";
    yield { url, words: `${link.text} ${decodeURIComponentSafe(url.pathname)}` };
  }
}

export function rankLinks(page: Page, base: URL): URL[] {
  const best = new Map<string, { url: URL; score: number }>();
  for (const { url, words } of linksOf(page, base)) {
    if (url.href === base.href || DULL.test(words) || LEGAL.test(words)) continue;
    let score = 0;
    for (const [re, points] of PROMISING) if (re.test(words)) score += points;
    if (!score) continue;
    const old = best.get(url.href);
    if (!old || old.score < score) best.set(url.href, { url, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).map((l) => l.url);
}

/** The imprint and the terms: where a site says in words that it doesn't want to be mined. */
export function legalLinks(page: Page, base: URL): URL[] {
  const out = new Map<string, URL>();
  for (const { url, words } of linksOf(page, base))
    if (LEGAL.test(words) && !DULL.test(words)) out.set(url.href, url);
  return [...out.values()].slice(0, 2);
}

const decodeURIComponentSafe = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const bare = (host: string) => host.toLowerCase().replace(/^www\d?\./, "");
/** Subdomains count (menu.example.de), another business's domain doesn't. */
export const sameSite = (a: string, b: string) =>
  bare(a) === bare(b) || bare(a).endsWith(`.${bare(b)}`) || bare(b).endsWith(`.${bare(a)}`);

/** What a host allows: its robots.txt and its tdmrep.json. */
interface HostRules {
  robots?: Robots;
  reserved: (path: string) => boolean;
}

export async function crawlSite(start: string, o: CrawlOptions): Promise<Site> {
  const site: Site = { start, outcome: "ok", docs: [], requests: 0, bytes: 0 };
  const turns = o.turns ?? new Turns({ hostMs: 5000, serverMs: 1000 });
  const now = o.now ?? (() => new Date());
  const hosts = new Map<string, Promise<HostRules>>();
  /** (`ask`: false for the files that hold the rules themselves) */
  /** Where the site is, once its first page was found: a redirect may lead to another company. */
  let home: string | undefined;
  const get = async (url: URL, accept: string, maxBytes: number, ask: boolean) => {
    let delayMs = 0;
    const res = await fetchPublic(url, {
      userAgent: o.userAgent,
      accept,
      maxBytes,
      allow: async (u) => {
        if (isPlatform(u.hostname)) throw new Refused("platform");
        if (!ask) return true;
        if (home && !sameSite(u.hostname, home)) throw new Refused("another site");
        const rules = await rulesOf(u);
        const path = u.pathname + u.search;
        if (rules.reserved(path)) throw new Refused("mining reserved in tdmrep.json");
        const { allows, delayS = 0 } = rules.robots ?? { allows: () => true };
        // a pause that long means: rather not
        if (delayS > MAX_DELAY_S) throw new Refused("robots.txt asks for a long pause");
        delayMs = delayS * 1000;
        return allows(path);
      },
      turn: async (u, address) => {
        if (site.requests >= MAX_REQUESTS) throw new Refused("too many requests");
        site.requests++;
        return turns.take(u.hostname, address, delayMs);
      },
      ...(o.send ? { send: o.send } : {}),
      ...(o.resolve ? { resolve: o.resolve } : {}),
    });
    site.bytes += res.body.byteLength;
    return res;
  };
  // RFC 9309: no robots.txt (4xx) allows everything, one that can't be reached (5xx) nothing
  const rulesOf = (url: URL): Promise<HostRules> => {
    let known = hosts.get(url.origin);
    if (!known) {
      known = (async () => {
        const res = await get(new URL("/robots.txt", url), "text/plain", 500_000, false);
        if (res.status >= 500) throw new Refused("robots.txt unavailable");
        const text = res.status < 400 ? decode(res.body, res.headers.get("content-type")) : "";
        const isRobots = !!text && !/^\s*</.test(text);
        if (isRobots && reservesMining(text)) throw new Refused("mining reserved in robots.txt");
        const tdm = await get(
          new URL("/.well-known/tdmrep.json", url),
          "application/json",
          200_000,
          false,
        ).catch(() => undefined);
        return {
          ...(isRobots ? { robots: parseRobots(text, o.bot) } : {}),
          reserved: tdm?.status === 200 ? parseTdmrep(decode(tdm.body, null)) : () => false,
        };
      })();
      hosts.set(url.origin, known);
    }
    return known;
  };
  const docOf = async (res: Fetched): Promise<{ doc: Doc; page?: Page } | string> => {
    const type = res.headers.get("content-type") ?? "";
    const base = {
      url: res.url.href,
      fetchedAt: now().toISOString(),
      sha256: createHash("sha256").update(res.body).digest("hex"),
    };
    const pdf = /pdf/i.test(type) || Buffer.from(res.body.subarray(0, 5)).toString() === "%PDF-";
    if (!pdf && !/html/i.test(type)) return "not a page";
    const page = pdf ? undefined : parsePage(decode(res.body, type));
    const rules = pageRules(res.headers, page?.metas ?? []);
    if (rules.reserved) return "reserved";
    const quiet = rules.noSnippet ? { noSnippet: true as const } : {};
    if (!page) {
      const text = tidy(await o.pdfText(res.body));
      return { doc: { ...base, kind: "pdf", title: "", text, jsonLd: [], ...quiet } };
    }
    const { title, text, jsonLd, lang } = page;
    return {
      doc: { ...base, kind: "html", title, text, jsonLd, ...(lang ? { lang } : {}), ...quiet },
      page,
    };
  };
  const accept = "text/html,application/pdf;q=0.9";
  /** Throws if the imprint or the terms say no. */
  const checkTerms = async (url: URL) => {
    const res = await get(url, accept, 2_000_000, true).catch((e) => {
      if (e instanceof Refused && /reserved/.test(e.message)) throw e;
    });
    if (!res || res.status >= 400) return;
    const got = await docOf(res);
    if (typeof got === "string") return;
    if (bansMining(got.doc.text)) throw new Refused("mining reserved in the terms");
  };

  try {
    const first = new URL(/^https?:\/\//i.test(start) ? start : `https://${start}`);
    if (isPlatform(first.hostname)) return { ...site, outcome: "platform" };
    const res = await get(first, accept, 5_000_000, true);
    if (res.status >= 400) return { ...site, outcome: "error", detail: `HTTP ${res.status}` };
    home = res.url.hostname;
    const front = await docOf(res);
    if (typeof front === "string")
      return { ...site, outcome: front === "reserved" ? "reserved" : "error", detail: front };
    if (bansMining(front.doc.text)) throw new Refused("mining reserved on the page");
    const terms = front.page ? legalLinks(front.page, res.url) : [];
    for (const url of terms) await checkTerms(url);
    site.docs.push(front.doc);
    const queue = front.page ? rankLinks(front.page, res.url) : [];
    const seen = new Set([res.url.href, ...queue.map((u) => u.href)]);
    const hashes = new Set([front.doc.sha256]);
    // a tag may lead to a deep page (".../kontakt"): the front page has the links
    const root = new URL("/", res.url);
    if (!seen.has(root.href)) queue.unshift(root);
    let asked = 1;
    for (const url of queue) {
      if (site.docs.length >= (o.maxDocs ?? 6) || asked >= 8) break;
      asked++;
      try {
        const r = await get(url, accept, 10_000_000, true);
        // "slow down" and "go away" are for the whole site
        if (r.status === 429 || r.status === 403) break;
        if (r.status >= 400) continue;
        const got = await docOf(r);
        if (typeof got === "string" || hashes.has(got.doc.sha256)) continue;
        if (!terms.length && got.page) {
          terms.push(...legalLinks(got.page, r.url));
          for (const legal of terms) await checkTerms(legal);
        }
        hashes.add(got.doc.sha256);
        site.docs.push(got.doc);
        // links to the PDF are often on the menu page only
        if (got.page)
          for (const more of rankLinks(got.page, r.url))
            if (!seen.has(more.href)) {
              seen.add(more.href);
              queue.push(more);
            }
      } catch (e) {
        if (e instanceof Refused && /reserved/.test(e.message)) throw e;
      }
    }
    if (!site.docs.some((d) => d.text.length > 200)) site.outcome = "empty";
    return site;
  } catch (e) {
    const detail =
      e instanceof Error ? (e.cause as Error | undefined)?.message || e.message : String(e);
    const outcome = !(e instanceof Refused)
      ? "error"
      : /platform/.test(detail)
        ? "platform"
        : /reserved/.test(detail)
          ? "reserved"
          : /robots/.test(detail)
            ? "robots"
            : "error";
    return { ...site, docs: [], outcome, detail };
  }
}
