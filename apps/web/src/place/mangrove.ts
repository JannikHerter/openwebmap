import { readStored, writeStored } from "../lib/storage.ts";

/**
 * Writing open reviews (Mangrove Review Standard, https://open-reviews.net/standard) without
 * an account: the device makes its own P-256 key, signs the review with it (an ES256 JWT)
 * and our places service checks and passes it on. The private key stays in this browser;
 * reviews written with it can be told apart from others' but carry no name unless given.
 */

const KEY = "mangrove-key";
const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;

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

/** `geo:` subject as the standard wants it: position, the name as `q`, uncertainty in m. */
export function geoSubject(name: string, [lon, lat]: [number, number]): string {
  return `geo:${lat.toFixed(6)},${lon.toFixed(6)}?q=${encodeURIComponent(name.trim())}&u=30`;
}

/** This device's reviewer key (made on first use). */
export async function deviceKey(): Promise<CryptoKeyPair> {
  const stored = readStored<JsonWebKey | null>(KEY, null);
  if (stored?.d) {
    try {
      const privateKey = await crypto.subtle.importKey("jwk", stored, P256, true, ["sign"]);
      const { d: _d, ...pub } = stored;
      const publicKey = await crypto.subtle.importKey(
        "jwk",
        { ...pub, key_ops: ["verify"] },
        P256,
        true,
        ["verify"],
      );
      return { privateKey, publicKey };
    } catch {
      // a broken key: make a new one
    }
  }
  const pair = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]);
  writeStored(KEY, await crypto.subtle.exportKey("jwk", pair.privateKey));
  return pair;
}

/** The signed review (JWT) for a draft. */
export async function signReview(
  draft: ReviewDraft,
  keys: CryptoKeyPair,
  origin: string,
  now = Date.now(),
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
  const metadata: Record<string, string | boolean> = { client_id: origin };
  const nickname = draft.nickname?.trim().slice(0, 40);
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
  if (opinion) payload.opinion = opinion.slice(0, 500);
  const data = `${b64urlText(JSON.stringify(header))}.${b64urlText(JSON.stringify(payload))}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keys.privateKey,
    new TextEncoder().encode(data),
  );
  return `${data}.${b64url(signature)}`;
}

/** Signs a review on this device and publishes it through the places service. */
export async function publishReview(draft: ReviewDraft, signal?: AbortSignal): Promise<void> {
  const jwt = await signReview(draft, await deviceKey(), location.origin);
  const res = await fetch("/api/places/v1/reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jwt }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const error = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    throw new Error(error ?? `HTTP ${res.status}`);
  }
}
