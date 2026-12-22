import type { PlaceMediaResponse } from "@openwebmap/shared";
import { withTimeout } from "../lib/http.ts";

/** How long a card waits before it asks again for the rest of its photos. */
export const MEDIA_RETRY_MS = 2000;

/**
 * A place card's photos and texts. The service may answer early (202) with the first photo while
 * it looks for more; the plain request after that brings the rest. If that one fails, it is
 * asked once more: the card would otherwise keep one photo and no travel guide until reopened.
 */
export async function loadMedia(
  url: string,
  closed: AbortSignal,
  show: (media: PlaceMediaResponse) => void,
): Promise<void> {
  const ask = async (headers?: HeadersInit) => {
    const r = await fetch(url, { signal: withTimeout(closed), ...(headers ? { headers } : {}) });
    if (!r.ok) throw new Error(`media: HTTP ${r.status}`);
    const media = (await r.json()) as PlaceMediaResponse;
    if (!closed.aborted) show(media);
    return r.status;
  };
  if ((await ask({ Prefer: "respond-async" })) !== 202) return;
  try {
    await ask();
  } catch {
    if (closed.aborted) return;
    await new Promise((resolve) => setTimeout(resolve, MEDIA_RETRY_MS));
    if (!closed.aborted) await ask();
  }
}
