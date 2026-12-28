import { useMemo } from "react";
import { readStored, useStored, writeStored } from "../lib/storage.ts";

/**
 * This device's keys for open reviews (P-256). Whoever has the key that signed a review can edit
 * and delete it: there is no account to ask instead. The first one, made here for the first
 * review, signs new ones; the others came from a backup (`parseKeys`) and change what they signed.
 */

const KEY = "mangrove-key";
const OTHERS = "mangrove-other-keys";
const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const ES256 = { name: "ECDSA", hash: "SHA-256" } as const;
/** Far more devices than anyone moves between. */
const MAX_KEYS = 20;

/** A private key as JWK: 32 bytes each, base64url. */
interface StoredKey {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  d: string;
}

/** The four fields that matter, whatever else is there; undefined for anything but a P-256 key. */
function asKey(value: unknown): StoredKey | undefined {
  const jwk = value as Partial<StoredKey> | null;
  const number = (v: unknown): v is string => typeof v === "string" && /^[\w-]{43}$/.test(v);
  if (jwk?.kty !== "EC" || jwk.crv !== "P-256") return undefined;
  const { x, y, d } = jwk;
  return number(x) && number(y) && number(d) ? { kty: "EC", crv: "P-256", x, y, d } : undefined;
}

/** What comes before x and y in a P-256 public key (SPKI): its algorithm, in base64. */
const SPKI = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE";
const bytes = (b64url: string) => atob(b64url.replace(/-/g, "+").replace(/_/g, "/"));

/** The public key as reviews name it (`kid`): PEM on one line. */
export const kidOf = ({ x, y }: { x: string; y: string }): string =>
  `-----BEGIN PUBLIC KEY-----${SPKI}${btoa(bytes(x) + bytes(y))}-----END PUBLIC KEY-----`;

async function importKey(key: StoredKey): Promise<CryptoKeyPair> {
  const { d: _d, ...pub } = key;
  return {
    privateKey: await crypto.subtle.importKey("jwk", key, P256, true, ["sign"]),
    publicKey: await crypto.subtle.importKey("jwk", pub, P256, true, ["verify"]),
  };
}

const list = (first: unknown, others: unknown): StoredKey[] =>
  [first, ...(Array.isArray(others) ? others : [])].map(asKey).filter((k) => k !== undefined);

const storedKeys = () => list(readStored(KEY, null), readStored(OTHERS, []));

/** The key that signs new reviews (made on first use). */
export async function deviceKey(): Promise<CryptoKeyPair> {
  const stored = asKey(readStored(KEY, null));
  if (stored) {
    try {
      return await importKey(stored);
    } catch {
      // a broken key: make a new one
    }
  }
  const pair = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]);
  writeStored(KEY, await crypto.subtle.exportKey("jwk", pair.privateKey));
  // nobody could ever change or delete what a key signed that isn't kept
  if (!asKey(readStored(KEY, null))) throw new Error("the review key can't be kept");
  return pair;
}

/** The key that signed a review, if this device has it. */
export async function keyFor(kid: string): Promise<CryptoKeyPair | undefined> {
  const key = storedKeys().find((k) => kidOf(k) === kid);
  return key && importKey(key);
}

/** The `kid`s of this device's keys: reviews signed with them can be changed here. */
export function useOwnKeys(): ReadonlySet<string> {
  const [first] = useStored<unknown>(KEY, null);
  const [others] = useStored<unknown>(OTHERS, NONE);
  return useMemo(() => new Set(list(first, others).map(kidOf)), [first, others]);
}
const NONE: unknown[] = [];

// --- Backup ----------------------------------------------------------------------------------

/** Marks a private key in files of mangrove.reviews, which takes ours too when it is one key. */
const MARK = { metadata: "Mangrove private key" };

/** The keys as a file: a JWK, for several a JWK Set (RFC 7517). Android writes and reads the same. */
export function keyBackup(): string | undefined {
  const keys = storedKeys().map((k) => ({ ...k, ...MARK }));
  if (!keys.length) return undefined;
  return JSON.stringify(keys.length === 1 ? keys[0] : { keys }, null, 2);
}

/** The usable keys in a backup; none for any other file. */
export async function parseKeys(text: string): Promise<StoredKey[]> {
  let json: { keys?: unknown } | null;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const found = (Array.isArray(json?.keys) ? json.keys : [json]).slice(0, MAX_KEYS);
  const usable = await Promise.all(
    found.map(asKey).map(async (key) => {
      if (!key) return undefined;
      // both halves belong together: Mangrove would refuse what it signs
      const probe = new Uint8Array(1);
      try {
        const { privateKey, publicKey } = await importKey(key);
        const signature = await crypto.subtle.sign(ES256, privateKey, probe);
        return (await crypto.subtle.verify(ES256, publicKey, signature, probe)) ? key : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return usable.filter((k) => k !== undefined);
}

/**
 * Adds keys of a backup to this device's, whose own stays the one that signs. False when the
 * browser didn't keep them (storage full or off).
 */
export function addKeys(keys: StoredKey[]): boolean {
  const have = new Set(storedKeys().map(kidOf));
  const fresh = keys.filter((k) => !have.has(kidOf(k)));
  if (!asKey(readStored(KEY, null))) {
    const first = fresh.shift();
    if (first) writeStored(KEY, first);
  }
  if (fresh.length)
    writeStored(OTHERS, [...list(null, readStored(OTHERS, [])), ...fresh].slice(0, MAX_KEYS - 1));
  const now = new Set(storedKeys().map(kidOf));
  return keys.every((k) => now.has(kidOf(k)));
}
