import type { Place } from "../search/photon.ts";

/** Only the selected feature's own access. Keep in sync with Android's core/place/VisitorAccess.kt. */
export function visitorAccess({ category, tags, isPin, isMyLocation }: Place) {
  if (isPin || isMyLocation || !category || !tags) return;
  // The official guide applies to the castle, even before the next import brings access tags.
  if (category === "historic=castle" && tags.wikidata === "Q694782") return "accessVaduz";
  if (
    !category.startsWith("historic=") &&
    !category.startsWith("tourism=") &&
    category !== "leisure=park" &&
    category !== "leisure=garden"
  )
    return;
  if ("access:conditional" in tags || "foot:conditional" in tags) return;
  if ("foot" in tags && tags.foot !== tags.access) return;
  if (tags.access === "private") return "accessPrivate";
  if (tags.access === "no") return "accessNoPublic";
}
