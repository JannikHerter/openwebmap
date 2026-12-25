import { createPublicKey, verify, type webcrypto } from "node:crypto";
import type { PlaceReview, ReviewSummary, ReviewsResponse } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { feedOf } from "./feeds.ts";
import { type Bounds, inBounds, regionWithMargin } from "./region.ts";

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
  /** The subject of the review an edit replaces (an edit's own `sub` is `urn:maresi:…`). */
  original_sub?: string;
  payload?: {
    sub?: string;
    rating?: number;
    opinion?: string;
    iat?: number;
    action?: string;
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
 * (`is_affiliated`) are shown but don't count towards the average.
 */
export function selectReviews(
  json: { reviews?: MangroveReview[] },
  q: ReviewQuery,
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
    if (rating !== undefined) review.rating = rating;
    const opinion = clean(p.opinion, 600);
    if (opinion) review.opinion = opinion;
    const nickname = clean(p.metadata?.nickname, 40);
    if (nickname) review.nickname = nickname;
    if (opinion !== p.opinion || nickname !== p.metadata?.nickname || rating !== p.rating)
      review.modified = true;
    if (typeof p.iat === "number") review.date = new Date(p.iat * 1000).toISOString();
    if (review.rating !== undefined || review.opinion) found.push(review);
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
const reviewBounds = () => regionWithMargin(0.2);
const sameBounds = (a: Bounds, b: Bounds) =>
  a.west === b.west && a.south === b.south && a.east === b.east && a.north === b.north;
const PAGE = 1000;
/** 40 000 reviews: far more than the region has (about 7 000 in December 2026). */
const MAX_PAGES = 40;
const CELL = 0.01;
const cellKey = (lat: number, lon: number) => `${Math.floor(lat / CELL)}|${Math.floor(lon / CELL)}`;

/**
 * Every Mangrove review of a place in our region, in memory: a few paged requests a day
 * (`/reviews?bbox=`, about 2 MB each) and the new ones every 10 minutes (`gt_iat`), instead of
 * a search per opened place card. Lookups, also for whole result lists, then cost Mangrove
 * nothing. The daily reload brings in deletions, edits and imported old reviews.
 */
export class ReviewMirror {
  private readonly feed = feedOf("mangrove");
  private bySignature = new Map<string, MangroveReview>();
  private grid = new Map<string, MangroveReview[]>();
  private newestIat = 0;
  /** The area of the last full load: a region that has grown since isn't covered yet. */
  private bounds = reviewBounds();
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
    return this.ready && inBounds(this.bounds, lat, lon);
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
    const bounds = reviewBounds();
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
    for (const r of all) newest = Math.max(newest, this.put(r, bySignature, grid, bounds));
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
      const iat = this.put(r, this.bySignature, this.grid, this.bounds);
      this.newestIat = Math.max(this.newestIat, iat);
      if (iat) added++;
    }
    this.feed.ok(this.size);
    return added;
  }

  /** A review we just passed on to Mangrove: shown at once, not after the next update. */
  add(r: MangroveReview): void {
    if (this.ready) this.put(r, this.bySignature, this.grid, this.bounds);
  }

  /** Files a review under its place; returns its `iat` (0 when it isn't kept). */
  private put(
    r: MangroveReview,
    bySignature: Map<string, MangroveReview>,
    grid: Map<string, MangroveReview[]>,
    bounds: Bounds,
  ): number {
    const sub = subjectOf(r);
    const at = sub ? geoSubject(sub) : undefined;
    if (!r.signature || !at || !inBounds(bounds, at.lat, at.lon)) return 0;
    // An edit replaces the version we have of the review it names (Mangrove lists only the
    // latest version; a later edit names the original too, not the edit before it)
    const original = editedBy(r);
    const edited = original
      ? (bySignature.get(original) ??
        grid.get(cellKey(at.lat, at.lon))?.find((x) => editedBy(x) === original))
      : undefined;
    const old = bySignature.get(r.signature) ?? edited;
    if (old) {
      const key = this.cellOf(old);
      const list = key ? grid.get(key) : undefined;
      if (key && list)
        grid.set(
          key,
          list.filter((x) => x !== old),
        );
      if (old.signature) bySignature.delete(old.signature);
    }
    bySignature.set(r.signature, r);
    const key = cellKey(at.lat, at.lon);
    grid.set(key, [...(grid.get(key) ?? []), r]);
    return typeof r.payload?.iat === "number" ? r.payload.iat : 0;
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
      if (!this.ready || old || !sameBounds(this.bounds, reviewBounds())) void full();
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

  constructor(
    userAgent: string,
    fetchJson?: (url: string) => Promise<unknown>,
    mirror?: ReviewMirror,
  ) {
    this.mirror = mirror;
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
   * After a review was written: the copy of the region shows it at once, and the place's
   * next search by name asks Mangrove again.
   */
  written(review: SignedReview): void {
    const [, payload = "", signature = ""] = review.jwt.split(".");
    const p = b64urlJson(payload) as MangroveReview["payload"];
    if (p) this.mirror?.add({ signature, payload: p });
    const near = `|${review.lat.toFixed(4)}|${review.lon.toFixed(4)}|`;
    for (const key of this.cache.keys()) if (key.includes(near)) this.cache.delete(key);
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
      return selectReviews({ reviews: this.mirror.near(q.lat, q.lon) }, q);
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
    const value = selectReviews({ reviews }, q);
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

export interface SignedReview {
  jwt: string;
  sub: string;
  lat: number;
  lon: number;
  name: string;
}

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
 * just now, and the signature matches the key in its header. Returns the review or an error.
 */
export function validateReviewJwt(jwt: unknown, now = Date.now()): SignedReview | string {
  if (typeof jwt !== "string" || jwt.length > MAX_JWT_LENGTH) return "review too long";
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
  if (payload.action !== undefined || payload.images !== undefined) return "reviews only";
  if (typeof payload.sub !== "string") return "subject required";
  const at = geoSubject(payload.sub);
  if (!at) return "geo subject required";
  if (!inBounds(reviewBounds(), at.lat, at.lon)) return "place outside the map";
  const name = new URL(payload.sub).searchParams.get("q")?.trim() ?? "";
  if (!name || name.length > 200) return "place name required";
  const { rating, opinion, iat } = payload;
  if (
    rating !== undefined &&
    (!Number.isInteger(rating) || (rating as number) < 0 || (rating as number) > 100)
  )
    return "rating must be 0–100";
  if (opinion !== undefined && (typeof opinion !== "string" || opinion.length > MAX_OPINION))
    return "opinion too long";
  if (rating === undefined && !(typeof opinion === "string" && opinion.trim()))
    return "rating or opinion required";
  if (typeof iat !== "number" || Math.abs(iat - now / 1000) > 600) return "stale review";
  const meta = payload.metadata ?? {};
  // strings, and flags such as `is_personal_experience` (the standard has them as booleans)
  for (const [k, v] of Object.entries(meta))
    if (
      !/^[a-z_]{1,40}$/.test(k) ||
      !(typeof v === "boolean" || (typeof v === "string" && v.length <= 200))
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
  return { jwt, sub: payload.sub, lat: at.lat, lon: at.lon, name };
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
