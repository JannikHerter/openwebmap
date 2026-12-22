/**
 * Every request to our services gets a deadline, so a hanging backend shows an error with
 * "Try again" instead of "Finding routes…" forever. Aborts by the caller still win.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

export function withTimeout(signal?: AbortSignal, ms = REQUEST_TIMEOUT_MS): AbortSignal {
  const deadline = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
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
