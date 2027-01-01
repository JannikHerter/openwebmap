/**
 * Every request to our services gets a deadline, so a hanging backend shows an error with
 * "Try again" instead of "Finding routes…" forever. Aborts by the caller still win.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

export function withTimeout(signal?: AbortSignal, ms = REQUEST_TIMEOUT_MS): AbortSignal {
  const deadline = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** The result of `work`, or a rejection as soon as the signal aborts. The work itself goes on. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** The server has had more than its share of requests from this connection (429, ADR 0030). */
export class TooManyRequests extends Error {
  constructor() {
    super("too many requests");
    this.name = "TooManyRequests";
  }
}

/** For every answer of routing and search, before it is read. */
export function checkShare(res: Response): Response {
  if (res.status === 429) throw new TooManyRequests();
  return res;
}

/** What a panel says about a request that failed. */
export type Failure = "error" | "too-many";
export const failureOf = (err: unknown): Failure =>
  err instanceof TooManyRequests ? "too-many" : "error";

/**
 * Like `fetch`, for pieces of the map: when the server has had more than its share from this
 * connection, again after the time it names. Nobody sees a tile fail, only come later.
 */
export async function fetchPatiently(url: string, init: RequestInit): Promise<Response> {
  for (;;) {
    const res = await fetch(url, init);
    if (res.status !== 429) return res;
    void res.body?.cancel();
    const seconds = Number(res.headers.get("retry-after")) || 1;
    await pause(Math.min(seconds, 60) * 1000, init.signal);
  }
}

function pause(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

/** What the browser knows about the connection. Only Chromium says. */
function connection() {
  return (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
}

export function savesData(): boolean {
  return !!connection()?.saveData;
}

/** "3g" or less: below about 0.7 Mbit/s, or more than 0.27 s for a round trip. */
export function slowConnection(): boolean {
  return /^(slow-2g|2g|3g)$/.test(connection()?.effectiveType ?? "");
}
