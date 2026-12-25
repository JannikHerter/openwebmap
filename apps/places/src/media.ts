import type {
  PhotoVia,
  PlaceContact,
  PlaceDescription,
  PlaceFacts,
  PlaceMediaResponse,
  PlacePhoto,
} from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import {
  type FactsItem,
  itemsToName,
  type Labels,
  named,
  needsNearItem,
  parseFacts,
} from "./facts.ts";
import { allowedSource, proxyUrl } from "./proxy.ts";
import {
  commonsTitlesFromTags,
  fileKey,
  nameCanMatch,
  panoramaxIdsFromTag,
  parseCommonsCategory,
  parseCommonsGeosearch,
  parseCommonsImageInfo,
  parseCommonsSearch,
  parsePanoramaxTagged,
  parseWikidata,
  parseWikidataContact,
  parseWikipediaSummary,
  parseWikipediaTag,
  type RawPhoto,
  selectPanoramax,
  textLanguages,
  titleNamesPlace,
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
  /** OSM `panoramax`: ids of pictures of the object. */
  panoramax?: string;
  /** The place's name: a Commons file taken nearby is only used if its title names it. */
  name?: string;
  lang: string;
  /** The kind of place (`factKind`), for the facts from its Wikidata item. */
  kind?: string;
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
/** Commons files asked for (own pictures, then files that depict the item). */
const MAX_FILES = 10;
/** A Commons file whose title names the place counts as a photo of it this close (m). */
const NEARBY_M = 100;
/** Files that depict the item (P180) only if taken this close: not a painting the museum lent. */
const DEPICTS_KM = 1;
/** An answer that lacks a source that didn't answer: asked again after a few minutes. */
const INCOMPLETE_TTL_MS = 5 * 60_000;
/** One whose search for extra photos was refused or too late: asked again within the hour. */
const SKIPPED_TTL_MS = 3600_000;
/** How far an item's coordinates may be from the place for its "depicts" files (a big park). */
const ITEM_NEAR_M = 5000;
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

/**
 * Commons searches (structured data, geosearch) one at a time: CirrusSearch answers
 * "cirrussearch-too-busy-error" to a client with several searches running. Such an answer
 * is retried once after a pause. A search takes about 2 s, so at most a few wait, and each
 * has a deadline from the moment it joins the line (a card waits for its P18 and description
 * with it): too busy, too many in line or too late, and the card goes without the photos
 * found by search, which are extras.
 */
let searchChain: Promise<unknown> = Promise.resolve();
let searchesWaiting = 0;
const MAX_SEARCHES_WAITING = 4;
/** One search ahead in line and its own (about 2 s each). */
const SEARCH_DEADLINE_MS = 4000;

export function commonsSearch(
  url: string,
  fetchJson: (url: string) => Promise<unknown>,
  pauseMs = 1000,
  deadlineMs = SEARCH_DEADLINE_MS,
  /** Gets the answer also when it comes after the deadline (Commons did the work). */
  onAnswer?: (json: unknown) => void,
): Promise<unknown> {
  if (searchesWaiting >= MAX_SEARCHES_WAITING)
    return Promise.reject(new Error("commons search: queue full"));
  const busy = (json: unknown) =>
    (json as { error?: { code?: string } } | undefined)?.error?.code ===
    "cirrussearch-too-busy-error";
  const deadline = Date.now() + deadlineMs;
  /** The card stopped waiting (its timer fired; Date.now() may still be a millisecond short). */
  let gaveUp = false;
  const run = async () => {
    // its time ran out while it waited: not asked at all
    if (gaveUp) throw new Error("commons search: too late");
    let json = await fetchJson(url);
    if (busy(json) && Date.now() + pauseMs < deadline) {
      await new Promise((r) => setTimeout(r, pauseMs));
      json = await fetchJson(url);
    }
    if (busy(json)) {
      console.log(`${new Date().toISOString()} commons search: too busy`);
      throw new Error("commons search: too busy");
    }
    // MediaWiki answers its other errors with a 200 too: not an empty answer kept for a day
    const error = (json as { error?: { code?: string } } | undefined)?.error;
    if (error) throw new Error(`commons search: ${error.code ?? "error"}`);
    return json;
  };
  searchesWaiting += 1;
  const result = searchChain.then(run, run).finally(() => {
    searchesWaiting -= 1;
  });
  searchChain = result.catch(() => {});
  if (onAnswer) result.then(onAnswer, () => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      gaveUp = true;
      reject(new Error("commons search: too late"));
    }, deadlineMs);
  });
  return Promise.race([result, late]).finally(() => clearTimeout(timer));
}

/**
 * Commons search answers by URL (the item and the position are in it): shared by the languages
 * and name spellings a place is asked in, and kept longer than a card's answer, since the
 * one-at-a-time line is what limits how many new places the service can show. Only the titles
 * (a geosearch in a city centre answers with 500 files).
 */
const searchCache = new Map<string, { at: number; json: unknown }>();
const SEARCH_TTL_MS = 3 * 24 * 3600_000;
const SEARCH_CACHE_MAX = 500;

/** For tests: forget the search answers. */
export function clearSearchCache(): void {
  searchCache.clear();
}

type SearchAnswer = {
  query?: {
    search?: Array<{ title: string }>;
    geosearch?: Array<{ title: string; dist?: number }>;
  };
};

/** Searches under way by URL: a second card asking the same waits for the first. */
const searchesRunning = new Map<string, Promise<unknown>>();

/**
 * `commonsSearch`, answered from the cache when it can. A failed search isn't kept; one that
 * answers after its card stopped waiting is (the next card gets it).
 */
export function cachedSearch(
  url: string,
  fetchJson: (url: string) => Promise<unknown>,
): Promise<unknown> {
  const hit = searchCache.get(url);
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) return Promise.resolve(hit.json);
  const running = searchesRunning.get(url);
  if (running) return running;
  let kept: SearchAnswer | undefined;
  const keep = (answer: unknown) => {
    kept = trimSearch(answer);
    if (!kept) return;
    searchCache.delete(url);
    searchCache.set(url, { at: Date.now(), json: kept });
    if (searchCache.size > SEARCH_CACHE_MAX)
      searchCache.delete(searchCache.keys().next().value as string);
  };
  const search = commonsSearch(url, fetchJson, undefined, undefined, keep)
    .then(() => {
      // not an answer of the API (an error page, an HTTP error): a failed search
      if (!kept) throw new Error("commons search: no answer");
      return kept;
    })
    .finally(() => searchesRunning.delete(url));
  searchesRunning.set(url, search);
  return search;
}

/** The titles of a search answer; undefined for something that isn't one. */
function trimSearch(answer: unknown): SearchAnswer | undefined {
  const query = (answer as SearchAnswer | undefined)?.query;
  if (typeof query !== "object" || query === null) return undefined;
  return {
    query: {
      ...(query.search ? { search: query.search.map(({ title }) => ({ title })) } : {}),
      ...(query.geosearch
        ? {
            geosearch: query.geosearch
              .filter((r) => /\.jpe?g$/i.test(r.title))
              .map(({ title, dist }) => ({ title, dist })),
          }
        : {}),
    },
  };
}

type PanoramaxSearch = Parameters<typeof selectPanoramax>[0];

/** A Panoramax search answer without the pictures the OSM object is tagged with (shown already). */
export function withoutTagged(json: unknown, ids: string[]): PanoramaxSearch {
  const search = json as PanoramaxSearch;
  if (!ids.length || !Array.isArray(search?.features)) return search;
  return { ...search, features: search.features.filter((f) => !ids.includes(f.id ?? "")) };
}

type Primary = (media: PlaceMediaResponse) => void;

/** Lookups whose card got an early answer and hasn't asked for the full one yet. */
const followUps = new Set<string>();
const MAX_FOLLOW_UPS = 1000;

/** ~10 m: slightly different coordinates of the same place share one cache entry. */
function mediaKey(q: MediaQuery): string {
  return JSON.stringify({
    ...q,
    ...(q.lat !== undefined ? { lat: Math.round(q.lat * 1e4) / 1e4 } : {}),
    ...(q.lon !== undefined ? { lon: Math.round(q.lon * 1e4) / 1e4 } : {}),
  });
}

/**
 * Whether this is the second request of a card that got an early answer: once per early answer,
 * and only while its lookup runs or its answer is kept, so it never asks another service.
 */
export function takeFollowUp(q: MediaQuery): boolean {
  const key = mediaKey(q);
  return followUps.delete(key) && (inFlight.has(key) || fresh(cache.get(key)));
}

export function getMedia(
  q: MediaQuery,
  deps: MediaDeps,
  progressive = false,
): Promise<PlaceMediaResponse & { pending?: boolean }> {
  const key = mediaKey(q);
  const hit = cache.get(key);
  if (fresh(hit) && hit) return Promise.resolve(hit.value);
  const running = inFlight.get(key);
  if (running) return running;
  // Only the initiating card can get a partial answer. Everyone else (including
  // that card's follow-up) shares the complete lookup, under one limiter slot.
  let primary: Primary | undefined;
  const pending = progressive
    ? new Promise<PlaceMediaResponse & { pending: true }>((resolve) => {
        primary = (media) => {
          followUps.add(key);
          if (followUps.size > MAX_FOLLOW_UPS)
            followUps.delete(followUps.values().next().value as string);
          resolve({ ...media, pending: true });
        };
      })
    : undefined;
  // (the exact position for the lookups: ±25° from 10 m away is no angle to round)
  const loading = limited(() => loadMedia(q, deps, key, primary), !!q.brief).finally(() =>
    inFlight.delete(key),
  );
  inFlight.set(key, loading);
  return pending ? Promise.race([loading, pending]) : loading;
}

async function loadMedia(
  q: MediaQuery,
  deps: MediaDeps,
  key: string,
  primary?: Primary,
): Promise<PlaceMediaResponse> {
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
  /** A search for extra photos failed: the answer lacks only extras (kept an hour). */
  let skipped = false;
  /** A search for extra photos: its failure doesn't make the answer incomplete. */
  const extra = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch {
      skipped = true;
      return undefined;
    }
  };
  const commonsApi = (params: Record<string, string>) =>
    `https://commons.wikimedia.org/w/api.php?${new URLSearchParams({ ...params, format: "json", formatversion: "2" })}`;
  const tagged = commonsTitlesFromTags({
    ...(q.image ? { image: q.image } : {}),
    ...(q.commons ? { commons: q.commons } : {}),
  });
  const files = [...tagged.files];
  const viaOf = new Map<string, PhotoVia>(files.map((f) => [fileKey(f), "osm"]));
  const addFiles = (titles: string[], via: PhotoVia) => {
    for (const t of titles) {
      if (!viaOf.has(fileKey(t))) viaOf.set(fileKey(t), via);
      files.push(t);
    }
  };
  let wikipedia = parseWikipediaTag(q.wikipedia);
  let wikidataDescription: { text: string; lang: string } | undefined;
  let wikivoyage: { lang: string; title: string } | undefined;
  let contact: PlaceContact | undefined;
  let facts: Promise<PlaceFacts | undefined> | undefined;

  const wikidataTag = /^Q\d+$/.test(q.wikidata ?? "") ? q.wikidata : undefined;
  const { lat, lon } = q;
  const hasPosition = lat !== undefined && lon !== undefined;
  // (not for a list row: Commons searches run one at a time, and 8 rows would take the line)
  const searches = hasPosition && !q.brief;
  const summaryOf = (a: { lang: string; title: string }) =>
    attempt(
      () =>
        fetchJson(
          `https://${a.lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(a.title.replaceAll(" ", "_"))}`,
        ) as Promise<Summary>,
    );
  // Commons files that depict the item (structured data, P180), taken near the place: more
  // than the one picture of P18, and still of this place (the Rijksmuseum: its hall, its
  // staircase). Without the distance, paintings that only name the museum come up too
  const depictsOf = (id: string) =>
    searches
      ? extra(() =>
          cachedSearch(
            commonsApi({
              action: "query",
              list: "search",
              srnamespace: "6",
              srlimit: String(MAX_FILES),
              srprop: "",
              srsearch: `haswbstatement:P180=${id} filemime:image/jpeg nearcoord:${DEPICTS_KM}km,${lat?.toFixed(5)},${lon?.toFixed(5)}`,
            }),
            fetchJson,
          ),
        )
      : Promise.resolve(undefined);
  // Commons files taken around the place, to keep those whose title names it (most shops and
  // restaurants have no Wikidata item; some have a photo on Commons all the same)
  const name = q.name?.trim();
  const nearbyFiles = () =>
    searches && name && nameCanMatch(name)
      ? extra(() =>
          cachedSearch(
            commonsApi({
              action: "query",
              list: "geosearch",
              gsnamespace: "6",
              gsradius: String(NEARBY_M),
              // the most there is: a city centre has hundreds of files within 100 m
              gslimit: "500",
              gscoord: `${lat}|${lon}`,
            }),
            fetchJson,
          ),
        )
      : Promise.resolve(undefined);
  // the article the OSM tags name: asked for right away, not after Wikidata (one round trip
  // less on a cold cache). Used when Wikidata names none in a better language, and in place of
  // the one it names when that has no extract or lead image (or didn't answer); its item tells
  // whether the wikidata tag is the same place (a list row only needs it to find the item)
  const tagArticle = wikipedia;
  const tagSummary = tagArticle && (!q.brief || !wikidataTag) ? summaryOf(tagArticle) : undefined;
  const panoramaxIds = panoramaxIdsFromTag(q.panoramax);
  const linked = !!(
    wikidataTag ||
    tagArticle ||
    tagged.files.length ||
    tagged.category ||
    panoramaxIds.length
  );
  // a place that links to nothing: the nearby search right away, alongside Panoramax
  const earlyNearby = linked ? undefined : nearbyFiles();
  // Street photos come last in the gallery. Only explicitly tagged pictures affect which
  // Commons files we look up, so the street search can run alongside the metadata requests.
  const streetPhotos =
    hasPosition && !q.brief
      ? attempt(() => {
          const d = 0.0007;
          const bbox = [lon - d, lat - d * 0.65, lon + d, lat + d * 0.65]
            .map((n) => n.toFixed(6))
            .join(",");
          return fetchJson(`https://api.panoramax.xyz/api/search?bbox=${bbox}&limit=40`);
        })
      : undefined;
  const taggedPhotos = panoramaxIds.length
    ? attempt(() => fetchJson(`https://api.panoramax.xyz/api/search?ids=${panoramaxIds.join(",")}`))
    : undefined;

  // Without a Wikidata tag, use the item named by the tagged Wikipedia article.
  const wikidataId =
    wikidataTag ?? (tagSummary ? wikipediaSummaryItem((await tagSummary) ?? {}) : undefined);
  // Only the item is needed to choose the article and guide. The Commons search for
  // extra photos can take seconds, so join it later, before the next Commons request.
  const entity = wikidataId
    ? attempt(() =>
        fetchJson(`https://www.wikidata.org/wiki/Special:EntityData/${wikidataId}.json`),
      )
    : undefined;
  let searching = !!wikidataId && searches;
  const extraPhotos = wikidataId
    ? depictsOf(wikidataId).finally(() => {
        searching = false;
      })
    : undefined;
  const item = await entity;
  let located = false;
  if (item) {
    const wd = parseWikidata(item as Parameters<typeof parseWikidata>[0], q.lang, tagArticle?.lang);
    addFiles(wd.images, "wikidata");
    // the item is this place: it has coordinates, and they are near it (a chain's item
    // has none, or its head office's; a place's are within ~200 m of the OSM object)
    located =
      !!wd.coords &&
      hasPosition &&
      distanceM(wd.coords, [lon as number, lat as number]) < ITEM_NEAR_M;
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
    const found = parseWikidataContact(item as Parameters<typeof parseWikidataContact>[0], q.lang);
    // only the place's own item: a wikidata tag naming the brand gives the head office's
    if (located && (found.address || found.phone))
      contact = {
        ...found,
        source: "Wikidata",
        url: `https://www.wikidata.org/wiki/${wikidataId}`,
      };
    const { kind } = q;
    if (kind && !q.brief && (located || !needsNearItem(kind)))
      facts = extra(() =>
        factsOf(item as FactsItem, kind, `https://www.wikidata.org/wiki/${wikidataId}`),
      );
  }

  /** The item's facts. Names of an architect or a style are items of their own: one more request. */
  async function factsOf(item: FactsItem, kind: string, url: string) {
    const raw = parseFacts(item, kind);
    const ids = itemsToName(raw);
    const labels = ids.length
      ? await extra(async () => {
          const answer = (await fetchJson(
            `https://www.wikidata.org/w/api.php?${new URLSearchParams({
              action: "wbgetentities",
              ids: ids.join("|"),
              props: "labels",
              languages: `${q.lang}|mul|en`,
              format: "json",
            })}`,
          )) as Labels | undefined;
          // MediaWiki says "too busy" with a 200
          if (!answer?.entities) throw new Error("wikidata: no names");
          return answer;
        })
      : undefined;
    const items = named(raw, labels, q.lang);
    return items.length ? { items, url } : undefined;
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
  const guideArticle = q.brief ? undefined : wikivoyage;
  const guidePromise = guideArticle
    ? attempt(() =>
        fetchJson(
          `https://${guideArticle.lang}.wikivoyage.org/api/rest_v1/page/summary/${encodeURIComponent(guideArticle.title.replaceAll(" ", "_"))}`,
        ),
      )
    : undefined;
  // the tagged article, when another one was picked: its extract and lead image if that one
  // has none (an English article without a picture, a summary that timed out)
  const tagFallback = !sameArticle && tagArticle && tagSummary ? tagSummary : undefined;
  // No picture of its own (many villages' items have no P18): the article's lead image, then
  // the tagged article's; Commons' answer drops what isn't a photo (a map, a panorama)
  if (!ownPicture)
    for (const lead of [summaryPromise, tagFallback]) {
      const image = lead ? wikipediaSummaryImage((await lead) ?? {}) : undefined;
      if (image) addFiles([image], "article");
    }

  const unique = () => [...new Map(files.map((f) => [fileKey(f), f])).values()].slice(0, MAX_FILES);
  type ImageInfo = Parameters<typeof parseCommonsImageInfo>[0];
  const imageInfo = (titles: string[]) =>
    titles.length
      ? attempt(
          () =>
            fetchJson(
              commonsApi({
                action: "query",
                prop: "imageinfo",
                iiprop: "url|extmetadata|size",
                iiurlwidth: "960",
                iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl|Credit",
                titles: titles.join("|"),
              }),
            ) as Promise<ImageInfo>,
        )
      : undefined;

  // Only split a batch when the search is still running. Its results can extend the
  // list, never displace a ranked OSM, Wikidata or article photo. Tagged Panoramax can.
  const earlyFiles = primary && searching && !panoramaxIds.length ? unique() : [];
  const earlyInfo = imageInfo(earlyFiles);
  const text = primary && searching ? description() : undefined;
  const ready = text ? Promise.all([earlyInfo, text]) : undefined;
  const answerEarly = ([info, details]: Awaited<NonNullable<typeof ready>>) => {
    const first = info && parseCommonsImageInfo(info, earlyFiles, viaOf)[0];
    // An unranked title (Commons normalized it) could still fall behind a search hit.
    const photos =
      first?.via && first.author && first.license && allowedSource(first.src)
        ? [signedPhoto(first)]
        : [];
    if (photos.length || details.description || details.facts) primary?.({ ...details, photos });
  };
  let answered = false;
  if (ready && extraPhotos) {
    const early = await Promise.race([ready, extraPhotos.then(() => undefined)]);
    if (early && searching) {
      answerEarly(early);
      answered = true;
    }
  }
  const depicts = await extraPhotos;
  // A Commons category (e.g. "Category:Früh (brewery)") only without any picture of its own:
  // a category's first files are arbitrary (the Rijksmuseum's: its logo, collection prints).
  // After the lead image, in case Commons drops that one (a panorama, a missing file)
  const category = tagged.category;
  if (!ownPicture && category) {
    const cat = await attempt(() =>
      fetchJson(
        commonsApi({
          action: "query",
          list: "categorymembers",
          cmtype: "file",
          cmlimit: "6",
          cmtitle: category,
        }),
      ),
    );
    if (cat)
      addFiles(
        parseCommonsCategory(cat as Parameters<typeof parseCommonsCategory>[0]).slice(0, 3),
        "category",
      );
  }

  // more of the item's own photos: after its P18, which its editors chose. Only of a place
  // (a store tagged with its chain's item would get the photos of the branch next door)
  if (depicts && located)
    addFiles(parseCommonsSearch(depicts as Parameters<typeof parseCommonsSearch>[0]), "depicts");

  // Still nothing: a file taken nearby that names the place in its title
  const taggedPictures = await taggedPhotos;
  const tagPictures = taggedPictures
    ? parsePanoramaxTagged(
        taggedPictures as Parameters<typeof parsePanoramaxTagged>[0],
        panoramaxIds,
      ).filter((p) => allowedSource(p.src))
    : [];
  if (!files.length && !tagPictures.length && name) {
    const near = await (earlyNearby ?? nearbyFiles());
    if (near)
      addFiles(
        parseCommonsGeosearch(near as Parameters<typeof parseCommonsGeosearch>[0])
          .filter((f) => titleNamesPlace(name, f.title))
          .slice(0, 3)
          .map((f) => f.title),
        "nearby",
      );
  }

  const uniqueFiles = unique();
  // The search ended before the first batch did, but found more files: they take a second
  // request now, so the card gets what that split was for. Nothing found: one request, one answer.
  const late =
    !answered && earlyFiles.length && uniqueFiles.length > earlyFiles.length
      ? ready?.then(answerEarly)
      : undefined;
  const [info, extraInfo, details, guide, panoramax] = await Promise.all([
    earlyInfo,
    imageInfo(uniqueFiles.slice(earlyFiles.length)),
    text ?? description(),
    guidePromise,
    streetPhotos,
    late,
  ]);

  // Commons can normalize two different titles to one page, even across batches.
  const pages = [...(info?.query?.pages ?? [])];
  for (const page of extraInfo?.query?.pages ?? []) {
    if (!pages.some((p) => p.title === page.title)) pages.push(page);
  }
  const commons = parseCommonsImageInfo({ query: { pages } }, uniqueFiles, viaOf);
  // the object's own tagged files first, then its tagged Panoramax pictures, then the rest
  const ownTagged = commons.filter((p) => p.via === "osm");
  const raw: RawPhoto[] = [
    ...ownTagged,
    ...tagPictures,
    ...commons.filter((p) => p.via !== "osm"),
    ...(panoramax && hasPosition
      ? selectPanoramax(withoutTagged(panoramax, panoramaxIds), [lon, lat], 25, 2)
      : []),
  ];

  // only pictures our image proxy will fetch (a Panoramax instance we haven't checked is left out)
  const photos: PlacePhoto[] = raw.filter((p) => allowedSource(p.src)).map(signedPhoto);

  function signedPhoto(p: RawPhoto): PlacePhoto {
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
  }

  async function description(): Promise<Omit<PlaceMediaResponse, "photos">> {
    const summary = await summaryPromise;
    const result: Omit<PlaceMediaResponse, "photos"> = {};
    // a row's line in the user's language only (an English line under a French list looks broken)
    if (wikidataDescription?.lang === q.lang)
      result.summary =
        wikidataDescription.text.charAt(0).toUpperCase() + wikidataDescription.text.slice(1);
    if (contact) result.contact = contact;
    const known = await facts;
    if (known) result.facts = known;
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

    return result;
  }

  const result: PlaceMediaResponse = { photos, ...details };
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
  else if (skipped) result.skipped = true;
  const ttl = incomplete ? INCOMPLETE_TTL_MS : skipped ? SKIPPED_TTL_MS : TTL_MS;
  cache.set(key, { at: Date.now(), ttl, value: result });
  if (cache.size > 5000) cache.delete(cache.keys().next().value as string);
  return result;
}
