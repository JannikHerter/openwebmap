import { readPins } from "../directions/pins.ts";
import type { Place } from "../search/photon.ts";
import { connectionsIn, type SavedConnection } from "../transit/connections.ts";
import { parsePlaces, toGeoJSON } from "./exchange.ts";

/**
 * Moving saved places and pinned trips to another device without a server: they travel compressed in
 * the link's #fragment (`#import=…`), which browsers never send anywhere.
 */
export const TRANSFER_PARAM = "import";
/** Above this a QR code gets too dense to scan reliably; the link still works. */
export const MAX_QR_LENGTH = 1800;

const b64 = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const unb64 = (text: string): Uint8Array<ArrayBuffer> => {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
};

/**
 * The longest transfer link, for some 1000 places: chat apps cut longer texts, and Android
 * can't pass much more to another app. More places go by file.
 */
export const MAX_TRANSFER_LENGTH = 100_000;

/** In bytes, more than such a link holds: a crafted one can't exhaust the tab's memory. */
const MAX_UNPACKED = 2_000_000;

async function pipe(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** Text compressed into a value for a link's fragment (raw deflate, base64url). */
export async function packText(text: string): Promise<string> {
  return b64(await pipe(new TextEncoder().encode(text), new CompressionStream("deflate-raw")));
}

/**
 * The text of a packed value; undefined for anything broken (it's user input: a link cut short
 * by a messenger, or crafted).
 */
export async function unpackText(value: string): Promise<string | undefined> {
  if (!/^[A-Za-z0-9_-]{8,2000000}$/.test(value)) return undefined;
  try {
    const reader = new Blob([unb64(value)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"))
      .getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > MAX_UNPACKED) {
        await reader.cancel();
        return undefined;
      }
      parts.push(chunk);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Undefined for more places than a link can carry (MAX_TRANSFER_LENGTH, or unpackText refuses it). */
export async function transferLink(
  places: Place[],
  trips: string[] = [],
  connections: SavedConnection[] = [],
  origin = window.location.origin,
): Promise<string | undefined> {
  const text = toGeoJSON(places, trips, connections);
  if (new TextEncoder().encode(text).length > MAX_UNPACKED) return undefined;
  const link = `${origin}/#${TRANSFER_PARAM}=${await packText(text)}`;
  return link.length <= MAX_TRANSFER_LENGTH ? link : undefined;
}

export interface Transfer {
  places: Place[];
  /** Pinned trips. */
  trips: string[];
  connections: SavedConnection[];
}

/** What a transfer value has; nothing for anything broken (it's user input). */
export async function readTransfer(value: string): Promise<Transfer> {
  const text = (await unpackText(value)) ?? "";
  return { places: parsePlaces(text), trips: readPins(text), connections: connectionsIn(text) };
}
