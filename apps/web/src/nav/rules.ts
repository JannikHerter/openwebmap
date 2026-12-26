import { loadNav } from "../engine/core.ts";
import { readStored, writeStored } from "../lib/storage.ts";

/**
 * Whether the rules are the ones shared with the Android app (`?rules=shared`, kept for this browser;
 * `?rules=old` goes back). For comparing them on the road: then the old ones go.
 */
export function sharedRules(): boolean {
  const asked = new URLSearchParams(window.location.search).get("rules");
  if (asked) writeStored("sharedNavigationRules", asked === "shared");
  return readStored("sharedNavigationRules", false);
}

/**
 * Fetches the shared rules before someone sets off. A drive that begins without them has the old
 * ones: a car that is moving doesn't wait for a download.
 */
export function prepareRules() {
  if (sharedRules()) void loadNav().catch(() => {});
}
