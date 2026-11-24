/**
 * End-to-end encryption for live location sharing: AES-GCM with a random key that only
 * exists in the share link's #fragment (never sent to any server).
 */

export interface LivePosition {
  lat: number;
  lon: number;
  /** metres */
  accuracy?: number;
  /** epoch ms of the fix */
  t: number;
}

const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const unb64 = (text: string) => {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
};

export async function newKey(): Promise<{ key: CryptoKey; text: string }> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
    "encrypt",
    "decrypt",
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return { key, text: b64(raw) };
}

export async function importKey(
  text: string,
  usage: KeyUsage = "decrypt",
): Promise<CryptoKey | undefined> {
  try {
    const raw = unb64(text);
    if (raw.length !== 32) return undefined;
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage]);
  } catch {
    return undefined;
  }
}

export async function encryptPosition(
  key: CryptoKey,
  position: LivePosition,
): Promise<{ iv: string; data: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(position));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  return { iv: b64(iv), data: b64(sealed) };
}

/** Undefined for a wrong key, tampered data or a malformed position. */
export async function decryptPosition(
  key: CryptoKey,
  blob: { iv: string; data: string },
): Promise<LivePosition | undefined> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(blob.iv) },
      key,
      unb64(blob.data),
    );
    const p = JSON.parse(new TextDecoder().decode(plain)) as Partial<LivePosition>;
    if (
      typeof p.lat !== "number" ||
      typeof p.lon !== "number" ||
      typeof p.t !== "number" ||
      Math.abs(p.lat) > 90 ||
      Math.abs(p.lon) > 180
    )
      return undefined;
    return {
      lat: p.lat,
      lon: p.lon,
      t: p.t,
      ...(typeof p.accuracy === "number" ? { accuracy: p.accuracy } : {}),
    };
  } catch {
    return undefined;
  }
}
