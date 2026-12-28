import { addressForShare } from "./incoming.ts";

/**
 * Remove the share parameters before the app reads the address. For a link to this app,
 * reload so even modules that read the URL at startup see it (a live location's key, saved
 * places to import). The reload keeps the fragment out of the request.
 */
export function takeShare() {
  const share = addressForShare(window.location.href);
  if (!share) return;
  window.history.replaceState(null, "", window.location.origin + share.address);
  if (share.own) window.location.reload();
  return share;
}
