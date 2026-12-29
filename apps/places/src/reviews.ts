import { createPublicKey, verify, type webcrypto } from "node:crypto";
import type {
  PlaceReview,
  ReviewOriginal,
  ReviewSummary,
  ReviewsResponse,
} from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { type ServedRegion, sameRegion } from "@openwebmap/shared/served-region";
import { feedOf } from "./feeds.ts";
import { type Bounds, inRegion, regionWithMargin, servedRegion } from "./region.ts";

/**
 * Open reviews from Mangrove (mangrove.reviews). Reviews of places use `geo:`
 * subjects (coordinates, name and uncertainty), so we keep those at the place and named
 * alike, or those that name its OSM object. They come from a copy of the region's reviews
 * (ReviewMirror) or, while it isn't loaded, from a search by name. Fetched here, so browsers
 * don't contact Mangrove.
 */
export const MANGROVE_API = "https://api.mangrove.reviews";
const MAX_DISTANCE_M = 150;
const TTL_MS = 30 * 60_000;
const MAX_CACHED = 2000;

export interface ReviewQuery {
  name: string;
  /** The OSM `name` when the shown name is a translation ("Cologne Cathedral" / "Kölner Dom"). */
  altName?: string;
  /** Title from the place's own OSM wikipedia tag. Only an exact match counts. */
  articleTitle?: string;
  lat: number;
  lon: number;
  /** "node/123", "way/45" */
  osm?: string;
  /** The town it is in: reviews often name it after the place ("Rijksmuseum Amsterdam"). */
  city?: string;
}

export interface MangroveReview {
  signature?: string;
  /** The public key that signed it. */
  kid?: string;
  /** The subject of the review an edit replaces (an edit's own `sub` is `urn:maresi:…`). */
  original_sub?: string;
  payload?: {
    sub?: string;
    rating?: number;
    opinion?: string;
    iat?: number;
    action?: string;
    images?: unknown;
    metadata?: {
      license?: unknown;
      nickname?: string;
      osm_id?: string;
      /** Written by a program (e.g. the "Review Summarizer" bot), not by a visitor. */
      is_generated?: unknown;
      /** The reviewer works for or owns the place. */
      is_affiliated?: unknown;
    };
  };
}

/** The place a review is about: its own subject, or for an edit the reviewed one's. */
export function subjectOf(r: MangroveReview): string | undefined {
  const sub = r.payload?.sub;
  if (!sub?.startsWith("urn:maresi:")) return sub;
  // a review of a review (rating someone's review) is about the review, not the place
  return r.payload?.action === "edit" ? r.original_sub : undefined;
}

/** The review an edit replaces (its signature), if it is one. */
const editedBy = (r: MangroveReview): string | undefined =>
  r.payload?.action === "edit" && r.payload.sub?.startsWith("urn:maresi:")
    ? r.payload.sub.slice("urn:maresi:".length)
    : undefined;

/** What an edit or a deletion of the review names: the signature of its first version. */
const idOf = (r: MangroveReview): string | undefined => editedBy(r) ?? r.signature;

const flag = (v: unknown) => v === true || v === "true";

/** `geo:50.94,6.95?q=Name&u=30` → position. */
export function geoSubject(sub: string): { lat: number; lon: number } | undefined {
  const m = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:\?|$)/.exec(sub);
  if (!m?.[1] || !m[2]) return undefined;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : undefined;
}

const clean = (text: unknown, max: number) =>
  typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

/** The photos a review lists (Mangrove answers `label: null` where there is none). */
function imagesOf(images: unknown): Array<{ src: string; label?: string }> {
  if (!Array.isArray(images)) return [];
  return images.flatMap((i: { src?: unknown; label?: unknown } | null) =>
    typeof i?.src === "string"
      ? [{ src: i.src, ...(typeof i.label === "string" && i.label ? { label: i.label } : {}) }]
      : [],
  );
}

/**
 * A photo in Mangrove's own store, named by the hash of its bytes: only an image (JPEG, PNG, GIF
 * or WebP) can be put there, and it stays the same. The standard allows any other address too;
 * those are left out, or a review could make us fetch whatever it names. In December 2026, 1,159
 * of the 1,162 photos in reviews of places in Europe were in this store, the others gone.
 */
const MANGROVE_PHOTO = /^https:\/\/files\.mangrove\.reviews\/[A-Za-z0-9_-]{43}$/;
/** The standard's most for one review. */
const MAX_PHOTOS = 5;
const photosOf = (r: MangroveReview) =>
  imagesOf(r.payload?.images)
    .filter((i) => MANGROVE_PHOTO.test(i.src))
    .slice(0, MAX_PHOTOS);

/** https://open-reviews.net/standard/ allows these three. Only an absent licence defaults. */
function reviewLicense(id: unknown): string | undefined {
  if (id === undefined || id === "CC-BY-4.0") return "CC BY 4.0";
  if (id === "CC-BY-SA-4.0") return "CC BY-SA 4.0";
  if (id === "CC-BY-SA-3.0") return "CC BY-SA 3.0";
  return undefined;
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function subjectName(sub: string): string {
  try {
    return new URL(sub).searchParams.get("q") ?? "";
  } catch {
    return "";
  }
}

/**
 * The review names this place: the same name, a shorter form of the place's own name (a
 * review of "Früh am Dom" on "Brauhaus Früh am Dom"), or the name with one word in front,
 * as people write a place's kind ("Brauhaus Früh am Dom" on "Früh am Dom"), or the name with
 * the place's town before or after it ("Rijksmuseum Amsterdam"). Not a name with
 * more around it: "Atomium Restaurant" and "Kiosk neben dem Kölner Dom" are something else
 * at the same spot. A subject without a name names no place: it is only found by its OSM id
 * (by position alone it would be every place within 150 m).
 */
export function sameName(
  subject: string,
  names: Array<string | undefined>,
  city?: string,
): boolean {
  const a = fold(subject);
  if (!a) return false;
  const town = fold(city ?? "");
  return names.some((n) => {
    const b = fold(n ?? "");
    if (!b) return false;
    if (a === b || b.includes(a)) return true;
    // the name and the town it is in: "Rijksmuseum Amsterdam" on the Rijksmuseum
    if (town && (a === `${b} ${town}` || a === `${town} ${b}`)) return true;
    const before = a.endsWith(` ${b}`) ? a.slice(0, a.length - b.length).trim() : undefined;
    return !!before && !before.includes(" ");
  });
}

function matchesPlace(sub: string, q: ReviewQuery, osm: string | undefined): boolean {
  // Mangrove's type/id/version names the same OSM object across map edits.
  if (q.osm && typeof osm === "string" && osm.replace(/^(\w+\/\d+)\/\d+$/, "$1") === q.osm)
    return true;
  const at = geoSubject(sub);
  if (!at || distanceM([at.lon, at.lat], [q.lon, q.lat]) > MAX_DISTANCE_M) return false;
  const name = subjectName(sub);
  if (sameName(name, [q.name, q.altName], q.city)) return true;
  // A translated sight may carry its local name only in the article title. Don't accept
  // fragments, a café named after it or a review that identifies another object.
  if (osm !== undefined || !q.articleTitle) return false;
  const title = fold(q.articleTitle);
  return !!title && fold(name) === title;
}

/**
 * Reviews of this place, newest first. Ratings are 0–100 in Mangrove. Left out: reviews a
 * program wrote (`is_generated`: summaries of reviews from elsewhere, not a visit) and
 * actions other than reviews and their edits. Reviews by people who work there
 * (`is_affiliated`) are shown but don't count towards the average. `photoUrl`: a photo's
 * address in the image proxy; without it photos are left out.
 */
export function selectReviews(
  json: { reviews?: MangroveReview[] },
  q: ReviewQuery,
  photoUrl?: (src: string) => string,
): ReviewsResponse {
  const found: Array<PlaceReview & { affiliated: boolean }> = [];
  for (const r of json.reviews ?? []) {
    const p = r.payload;
    const sub = subjectOf(r);
    if (!p || !sub || (p.action !== undefined && p.action !== "edit")) continue;
    if (flag(p.metadata?.is_generated)) continue;
    if (!matchesPlace(sub, q, p.metadata?.osm_id)) continue;
    const license = reviewLicense(p.metadata?.license);
    if (!license) continue;
    const rating = typeof p.rating === "number" ? Math.max(0, Math.min(100, p.rating)) : undefined;
    const review: PlaceReview & { affiliated: boolean } = {
      license,
      affiliated: flag(p.metadata?.is_affiliated),
    };
    if (r.signature)
      review.url = `https://mangrove.reviews/list?signature=${encodeURIComponent(r.signature)}`;
    const id = idOf(r);
    if (id) review.id = id;
    if (r.kid) review.kid = r.kid;
    if (rating !== undefined) review.rating = rating;
    const opinion = clean(p.opinion, 600);
    if (opinion) review.opinion = opinion;
    const nickname = clean(p.metadata?.nickname, 40);
    if (nickname) review.nickname = nickname;
    if (opinion !== p.opinion || nickname !== p.metadata?.nickname || rating !== p.rating)
      review.modified = true;
    if (typeof p.iat === "number") review.date = new Date(p.iat * 1000).toISOString();
    const photos = photoUrl
      ? photosOf(r).map(({ src, label }) => {
          const alt = clean(label, 50);
          return { url: photoUrl(src), ...(alt ? { label: alt } : {}) };
        })
      : [];
    if (photos.length) review.photos = photos;
    if (review.rating !== undefined || review.opinion || photos.length) found.push(review);
  }
  found.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const rated = found.filter((r) => r.rating !== undefined && !r.affiliated);
  const reviews = found.slice(0, 10).map(({ affiliated: _a, ...r }) => r);
  const result: ReviewsResponse = {
    reviews,
    count: found.length,
    source: "Mangrove Reviews",
    license: [...new Set(reviews.map((r) => r.license))].join(", ") || "CC BY 4.0",
  };
  if (rated.length)
    result.average = rated.reduce((sum, r) => sum + (r.rating ?? 0), 0) / rated.length;
  return result;
}

/** How many reviews and their average, for lists of places. */
export function summarise(r: ReviewsResponse): ReviewSummary | null {
  if (!r.count) return null;
  return r.average !== undefined ? { count: r.count, average: r.average } : { count: r.count };
}

// --- A copy of the region's reviews ----------------------------------------------------------

/** Where we keep reviews and accept new ones: the map's region with a margin. */
const MARGIN_DEG = 0.2;
const PAGE = 1000;
/** 40 000 reviews: far more than the region has (about 7 000 in December 2026). */
const MAX_PAGES = 40;
const CELL = 0.01;
const iatOf = (r: MangroveReview) => (typeof r.payload?.iat === "number" ? r.payload.iat : 0);
const cellKey = (lat: number, lon: number) => `${Math.floor(lat / CELL)}|${Math.floor(lon / CELL)}`;

/**
 * Every Mangrove review of a place in our region, in memory: a few paged requests a day
 * (`/reviews?bbox=`, about 2 MB each) and the new ones every 10 minutes (`gt_iat`), instead of
 * a search per opened place card. Lookups, also for whole result lists, then cost Mangrove
 * nothing. The daily reload brings in imported old reviews and the edits and deletions made
 * elsewhere (Mangrove leaves them out of a `bbox` query for new ones); those made through us
 * count at once.
 */
export class ReviewMirror {
  private readonly feed = feedOf("mangrove");
  private bySignature = new Map<string, MangroveReview>();
  private grid = new Map<string, MangroveReview[]>();
  private newestIat = 0;
  /**
   * Reviews deleted through us, by `idOf`. A reload that had asked for its page before the
   * deletion must not bring one back for a day.
   */
  private readonly deleted = new Set<string>();
  /** The last edits made through us, by `idOf`: such a reload must not undo one either. */
  private readonly edits = new Map<string, MangroveReview>();
  /** The region of the last full load: what has come to it since isn't covered yet. */
  private region = servedRegion();
  /** The one box around it that was asked for. */
  private bounds = regionWithMargin(MARGIN_DEG);
  /** When the last full load finished (ms); 0 until then. */
  loadedAt = 0;
  private readonly fetchJson: (url: string) => Promise<unknown>;

  constructor(userAgent: string, fetchJson?: (url: string) => Promise<unknown>) {
    this.fetchJson =
      fetchJson ??
      (async (url) => {
        const res = await fetch(url, {
          headers: { "user-agent": userAgent, accept: "application/json" },
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
        return res.json();
      });
  }

  get ready(): boolean {
    return this.loadedAt > 0;
  }

  get size(): number {
    return this.bySignature.size;
  }

  covers(lat: number, lon: number): boolean {
    return this.ready && inRegion(lat, lon, MARGIN_DEG, this.region);
  }

  private url(b: Bounds, extra: Record<string, string>): string {
    const params = new URLSearchParams({
      bbox: `${b.west},${b.south},${b.east},${b.north}`,
      limit: String(PAGE),
      ...extra,
    });
    return `${MANGROVE_API}/reviews?${params}`;
  }

  /** Loads every review of the region again (newest first, page by page). */
  async refresh(): Promise<void> {
    const all: MangroveReview[] = [];
    const region = servedRegion();
    const bounds = regionWithMargin(MARGIN_DEG);
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = (await this.fetchJson(this.url(bounds, { offset: String(page * PAGE) }))) as {
        reviews?: MangroveReview[];
      };
      const reviews = json.reviews ?? [];
      all.push(...reviews);
      if (reviews.length < PAGE) break;
    }
    const bySignature = new Map<string, MangroveReview>();
    const grid = new Map<string, MangroveReview[]>();
    let newest = 0;
    for (const r of all) newest = Math.max(newest, this.put(r, bySignature, grid, region));
    this.region = region;
    this.bounds = bounds;
    this.bySignature = bySignature;
    this.grid = grid;
    this.newestIat = newest;
    this.loadedAt = Date.now();
    this.feed.ok(this.size);
  }

  /** Adds the reviews signed since the newest one we have. */
  async update(): Promise<number> {
    if (!this.ready) return 0;
    const json = (await this.fetchJson(
      this.url(this.bounds, { gt_iat: String(this.newestIat) }),
    )) as {
      reviews?: MangroveReview[];
    };
    // a full page: there may be more than one page of new ones (newest first), load it all
    if ((json.reviews?.length ?? 0) >= PAGE) {
      const before = this.size;
      await this.refresh();
      return Math.max(0, this.size - before);
    }
    let added = 0;
    for (const r of json.reviews ?? []) {
      if (r.signature && this.bySignature.has(r.signature)) continue;
      const iat = this.put(r, this.bySignature, this.grid, this.region);
      this.newestIat = Math.max(this.newestIat, iat);
      if (iat) added++;
    }
    this.feed.ok(this.size);
    return added;
  }

  /** A review we just passed on to Mangrove: shown at once, not after the next update. */
  add(r: MangroveReview): void {
    const edited = editedBy(r);
    if (edited) this.edits.set(edited, r);
    const before = edited ? this.find(edited) : undefined;
    const place = before && subjectOf(before);
    if (this.ready)
      this.put(place ? { ...r, original_sub: place } : r, this.bySignature, this.grid, this.region);
  }

  /** The version we have of a review, by the signature of its first one. */
  private find(id: string): MangroveReview | undefined {
    const first = this.bySignature.get(id);
    if (first) return first;
    for (const r of this.bySignature.values()) if (editedBy(r) === id) return r;
    return undefined;
  }

  /** Its author deleted it through us. Returns what we had of it. */
  remove(id: string): MangroveReview | undefined {
    this.deleted.add(id);
    this.edits.delete(id);
    const r = this.find(id);
    if (r) this.unfile(r, this.bySignature, this.grid);
    return r;
  }

  private unfile(
    r: MangroveReview,
    bySignature: Map<string, MangroveReview>,
    grid: Map<string, MangroveReview[]>,
  ): void {
    const key = this.cellOf(r);
    const list = key ? grid.get(key) : undefined;
    if (key && list)
      grid.set(
        key,
        list.filter((x) => x !== r),
      );
    if (r.signature) bySignature.delete(r.signature);
  }

  /** Files a review under its place; returns its `iat` (0 when it isn't kept). */
  private put(
    r: MangroveReview,
    bySignature: Map<string, MangroveReview>,
    grid: Map<string, MangroveReview[]>,
    region: ServedRegion,
  ): number {
    const sub = subjectOf(r);
    const at = sub ? geoSubject(sub) : undefined;
    // (what we asked for has more than the region: the box around the islands too has Morocco in it)
    if (!r.signature || !at || !inRegion(at.lat, at.lon, MARGIN_DEG, region)) return 0;
    const id = idOf(r) ?? "";
    if (this.deleted.has(id)) return 0;
    const edit = this.edits.get(id);
    if (edit && iatOf(edit) > iatOf(r)) {
      this.put({ ...edit, original_sub: sub }, bySignature, grid, region);
      return iatOf(r);
    }
    // An edit replaces the version we have of the review it names (Mangrove lists only the
    // latest version; a later edit names the original too, not the edit before it)
    const original = editedBy(r);
    const edited = original
      ? (bySignature.get(original) ??
        grid.get(cellKey(at.lat, at.lon))?.find((x) => editedBy(x) === original))
      : undefined;
    const old = bySignature.get(r.signature) ?? edited;
    if (old) this.unfile(old, bySignature, grid);
    bySignature.set(r.signature, r);
    const key = cellKey(at.lat, at.lon);
    grid.set(key, [...(grid.get(key) ?? []), r]);
    return iatOf(r);
  }

  private cellOf(r: MangroveReview): string | undefined {
    const sub = subjectOf(r);
    const at = sub ? geoSubject(sub) : undefined;
    return at ? cellKey(at.lat, at.lon) : undefined;
  }

  feeds() {
    return [this.feed];
  }

  /** Reviews within a cell of the position (each cell is about 1 × 0.7 km). */
  near(lat: number, lon: number): MangroveReview[] {
    const out: MangroveReview[] = [];
    const y = Math.floor(lat / CELL);
    const x = Math.floor(lon / CELL);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) out.push(...(this.grid.get(`${y + dy}|${x + dx}`) ?? []));
    return out;
  }

  /**
   * Loads now, then new reviews every `everyS` seconds and everything again once a day or when
   * the region has changed.
   */
  start(log: (msg: string) => void, everyS = 600): void {
    const full = () =>
      this.feed
        .watch(() => this.refresh())
        .then(() => log(`reviews: ${this.size} Mangrove reviews in the region`))
        .catch((err) => log(`reviews: loading failed: ${(err as Error).message}`));
    void full();
    setInterval(() => {
      const old = Date.now() - this.loadedAt > 24 * 3600_000;
      if (!this.ready || old || !sameRegion(this.region, servedRegion())) void full();
      else
        void this.feed
          .watch(() => this.update())
          .catch((err) => log(`reviews: update failed: ${(err as Error).message}`));
    }, everyS * 1000).unref();
  }
}

/** Mangrove is a small community service: a few requests at a time from us. */
const PARALLEL = 3;
const MAX_WAITING = 20;

export class Reviews {
  private readonly cache = new Map<string, { at: number; value: ReviewsResponse }>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  private async limited<T>(run: () => Promise<T>): Promise<T> {
    if (this.active >= PARALLEL && this.waiting.length >= MAX_WAITING)
      throw new Error("reviews: too many requests");
    while (this.active >= PARALLEL) await new Promise<void>((r) => this.waiting.push(r));
    this.active += 1;
    try {
      return await run();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly mirror: ReviewMirror | undefined;
  private readonly photoUrl: ((src: string) => string) | undefined;

  /** `photoUrl`: a photo's address in the image proxy. */
  constructor(
    userAgent: string,
    fetchJson?: (url: string) => Promise<unknown>,
    mirror?: ReviewMirror,
    photoUrl?: (src: string) => string,
  ) {
    this.mirror = mirror;
    this.photoUrl = photoUrl;
    this.fetchJson =
      fetchJson ??
      (async (url) => {
        const res = await fetch(url, {
          headers: { "user-agent": userAgent, accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
        return res.json();
      });
  }

  /**
   * After a review was written, edited or deleted: the copy of the region shows it at once, and
   * the place's next search by name asks Mangrove again. Returns the photos of a deleted one,
   * for the image proxy to forget.
   */
  written(review: SignedReview): string[] {
    const { signature, kid, payload } = review;
    if (review.action === "create") {
      this.mirror?.add({ signature, kid, payload });
      const near = `|${review.lat.toFixed(4)}|${review.lon.toFixed(4)}|`;
      for (const key of this.cache.keys()) if (key.includes(near)) this.cache.delete(key);
      return [];
    }
    for (const [key, { value }] of this.cache)
      if (value.reviews.some((r) => r.id === review.id)) this.cache.delete(key);
    if (review.action === "edit") {
      this.mirror?.add({ signature, kid, payload });
      return [];
    }
    const gone = this.mirror?.remove(review.id);
    return gone ? photosOf(gone).map((i) => i.src) : [];
  }

  /**
   * The latest version of a review as it was signed, by its id; undefined when there is none.
   * Asked of Mangrove, not of our copy: that one may lack an edit made elsewhere today, which
   * the next edit would undo.
   */
  async original(id: string): Promise<ReviewOriginal | undefined> {
    const json = (await this.limited(() =>
      this.fetchJson(`${MANGROVE_API}/reviews?signature=${encodeURIComponent(id)}`),
    )) as { reviews?: MangroveReview[] };
    const p = json.reviews?.find((r) => idOf(r) === id)?.payload;
    if (typeof p?.iat !== "number") return undefined;
    const images = imagesOf(p.images);
    return {
      iat: p.iat,
      ...(typeof p.rating === "number" ? { rating: p.rating } : {}),
      ...(typeof p.opinion === "string" && p.opinion ? { opinion: p.opinion } : {}),
      ...(images.length ? { images } : {}),
      metadata: Object.fromEntries(
        Object.entries(p.metadata ?? {}).filter(([, v]) =>
          ["string", "number", "boolean"].includes(typeof v),
        ),
      ) as ReviewOriginal["metadata"],
    };
  }

  /**
   * Counts and averages for a list of places, from the copy of the region only: a list never
   * makes us ask Mangrove. Null for a place without reviews, or while the copy isn't loaded.
   */
  summaries(qs: ReviewQuery[]): Array<ReviewSummary | null> {
    return qs.map((q) =>
      this.mirror?.covers(q.lat, q.lon)
        ? summarise(selectReviews({ reviews: this.mirror.near(q.lat, q.lon) }, q))
        : null,
    );
  }

  async forPlace(q: ReviewQuery): Promise<ReviewsResponse> {
    if (this.mirror?.covers(q.lat, q.lon))
      return selectReviews({ reviews: this.mirror.near(q.lat, q.lon) }, q, this.photoUrl);
    const key = `${q.name}|${q.altName ?? ""}|${q.lat.toFixed(4)}|${q.lon.toFixed(4)}|${q.osm ?? ""}|${q.city ?? ""}|${q.articleTitle ?? ""}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const names = [...new Set([q.name, q.altName].filter((n): n is string => !!n))];
    const found = await Promise.all(
      names.map((name) =>
        this.limited(
          () =>
            this.fetchJson(
              `${MANGROVE_API}/reviews?q=${encodeURIComponent(name)}&limit=100`,
            ) as Promise<{ reviews?: MangroveReview[] }>,
        ),
      ),
    );
    // the same review can match both names
    const seen = new Set<string>();
    const reviews = found
      .flatMap((json) => json.reviews ?? [])
      .filter((r) => {
        const id = JSON.stringify(r.payload ?? {});
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    const value = selectReviews({ reviews }, q, this.photoUrl);
    if (this.cache.size >= MAX_CACHED) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }
}

// --- Writing reviews ------------------------------------------------------------------------

const MAX_JWT_LENGTH = 6000;
const MAX_OPINION = 500;
/**
 * An edit sends everything again that the review had, which another app may have written: up to
 * Mangrove's own 1,000 characters, its photos and longer metadata (`original_url`).
 */
const MAX_EDIT_JWT_LENGTH = 12_000;
const MAX_EDIT_OPINION = 1000;
/** ES256: 64 bytes, base64url. */
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

export type SignedReview = {
  jwt: string;
  signature: string;
  kid: string;
  payload: NonNullable<MangroveReview["payload"]>;
} & (
  | { action: "create"; sub: string; lat: number; lon: number; name: string }
  /** `id`: the signature of the review's first version. */
  | { action: "edit" | "delete"; id: string }
);

export const isReviewId = (id: string): boolean => SIGNATURE.test(id);

const b64urlJson = (part: string): unknown => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
};

/**
 * Checks a review the app signed (ES256 JWT per the Mangrove Review Standard) before we pass
 * it on: well-formed, a place in our region, a rating 0–100 and/or a short opinion, made
 * just now, and the signature matches the key in its header. Or an edit or a deletion of one:
 * that names a review instead of a place, and Mangrove checks that the same key signed it.
 * Returns the review or an error.
 */
export function validateReviewJwt(jwt: unknown, now = Date.now()): SignedReview | string {
  if (typeof jwt !== "string" || jwt.length > MAX_EDIT_JWT_LENGTH) return "review too long";
  const parts = jwt.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return "not a JWT";
  const [h = "", p = "", s = ""] = parts;
  const header = b64urlJson(h) as { alg?: string; kid?: string; jwk?: string } | undefined;
  const payload = b64urlJson(p) as
    | {
        sub?: unknown;
        rating?: unknown;
        opinion?: unknown;
        iat?: unknown;
        action?: unknown;
        images?: unknown;
        metadata?: Record<string, unknown>;
      }
    | undefined;
  if (header?.alg !== "ES256" || typeof header.kid !== "string" || typeof header.jwk !== "string")
    return "unsupported header";
  if (!payload) return "bad payload";
  const { rating, opinion, iat, action } = payload;
  if (action !== undefined && action !== "edit" && action !== "delete") return "reviews only";
  // photos: only those a review has already (an edit repeats them), none are added here
  if (action !== "edit" && payload.images !== undefined) return "reviews only";
  if (action === undefined && jwt.length > MAX_JWT_LENGTH) return "review too long";
  if (typeof payload.sub !== "string") return "subject required";
  let about:
    | { action: "create"; sub: string; lat: number; lon: number; name: string }
    | { action: "edit" | "delete"; id: string };
  if (action === undefined) {
    const at = geoSubject(payload.sub);
    if (!at) return "geo subject required";
    if (!inRegion(at.lat, at.lon, MARGIN_DEG)) return "place outside the map";
    const name = new URL(payload.sub).searchParams.get("q")?.trim() ?? "";
    if (!name || name.length > 200) return "place name required";
    about = { action: "create", sub: payload.sub, lat: at.lat, lon: at.lon, name };
  } else {
    const id = payload.sub.replace(/^urn:maresi:/, "");
    if (id === payload.sub || !isReviewId(id)) return "review subject required";
    about = { action, id };
  }
  if (action === "delete" && (rating !== undefined || opinion !== undefined))
    return "a deletion has no rating or opinion";
  const images = payload.images;
  if (
    images !== undefined &&
    !(
      Array.isArray(images) &&
      images.length <= 20 &&
      images.every(
        (i) =>
          /^https?:\/\/\S{1,300}$/.test(i?.src) &&
          (i.label === undefined || (typeof i.label === "string" && i.label.length <= 50)),
      )
    )
  )
    return "bad images";
  if (
    rating !== undefined &&
    (!Number.isInteger(rating) || (rating as number) < 0 || (rating as number) > 100)
  )
    return "rating must be 0–100";
  const maxOpinion = action === "edit" ? MAX_EDIT_OPINION : MAX_OPINION;
  if (opinion !== undefined && (typeof opinion !== "string" || opinion.length > maxOpinion))
    return "opinion too long";
  if (
    action !== "delete" &&
    rating === undefined &&
    !(typeof opinion === "string" && opinion.trim())
  )
    return "rating or opinion required";
  if (typeof iat !== "number" || Math.abs(iat - now / 1000) > 600) return "stale review";
  const meta = payload.metadata ?? {};
  // strings, flags such as `is_personal_experience` (the standard has them as booleans), and
  // for an edit the numbers other apps write (`age`)
  const maxText = action === "edit" ? 1000 : 200;
  for (const [k, v] of Object.entries(meta))
    if (
      !/^[a-z_]{1,40}$/.test(k) ||
      !(
        typeof v === "boolean" ||
        (typeof v === "string" && v.length <= maxText) ||
        (action === "edit" && typeof v === "number")
      )
    )
      return "bad metadata";

  try {
    const jwk = JSON.parse(header.jwk) as webcrypto.JsonWebKey;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || "d" in jwk) return "bad key";
    const key = createPublicKey({ key: jwk, format: "jwk" });
    // kid is the same key as PEM (SPKI, one line): they must agree
    const spki = key.export({ type: "spki", format: "der" }).toString("base64");
    if (header.kid !== `-----BEGIN PUBLIC KEY-----${spki}-----END PUBLIC KEY-----`)
      return "key mismatch";
    const ok = verify(
      "sha256",
      Buffer.from(`${h}.${p}`),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(s, "base64url"),
    );
    if (!ok) return "bad signature";
  } catch {
    return "bad key";
  }
  return {
    jwt,
    signature: s,
    kid: header.kid,
    payload: payload as NonNullable<MangroveReview["payload"]>,
    ...about,
  };
}

/**
 * Sends a checked review to Mangrove: the JWT as the plain-text body of POST /submit (the
 * current API), or in the path of PUT /submit/{jwt} where a server lacks that route.
 */
export async function submitToMangrove(
  review: SignedReview,
  userAgent: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchImpl(`${MANGROVE_API}/submit`, {
    method: "POST",
    headers: { "content-type": "text/plain", "user-agent": userAgent },
    body: review.jwt,
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return;
  const body = (await res.text().catch(() => "")).slice(0, 200);
  // it was deleted before (with another app): what was asked for (Mangrove says so in the body,
  // a missing route has none)
  if (review.action === "delete" && res.status === 404 && body) return;
  if ((res.status === 404 || res.status === 405) && !body) {
    const put = await fetchImpl(`${MANGROVE_API}/submit/${review.jwt}`, {
      method: "PUT",
      headers: { "user-agent": userAgent },
      signal: AbortSignal.timeout(15_000),
    });
    if (put.ok) return;
    throw new Error(`Mangrove: HTTP ${put.status}`);
  }
  throw new Error(`Mangrove: HTTP ${res.status}${body ? ` ${body}` : ""}`);
}
