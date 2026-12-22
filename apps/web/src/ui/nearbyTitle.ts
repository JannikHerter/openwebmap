import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";

/** "Near Eisenmarkt 4" — a pin that could not be resolved to an address is named generically. */
export function nearbyTitle(anchor: Place): string {
  // "pizza near me": around the user
  if (anchor.isMyLocation) return t("nearby");
  const unresolvedPin = anchor.isPin && /^-?\d+\.\d+, -?\d+\.\d+$/.test(anchor.name);
  return unresolvedPin ? t("nearbyPin") : t("nearbyPlace", { place: anchor.name });
}
