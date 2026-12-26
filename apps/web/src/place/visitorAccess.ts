import type { Place } from "../search/photon.ts";

/** Only the selected feature's own access. Keep in sync with Android's core/place/VisitorAccess.kt. */
export function visitorAccess({ category, tags, isPin, isMyLocation }: Place) {
  if (isPin || isMyLocation || !category || !tags) return;
  // who may park: the cars' access counts there, not the one on foot
  const cars = category === "amenity=parking" || category === "amenity=charging_station";
  if (
    !cars &&
    !category.startsWith("historic=") &&
    !category.startsWith("tourism=") &&
    category !== "leisure=park" &&
    category !== "leisure=garden"
  )
    return;
  if ("access:conditional" in tags || "foot:conditional" in tags) return;
  const own = cars ? "motorcar" : "foot";
  if (own in tags && tags[own] !== tags.access) return;
  if (tags.access === "private" || (cars && tags.access === "permit")) return "accessPrivate";
  if (tags.access === "no") return "accessNoPublic";
  if (cars && tags.access === "customers") return "accessCustomers";
}
