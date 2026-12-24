import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";

/** How long one address of a host may take to connect before the next one is tried. */
export const ATTEMPT_MS = 4000;

/**
 * Lets fetch wait for hosts that connect slowly. Where a host has several addresses, Node gives each
 * but the last 250 ms and doesn't come back to it. www.gencat.cat takes 1.4 s from our server by
 * IPv4 and never answers by IPv6, so it always failed. Of undici's 10 s for all of them, 6 are left.
 *
 * For the calling thread only: a worker that fetches has to call it too.
 */
export function waitForSlowHosts(): void {
  setDefaultAutoSelectFamilyAttemptTimeout(ATTEMPT_MS);
}
