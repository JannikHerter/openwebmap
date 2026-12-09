import type { PlaceDescription, PlaceMediaResponse, PlacePhoto } from "@openwebmap/shared";
import { allowedSource, proxyUrl } from "./proxy.ts";
import {
  commonsTitlesFromTags,
  parseCommonsCategory,
  parseCommonsImageInfo,
  parseWikidata,
  parseWikipediaSummary,
  parseWikipediaTag,
  type RawPhoto,
  selectPanoramax,
  textLanguages,
  wikiLanguageTag,
  wikipediaSummaryImage,
  wikipediaSummaryItem,
} from "./sources.ts";

type Summary = Parameters<typeof parseWikipediaSummary>[0] &
  Parameters<typeof wikipediaSummaryImage>[0] &
  Parameters<typeof wikipediaSummaryItem>[0];

export interface MediaQuery {
  lat?: number;
  lon?: number;
  wikidata?: string;
  wikipedia?: string;
  image?: string;
  commons?: string;
  lang: string;
  /**
   * For a row of the nearby list: a thumbnail and one line, nothing else (no street photos, no
   * travel guide), so a list costs Wikimedia a few requests per place, not five.
   */
  brief?: boolean;
}

export interface MediaDeps {
  userAgent: string;
  secret: string;
  publicPrefix: string;
  fetchJson?: (url: string) => Promise<unknown>;
}

const TTL_MS = 24 * 3600_000;
/** An answer that lacks a source that didn't answer: asked again after a few minutes. */
const INCOMPLETE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; ttl: number; value: PlaceMediaResponse }>();
const fresh = (hit: { at: number; ttl: number } | undefined) =>
  hit !== undefined && Date.now() - hit.at < hit.ttl;
/** Lookups under way: the same place asked again meanwhile waits for it (no second slot). */
const inFlight = new Map<string, Promise<PlaceMediaResponse>>();

async function defaultFetchJson(url: string, userAgent: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "user-agent": userAgent, accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  // no such article or item, an invalid title: an answer that stays the same (kept); anything
  // else (5xx, 403 of a block, 429) is asked again
  if (res.status === 400 || res.status === 404 || res.status === 410) return undefined;
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  // a body that stalls or breaks off is a failure (asked again); one that isn't JSON, an answer
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * At most this many lookups run against Wikimedia/Panoramax at once; more wait in line. A place
 * card goes before list rows' thumbnails (a tap shouldn't wait behind 8 of them), and rows get
 * only half the line ("busy" for them first).
 */
const PARALLEL = 4;
const MAX_WAITING = 40;
let active = 0;
const waitingCards: Array<() => void> = [];
const waitingRows: Array<() => void> = [];

async function limited<T>(run: () => Promise<T>, row: boolean): Promise<T> {
  if (active >= PARALLEL) {
    const queued = waitingCards.length + waitingRows.length;
    if (queued >= MAX_WAITING || (row && waitingRows.length >= MAX_WAITING / 2))
      throw new Error("media: busy");
  }
  while (active >= PARALLEL)
    await new Promise<void>((resolve) => (row ? waitingRows : waitingCards).push(resolve));
  active += 1;
  try {
    return await run();
  } finally {
    active -= 1;
    (waitingCards.shift() ?? waitingRows.shift())?.();
  }
}

export function getMedia(q: MediaQuery, deps: MediaDeps): Promise<PlaceMediaResponse> {
  // ~10 m: slightly different coordinates of the same place share one cache entry
  const rounded = {
    ...q,
    ...(q.lat !== undefined ? { lat: Math.round(q.lat * 1e4) / 1e4 } : {}),
    ...(q.lon !== undefined ? { lon: Math.round(q.lon * 1e4) / 1e4 } : {}),
  };
  const key = JSON.stringify(rounded);
  const hit = cache.get(key);
  if (fresh(hit) && hit) return Promise.resolve(hit.value);
  const running = inFlight.get(key);
  if (running) return running;
  const loading = limited(() => loadMedia(rounded, deps), !!q.brief).finally(() =>
    inFlight.delete(key),
  );
  inFlight.set(key, loading);
  return loading;
}

async function loadMedia(q: MediaQuery, deps: MediaDeps): Promise<PlaceMediaResponse> {
  const key = JSON.stringify(q);
  const hit = cache.get(key);
  if (fresh(hit) && hit) return hit.value;

  const fetchJson = deps.fetchJson ?? ((url: string) => defaultFetchJson(url, deps.userAgent));
  /** A source that failed (timeout, 5xx): the answer lacks it, so it isn't kept. */
  let incomplete = false;
  /** Runs a lookup; a failing source never breaks the whole response. */
  const attempt = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch {
      incomplete = true;
      return undefined;
    }
  };
  const tagged = commonsTitlesFromTags({
    ...(q.image ? { image: q.image } : {}),
    ...(q.commons ? { commons: q.commons } : {}),
  });
  const files = [...tagged.files];
  let wikipedia = parseWikipediaTag(q.wikipedia);
  let wikidataDescription: { text: string; lang: string } | undefined;
  let wikivoyage: { lang: string; title: string } | undefined;

  const wikidataTag = /^Q\d+$/.test(q.wikidata ?? "") ? q.wikidata : undefined;
  const { lat, lon } = q;
  const summaryOf = (a: { lang: string; title: string }) =>
    attempt(
      () =>
        fetchJson(
          `https://${a.lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(a.title.replaceAll(" ", "_"))}`,
        ) as Promise<Summary>,
    );
  // the article the OSM tags name: asked for right away, not after Wikidata (one round trip
  // less on a cold cache). Used when Wikidata names none in a better language, and in place of
  // the one it names when that has no extract or lead image (or didn't answer); its item tells
  // whether the wikidata tag is the same place (a list row only needs it to find the item)
  const tagArticle = wikipedia;
  const tagSummary = tagArticle && (!q.brief || !wikidataTag) ? summaryOf(tagArticle) : undefined;
  const [item, panoramax] = await Promise.all([
    (async () => {
      // without a wikidata tag: the item of the article the wikipedia tag names
      const id =
        wikidataTag ?? (tagSummary ? wikipediaSummaryItem((await tagSummary) ?? {}) : undefined);
      if (!id) return undefined;
      const json = await attempt(() =>
        fetchJson(`https://www.wikidata.org/wiki/Special:EntityData/${id}.json`),
      );
      return { id, json };
    })(),
    lat !== undefined && lon !== undefined && !q.brief
      ? attempt(() => {
          const d = 0.0007;
          const bbox = [lon - d, lat - d * 0.65, lon + d, lat + d * 0.65]
            .map((n) => n.toFixed(6))
            .join(",");
          return fetchJson(`https://api.panoramax.xyz/api/search?bbox=${bbox}&limit=40`);
        })
      : undefined,
  ]);

  const wikidataId = item?.id;
  if (item?.json) {
    const wd = parseWikidata(
      item.json as Parameters<typeof parseWikidata>[0],
      q.lang,
      tagArticle?.lang,
    );
    files.push(...wd.images);
    wikidataDescription = wd.description;
    // the item's article in the first language of textLanguages(): the user's, English, the
    // OSM tag's (often the local language). The tag's own article if it comes earlier or the
    // item has none; at a tie Wikidata's title (a tag can name a renamed article)
    const order = textLanguages(q.lang, tagArticle?.lang);
    const rank = (l: string | undefined) => {
      const i = l ? order.indexOf(l) : -1;
      return i < 0 ? order.length : i;
    };
    const better =
      wd.wikipedia &&
      (q.brief
        ? // a list row shows no text: the article only for its lead image, picked as before
          wd.wikipedia.lang === q.lang || !tagArticle
        : rank(wd.wikipedia.lang) <= rank(tagArticle?.lang));
    // a wikidata tag of another item (the operator, the brand): only its article in the user's
    // language beats the tag's article about the place itself (asked only when it decides)
    let otherItem = false;
    if (better && wd.wikipedia?.lang !== q.lang && wikidataTag && tagSummary) {
      const tagItem = wikipediaSummaryItem((await tagSummary) ?? {});
      otherItem = tagItem !== undefined && tagItem !== wikidataId;
    }
    if (better && !otherItem) wikipedia = wd.wikipedia;
    wikivoyage = wd.wikivoyage;
  }

  const article = wikipedia;
  const sameArticle =
    article &&
    tagArticle &&
    article.lang === tagArticle.lang &&
    article.title.replaceAll("_", " ") === tagArticle.title.replaceAll("_", " ");
  const ownPicture = files.length > 0;
  // a list row wants the article only for its lead image, when there is no picture of its own
  const summaryPromise =
    article && (!q.brief || !ownPicture)
      ? sameArticle && tagSummary
        ? tagSummary
        : summaryOf(article)
      : undefined;
  // the tagged article, when another one was picked: its extract and lead image if that one
  // has none (an English article without a picture, a summary that timed out)
  const tagFallback = !sameArticle && tagArticle && tagSummary ? tagSummary : undefined;
  // No picture of its own (many villages' items have no P18): the article's lead image, then
  // the tagged article's; Commons' answer drops what isn't a photo (a map, a panorama)
  if (!ownPicture)
    for (const lead of [summaryPromise, tagFallback]) {
      const image = lead ? wikipediaSummaryImage((await lead) ?? {}) : undefined;
      if (image) files.push(image);
    }

  // A Commons category (e.g. "Category:Früh (brewery)") only without any picture of its own:
  // a category's first files are arbitrary (the Rijksmuseum's: its logo, collection prints).
  // After the lead image, in case Commons drops that one (a panorama, a missing file)
  const category = tagged.category;
  if (!ownPicture && category) {
    const cat = await attempt(() =>
      fetchJson(
        `https://commons.wikimedia.org/w/api.php?action=query&list=categorymembers&cmtype=file&cmlimit=6&format=json&formatversion=2&cmtitle=${encodeURIComponent(category)}`,
      ),
    );
    if (cat)
      files.push(
        ...parseCommonsCategory(cat as Parameters<typeof parseCommonsCategory>[0]).slice(0, 3),
      );
  }

  const uniqueFiles = [...new Set(files)].slice(0, 5);
  const guideArticle = q.brief ? undefined : wikivoyage;
  const [imageinfo, summary, guide] = await Promise.all([
    uniqueFiles.length
      ? attempt(() =>
          fetchJson(
            `https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url|extmetadata|size&iiurlwidth=960&iiextmetadatafilter=Artist|LicenseShortName|LicenseUrl|Credit&format=json&formatversion=2&titles=${encodeURIComponent(uniqueFiles.join("|"))}`,
          ),
        )
      : undefined,
    summaryPromise,
    guideArticle
      ? attempt(() =>
          fetchJson(
            `https://${guideArticle.lang}.wikivoyage.org/api/rest_v1/page/summary/${encodeURIComponent(guideArticle.title.replaceAll(" ", "_"))}`,
          ),
        )
      : undefined,
  ]);

  const raw: RawPhoto[] = [
    ...(imageinfo
      ? parseCommonsImageInfo(imageinfo as Parameters<typeof parseCommonsImageInfo>[0], uniqueFiles)
      : []),
    ...(panoramax && q.lat !== undefined && q.lon !== undefined
      ? selectPanoramax(panoramax as Parameters<typeof selectPanoramax>[0], [q.lon, q.lat], 60, 2)
      : []),
  ];

  // only pictures our image proxy will fetch (a Panoramax instance we haven't checked is left out)
  const photos: PlacePhoto[] = raw
    .filter((p) => allowedSource(p.src))
    .map((p) => {
      const { src, smallSrc, authorFromCredit, ...rest } = p;
      const photo: PlacePhoto = { ...rest, url: proxyUrl(deps.publicPrefix, deps.secret, src) };
      // a list row shows a photo only with its author's name ("© Own work" names nobody); the
      // card's credit links to the file page and keeps it
      if (q.brief && authorFromCredit) delete photo.author;
      // Commons thumbnails name their width: a phone-sized one for the card (about a third of
      // the bytes). Only Wikimedia's standard widths exist (480 px answers 400; 500 px is one).
      // Panoramax has a thumbnail of its own (the full picture is 2048 px, ~0.5 MB).
      const small =
        smallSrc ?? (src.includes("/960px-") ? src.replace("/960px-", "/500px-") : undefined);
      if (small && allowedSource(small))
        photo.smallUrl = proxyUrl(deps.publicPrefix, deps.secret, small);
      // and a list row's (120 px is a standard width too; a 48 px square at twice the pixels)
      const thumb = src.includes("/960px-") ? src.replace("/960px-", "/120px-") : undefined;
      if (thumb && allowedSource(thumb))
        photo.thumbUrl = proxyUrl(deps.publicPrefix, deps.secret, thumb);
      return photo;
    });

  const result: PlaceMediaResponse = { photos };
  // a row's line in the user's language only (an English line under a French list looks broken)
  if (wikidataDescription?.lang === q.lang)
    result.summary =
      wikidataDescription.text.charAt(0).toUpperCase() + wikidataDescription.text.slice(1);
  let parsed = summary ? parseWikipediaSummary(summary) : undefined;
  if (!parsed && tagFallback && tagArticle) {
    parsed = parseWikipediaSummary((await tagFallback) ?? {});
    if (parsed) wikipedia = tagArticle;
  }
  if (parsed && wikipedia) {
    const description: PlaceDescription = {
      text: parsed.text,
      source: "Wikipedia",
      url:
        parsed.url ??
        `https://${wikipedia.lang}.wikipedia.org/wiki/${encodeURIComponent(wikipedia.title)}`,
      license: "CC BY-SA 4.0",
      lang: wikiLanguageTag(wikipedia.lang),
    };
    result.description = description;
  } else if (wikidataDescription && wikidataId) {
    const { text, lang } = wikidataDescription;
    result.description = {
      text: text.charAt(0).toUpperCase() + text.slice(1),
      source: "Wikidata",
      url: `https://www.wikidata.org/wiki/${wikidataId}`,
      license: "CC0",
      lang,
    };
  }

  const travel = guide
    ? parseWikipediaSummary(guide as Parameters<typeof parseWikipediaSummary>[0])
    : undefined;
  if (travel && wikivoyage) {
    result.travel = {
      text: travel.text,
      source: "Wikivoyage",
      url:
        travel.url ??
        `https://${wikivoyage.lang}.wikivoyage.org/wiki/${encodeURIComponent(wikivoyage.title)}`,
      license: "CC BY-SA 4.0",
      lang: wikiLanguageTag(wikivoyage.lang),
    };
  }

  // a source that didn't answer: asked again next time (an empty answer of 24 h would hide the
  // photos of a Wikidata hiccup for a day)
  if (incomplete) result.incomplete = true;
  cache.set(key, { at: Date.now(), ttl: incomplete ? INCOMPLETE_TTL_MS : TTL_MS, value: result });
  if (cache.size > 5000) cache.delete(cache.keys().next().value as string);
  return result;
}
