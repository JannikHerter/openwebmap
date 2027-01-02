import type { Place } from "../search/photon.ts";

// Older saves and shared lists put the warning in the address, in the sender's language.
const roughLabels = new Set([
  "Approximate position",
  "Ungefähre Position",
  "Positie bij benadering",
  "Position approximative",
  "Yaklaşık konum",
  "موقع تقريبي",
]);
export const hasRoughLabel = (place: Place) =>
  place.id.startsWith("pin:") && !!place.address && roughLabels.has(place.address);

export const isApproximate = (place: Place) => !!place.approximate || hasRoughLabel(place);
