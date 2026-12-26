package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place

enum class VisitorAccess { PRIVATE, NO_PUBLIC_ACCESS, CUSTOMERS }

/**
 * A port of the web app's apps/web/src/place/visitorAccess.ts. Only the selected place's own: a
 * restriction on a road, a car park or a building next to a sight says nothing about it.
 */
fun visitorAccess(place: Place): VisitorAccess? {
    if (place.isPin || place.isMyLocation) return null
    val category = place.category ?: return null
    val tags = place.tags
    // who may park: the cars' access counts there, not the one on foot
    val cars = category == "amenity=parking" || category == "amenity=charging_station"
    if (!cars && !category.startsWith("historic=") && !category.startsWith("tourism=") &&
        category != "leisure=park" && category != "leisure=garden"
    ) return null
    // Don't turn a conditional rule or an exception for pedestrians into a blanket warning.
    if ("access:conditional" in tags || "foot:conditional" in tags) return null
    val access = tags["access"] ?: return null
    val own = if (cars) "motorcar" else "foot"
    if (own in tags && tags[own] != access) return null
    return when {
        access == "private" || (cars && access == "permit") -> VisitorAccess.PRIVATE
        access == "no" -> VisitorAccess.NO_PUBLIC_ACCESS
        cars && access == "customers" -> VisitorAccess.CUSTOMERS
        else -> null
    }
}
