const REFRESH_MS = 120_000;

/** Ask for the list's live data every two minutes while visible. After a long
 * absence ask at once, then count from that request so the old timer can't double up. */
export function refreshList(load: (signal: AbortSignal) => Promise<void>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let due = 0;
  const check = () => {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now();
    if (now >= due) {
      due = now + REFRESH_MS;
      controller?.abort(); // an earlier answer may still be waiting for a tap
      controller = new AbortController();
      void load(controller.signal);
    }
    timer = setTimeout(check, due - now);
  };
  check();
  document.addEventListener("visibilitychange", check);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
    controller?.abort();
  };
}
