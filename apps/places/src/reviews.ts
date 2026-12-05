import { createPublicKey, verify, type webcrypto } from "node:crypto";
import type { PlaceReview, ReviewsResponse } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";

/**
 * Open reviews from Mangrove (mangrove.reviews, CC BY 4.0). Reviews of places use `geo:`
 * subjects (coordinates, name and uncertainty), so we search by name and keep those at the
 * place, or those that name its OSM object. Fetched here, so browsers don't contact Mangrove.
 */
export const MANGROVE_API = "https://api.mangrove.reviews";
const MAX_DISTANCE_M = 150;
const TTL_MS = 30 * 60_000;
const MAX_CACHED = 2000;

export interface ReviewQuery {
  name: string;
  /** The OSM `name` when the shown name is a translation ("Cologne Cathedral" / "Kölner Dom"). */
  altName?: string;
  lat: number;
  lon: number;
  /** "node/123", "way/45" */
  osm?: string;
}

interface MangroveReview {
  payload?: {
    sub?: string;
    rating?: number;
    opinion?: string;
    iat?: number;
    metadata?: { nickname?: string; osm_id?: string };
  };
}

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
 * as people write a place's kind ("Brauhaus Früh am Dom" on "Früh am Dom"). Not a name with
 * more around it: "Atomium Restaurant" and "Kiosk neben dem Kölner Dom" are something else
 * at the same spot. A subject without a name can't be compared: its position decides.
 */
export function sameName(subject: string, names: Array<string | undefined>): boolean {
  const a = fold(subject);
  if (!a) return true;
  return names.some((n) => {
    const b = fold(n ?? "");
    if (!b) return false;
    if (a === b || b.includes(a)) return true;
    const before = a.endsWith(` ${b}`) ? a.slice(0, a.length - b.length).trim() : undefined;
    return !!before && !before.includes(" ");
  });
}

/** Reviews of this place, newest first. Ratings are 0–100 in Mangrove. */
export function selectReviews(
  json: { reviews?: MangroveReview[] },
  q: ReviewQuery,
): ReviewsResponse {
  const reviews: PlaceReview[] = [];
  for (const r of json.reviews ?? []) {
    const p = r.payload;
    if (!p?.sub) continue;
    const byOsm = q.osm !== undefined && p.metadata?.osm_id === q.osm;
    const at = geoSubject(p.sub);
    const near = at !== undefined && distanceM([at.lon, at.lat], [q.lon, q.lat]) <= MAX_DISTANCE_M;
    // near and named alike: the café next door with a similar name isn't this place
    if (!byOsm && !(near && sameName(subjectName(p.sub), [q.name, q.altName]))) continue;
    const rating = typeof p.rating === "number" ? Math.max(0, Math.min(100, p.rating)) : undefined;
    const review: PlaceReview = {};
    if (rating !== undefined) review.rating = rating;
    const opinion = clean(p.opinion, 600);
    if (opinion) review.opinion = opinion;
    const nickname = clean(p.metadata?.nickname, 40);
    if (nickname) review.nickname = nickname;
    if (typeof p.iat === "number") review.date = new Date(p.iat * 1000).toISOString();
    if (review.rating !== undefined || review.opinion) reviews.push(review);
  }
  reviews.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const rated = reviews.filter((r) => r.rating !== undefined);
  const result: ReviewsResponse = {
    reviews: reviews.slice(0, 10),
    count: reviews.length,
    source: "Mangrove Reviews",
    license: "CC BY 4.0",
  };
  if (rated.length)
    result.average = rated.reduce((sum, r) => sum + (r.rating ?? 0), 0) / rated.length;
  return result;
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

  constructor(userAgent: string, fetchJson?: (url: string) => Promise<unknown>) {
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

  /** After a review was written: the place's next lookup asks Mangrove again. */
  forget(lat: number, lon: number): void {
    const near = `|${lat.toFixed(4)}|${lon.toFixed(4)}|`;
    for (const key of this.cache.keys()) if (key.includes(near)) this.cache.delete(key);
  }

  async forPlace(q: ReviewQuery): Promise<ReviewsResponse> {
    const key = `${q.name}|${q.altName ?? ""}|${q.lat.toFixed(4)}|${q.lon.toFixed(4)}|${q.osm ?? ""}`;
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

/** Where we accept reviews of places: the map's region (DE, NL, BE, LU) with a margin. */
const REVIEW_BOUNDS = { west: 2.3, south: 47.1, east: 15.3, north: 55.2 };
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
  if (
    at.lon < REVIEW_BOUNDS.west ||
    at.lon > REVIEW_BOUNDS.east ||
    at.lat < REVIEW_BOUNDS.south ||
    at.lat > REVIEW_BOUNDS.north
  )
    return "place outside the map";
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
  for (const [k, v] of Object.entries(meta))
    if (typeof v !== "string" || v.length > 200 || !/^[a-z_]{1,40}$/.test(k)) return "bad metadata";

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
