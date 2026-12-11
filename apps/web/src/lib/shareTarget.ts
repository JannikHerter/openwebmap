import { addressForShare } from "./incoming.ts";

/**
 * Takes a share from another app (the manifest's share target) out of the address before the
 * app reads it (`addressForShare`). True when the page reloads instead: a shared link of this
 * app, read on a fresh load by everything, including the modules that read the address when
 * they load (a live location's key, saved places to import). The reload's request carries
 * the link without its fragment, like opening the link would.
 */
export function takeShare(): boolean {
  const share = addressForShare(window.location.href);
  if (!share) return false;
  window.history.replaceState(null, "", share.address);
  if (share.own) window.location.reload();
  return share.own;
}
