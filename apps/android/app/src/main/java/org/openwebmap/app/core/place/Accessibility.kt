package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place

enum class WheelchairAccess { YES, LIMITED, NO }

private fun access(value: String?) = when (value) {
    "yes", "designated" -> WheelchairAccess.YES
    "limited" -> WheelchairAccess.LIMITED
    "no" -> WheelchairAccess.NO
    else -> null
}

/** A toilet mapped separately uses wheelchair, one attached to a place uses toilets:wheelchair. */
private fun toiletAccess(place: Place): WheelchairAccess? {
    val tags = place.tags
    if (tags["toilets"] == "no") return null
    val attached = access(tags["toilets:wheelchair"])
    if (place.category != "amenity=toilets") return attached
    val own = access(tags["wheelchair"])
    if (own != null && attached != null && own != attached) return null
    return own ?: attached
}

data class PlaceAccessibility(
    val wheelchair: WheelchairAccess?,
    val toilets: WheelchairAccess?,
    val description: String?,
    val accessibleToiletsInside: List<Place>,
)

/** Keep the venue's own access separate from its occupants. /inside can be incomplete. */
fun placeAccessibility(place: Place, inside: List<Place>): PlaceAccessibility? {
    if (place.isPin || place.isMyLocation) return null
    val wheelchair = if (place.category == "amenity=toilets") null else access(place.tags["wheelchair"])
    val toilets = toiletAccess(place)
    val description = place.tags["wheelchair:description"]?.trim()?.ifEmpty { null }
    val facilities = inside.filter { toiletAccess(it) == WheelchairAccess.YES }
        .distinctBy { it.id }
        .sortedBy { it.category != "amenity=toilets" }
    if (wheelchair == null && toilets == null && description == null && facilities.isEmpty()) return null
    return PlaceAccessibility(wheelchair, toilets, description, facilities)
}
