import type { Place } from "../search/photon.ts";

/**
 * MapComplete themes by the place's main tag. A theme opens only objects one of its layers
 * matches (a museum doesn't open in any of these), so other places get no link.
 */
const THEMES: readonly (readonly [RegExp, string])[] = [
  [/^shop=(?!mall$)/, "shops"],
  [/^amenity=(restaurant|fast_food|ice_cream)$/, "food"],
  [/^amenity=(cafe|bar|pub|biergarten|nightclub)$/, "cafes_and_pubs"],
  [/^amenity=(pharmacy|doctors|dentist|hospital|clinic)$/, "healthcare"],
  [/^tourism=(hotel|hostel|guest_house|motel|apartment)$/, "hotels"],
  [/^railway=(station|halt)$/, "stations"],
];

/**
 * "Add a photo": the place's OSM object in MapComplete, whose card has "add a picture" (with an
 * OSM login; the picture goes to panoramax.mapcomplete.org and the object gets a `panoramax`
 * tag, which our places service shows on the card). No account or storage on our side.
 */
export function addPhotoUrl(place: Place): string | undefined {
  const category = place.category;
  if (!place.osm || !category) return undefined;
  const theme = THEMES.find(([pattern]) => pattern.test(category))?.[1];
  if (!theme) return undefined;
  const [lon, lat] = place.lngLat;
  return `https://mapcomplete.org/${theme}?z=19&lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}#${place.osm.type}/${place.osm.id}`;
}
