package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place

enum class VisitorAccess { PRIVATE, NO_PUBLIC_ACCESS }

/**
 * A port of the web app's apps/web/src/place/visitorAccess.ts. Only the selected sight:
 * a restriction on a road, a car park or a nearby building says nothing about it.
 */
fun visitorAccess(place: Place): VisitorAccess? {
    if (place.isPin || place.isMyLocation) return null
    val category = place.category ?: return null
    val tags = place.tags
    if (!category.startsWith("historic=") && !category.startsWith("tourism=") &&
        category != "leisure=park" && category != "leisure=garden"
    ) return null
    // Don't turn a conditional rule or an exception for pedestrians into a blanket warning.
    if ("access:conditional" in tags || "foot:conditional" in tags) return null
    val access = tags["access"] ?: return null
    if ("foot" in tags && tags["foot"] != access) return null
    return when (access) {
        "private" -> VisitorAccess.PRIVATE
        "no" -> VisitorAccess.NO_PUBLIC_ACCESS
        else -> null
    }
}
