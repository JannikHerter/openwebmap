import type { Place } from "../search/photon.ts";

type Access = "yes" | "limited" | "no" | undefined;

function access(value: string | undefined): Access {
  if (value === "designated") return "yes";
  return value === "yes" || value === "limited" || value === "no" ? value : undefined;
}

/** Separate toilets use wheelchair, those attached to a place use toilets:wheelchair. */
function toiletAccess({ category, tags }: Place): Access {
  if (tags?.toilets === "no") return undefined;
  const attached = access(tags?.["toilets:wheelchair"]);
  if (category !== "amenity=toilets") return attached;
  const own = access(tags?.wheelchair);
  if (own && attached && own !== attached) return undefined;
  return own ?? attached;
}

/** Keep the venue's own access separate from its occupants. /inside can be incomplete. */
export function placeAccessibility(place: Place, inside: Place[]) {
  if (place.isPin || place.isMyLocation) return null;
  const wheelchair =
    place.category === "amenity=toilets" ? undefined : access(place.tags?.wheelchair);
  const toilets = toiletAccess(place);
  const description = place.tags?.["wheelchair:description"]?.trim();
  const facilities = new Map<string, Place>();
  for (const p of inside) {
    if (toiletAccess(p) === "yes") facilities.set(p.id, p);
  }
  if (!wheelchair && !toilets && !description && !facilities.size) return null;
  // Show the actual toilet locations ahead of places offering one.
  const accessibleToiletsInside = [...facilities.values()].sort(
    (a, b) => Number(b.category === "amenity=toilets") - Number(a.category === "amenity=toilets"),
  );
  return { wheelchair, toilets, description, accessibleToiletsInside };
}
