/**
 * Every request to our services gets a deadline, so a hanging backend shows an error with
 * "Try again" instead of "Finding routes…" forever. Aborts by the caller still win.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

export function withTimeout(signal?: AbortSignal, ms = REQUEST_TIMEOUT_MS): AbortSignal {
  const deadline = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}
