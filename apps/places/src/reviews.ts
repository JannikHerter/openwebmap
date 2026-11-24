import type { PlaceReview, ReviewsResponse } from "@openwebmap/shared";
import { distanceM } from "./sources.ts";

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
    if (!byOsm && !near) continue;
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
    writeUrl: `https://mangrove.reviews/search?q=${encodeURIComponent(q.name)}`,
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
