import { withTimeout } from "../lib/http.ts";
import { decryptPosition, importKey, type LivePosition } from "./crypto.ts";

const POLL_MS = 10_000;

/** One outstanding GET while visible. An empty tick ages the banner without moving the map. */
export function watchLive(
  link: { id: string; key: string },
  show: (result: LivePosition | "ended" | "invalid" | undefined) => void,
): () => void {
  const url = `/api/places/v1/live/${encodeURIComponent(link.id)}`;
  const imported = importKey(link.key);
  let active: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function pause() {
    active?.abort();
    clearTimeout(timer);
  }

  function stop() {
    pause();
    document.removeEventListener("visibilitychange", restart);
    window.removeEventListener("online", restart);
  }

  function finish(status: "ended" | "invalid") {
    stop();
    show(status);
  }

  async function read(signal: AbortSignal, after?: string, retry = true) {
    const key = await imported;
    if (signal.aborted) return;
    if (!key) return finish("invalid");
    const start = performance.now();
    let position: LivePosition | undefined;
    let next: string | undefined;
    try {
      const res = await fetch(after ? `${url}?after=${after}` : url, {
        signal: withTimeout(signal),
        cache: "no-store",
      });
      if (signal.aborted) return;
      if (res.status === 404) return finish("ended");
      if (res.status === 204) {
        next = after; // quiet timeout: wait again from the same version
      } else if (res.ok) {
        const blob = (await res.json()) as { iv?: string; data?: string; version?: string };
        if (blob.iv && blob.data) {
          position = await decryptPosition(key, { iv: blob.iv, data: blob.data });
          if (signal.aborted) return;
          if (!position) return finish("invalid");
        }
        if (typeof blob.version === "string" && /^[\w-]{12}$/.test(blob.version))
          next = blob.version;
      }
    } catch (error) {
      // Changing networks can drop a held fetch without an "online" event.
      // Resume once from the same version. Repeated failures back off below.
      if (after && retry && !signal.aborted && error instanceof TypeError) {
        void read(signal, after, false);
        return;
      }
    }
    if (signal.aborted) return;
    show(position);
    // Older or busy relays omit the version. An intermediary ignoring "after" or
    // failing fast mustn't cause a tight loop either. A full wait needs no extra delay.
    const waited = after ? performance.now() - start : 0;
    const delay = next && next !== after ? 0 : Math.max(0, POLL_MS - waited);
    if (delay > 0) timer = setTimeout(() => void read(signal, next), delay);
    else void read(signal, next);
  }

  function restart() {
    pause();
    if (document.hidden) return;
    active = new AbortController();
    void read(active.signal);
  }

  document.addEventListener("visibilitychange", restart);
  window.addEventListener("online", restart);
  restart();
  return stop;
}
