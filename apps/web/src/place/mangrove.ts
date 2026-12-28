import type { ReviewOriginal } from "@openwebmap/shared";
import { withTimeout } from "../lib/http.ts";
import { deviceKey, keyFor } from "./reviewKeys.ts";

/**
 * Writing open reviews (Mangrove Review Standard, https://open-reviews.net/standard) without
 * an account: the device makes its own P-256 key (reviewKeys.ts), signs the review with it (an
 * ES256 JWT) and our places service checks and passes it on. The private key stays in this
 * browser; reviews written with it can be told apart from others' but carry no name unless given.
 * An edit and a deletion are signed the same way, with the key that signed the review.
 */

export interface ReviewDraft {
  /** The place as shown (local name) and where it is. */
  name: string;
  lngLat: [number, number];
  /** 1–5 stars, or none for an opinion only. */
  stars?: number;
  opinion?: string;
  nickname?: string;
  /** "node/123" */
  osm?: string;
  /** Rated at the end of a trip there: the reviewer was at the place. */
  visited?: boolean;
}

const b64url = (bytes: ArrayBuffer | Uint8Array) => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlText = (text: string) => b64url(new TextEncoder().encode(text));

/** Mangrove ratings: one star is 0, five stars are 100. */
export const starsToRating = (stars: number) => Math.round(25 * (stars - 1));
export const ratingToStars = (rating: number) => rating / 25 + 1;
/** How many of five stars are filled: 0 is one star, 100 is five. */
export const filledStars = (rating: number) =>
  Math.max(1, Math.min(5, Math.round(ratingToStars(rating))));

export const MAX_OPINION = 500;
export const MAX_NICKNAME = 40;

/** `geo:` subject as the standard wants it: position, the name as `q`, uncertainty in m. */
export function geoSubject(name: string, [lon, lat]: [number, number]): string {
  return `geo:${lat.toFixed(6)},${lon.toFixed(6)}?q=${encodeURIComponent(name.trim())}&u=30`;
}

/** A payload as Mangrove takes it (JWT). */
export async function signPayload(
  payload: Record<string, unknown>,
  keys: CryptoKeyPair,
): Promise<string> {
  const spki = await crypto.subtle.exportKey("spki", keys.publicKey);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const pem = `-----BEGIN PUBLIC KEY-----${btoa(String.fromCharCode(...new Uint8Array(spki)))}-----END PUBLIC KEY-----`;
  const header = {
    alg: "ES256",
    typ: "JWT",
    kid: pem,
    jwk: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }),
  };
  const data = `${b64urlText(JSON.stringify(header))}.${b64urlText(JSON.stringify(payload))}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keys.privateKey,
    new TextEncoder().encode(data),
  );
  return `${data}.${b64url(signature)}`;
}

/** The signed review (JWT) for a draft. */
export function signReview(
  draft: ReviewDraft,
  keys: CryptoKeyPair,
  origin: string,
  now = Date.now(),
): Promise<string> {
  const metadata: Record<string, string | boolean> = { client_id: origin };
  const nickname = draft.nickname?.trim().slice(0, MAX_NICKNAME);
  if (nickname) metadata.nickname = nickname;
  if (draft.osm) metadata.osm_id = draft.osm;
  // the standard's flag for a first-hand experience
  if (draft.visited) metadata.is_personal_experience = true;
  const payload: Record<string, unknown> = {
    sub: geoSubject(draft.name, draft.lngLat),
    iat: Math.floor(now / 1000),
    metadata,
  };
  if (draft.stars !== undefined) payload.rating = starsToRating(draft.stars);
  const opinion = draft.opinion?.trim();
  if (opinion) payload.opinion = opinion.slice(0, MAX_OPINION);
  return signPayload(payload, keys);
}

/** What the form changes of a review. */
export interface ReviewChange {
  stars?: number;
  opinion: string;
  nickname: string;
}

/**
 * The edit of a review (`id`: its first version's signature). It replaces the whole review, so it
 * repeats what the form doesn't show: photos, the place's OSM id, that it was a visit. Undefined
 * when nothing is changed, which Mangrove refuses.
 */
export function editPayload(
  id: string,
  original: ReviewOriginal,
  change: ReviewChange,
  origin: string,
  now = Date.now(),
): Record<string, unknown> | undefined {
  const { stars } = change;
  const before = original.rating === undefined ? undefined : filledStars(original.rating);
  // other apps rate finer than in stars: only another star changes the rating
  const rating =
    stars === before ? original.rating : stars === undefined ? undefined : starsToRating(stars);
  const opinion = change.opinion.trim();
  const nickname = change.nickname.trim();
  const { nickname: named = "", ...metadata } = original.metadata;
  if (
    rating === original.rating &&
    opinion === (original.opinion ?? "").trim() &&
    nickname === String(named).trim()
  )
    return undefined;
  return {
    sub: `urn:maresi:${id}`,
    action: "edit",
    // the newest edit counts, also when the clock went back
    iat: Math.max(Math.floor(now / 1000), original.iat + 1),
    ...(rating !== undefined ? { rating } : {}),
    ...(opinion ? { opinion } : {}),
    ...(original.images ? { images: original.images } : {}),
    metadata: { ...metadata, client_id: origin, ...(nickname ? { nickname } : {}) },
  };
}

/** A review on the place card that one of this device's keys signed. */
export interface OwnReview {
  id: string;
  kid: string;
}

/** The review as it was signed: the card's text has lost its line breaks, an edit must not. */
export async function reviewToEdit({ id }: OwnReview, signal?: AbortSignal) {
  const res = await fetch(`/api/places/v1/reviews/original/${id}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ReviewOriginal;
}

/** False when nothing was changed: there is nothing to publish then. */
export async function publishEdit(
  review: OwnReview,
  original: ReviewOriginal,
  change: ReviewChange,
): Promise<boolean> {
  const payload = editPayload(review.id, original, change, location.origin);
  if (payload) await publishWith(review.kid, payload);
  return !!payload;
}

export async function deleteReview(review: OwnReview): Promise<void> {
  await publishWith(review.kid, {
    sub: `urn:maresi:${review.id}`,
    action: "delete",
    iat: Math.floor(Date.now() / 1000),
    metadata: { client_id: location.origin },
  });
}

async function publishWith(kid: string, payload: Record<string, unknown>): Promise<void> {
  const keys = await keyFor(kid);
  if (!keys) throw new Error("no key for this review");
  await publish(await signPayload(payload, keys));
}

/** Signs a review on this device and publishes it through the places service. */
export async function publishReview(draft: ReviewDraft): Promise<void> {
  await publish(await signReview(draft, await deviceKey(), location.origin));
}

async function publish(jwt: string): Promise<void> {
  const res = await fetch("/api/places/v1/reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jwt }),
  });
  if (!res.ok) {
    const error = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    throw new Error(error ?? `HTTP ${res.status}`);
  }
}
