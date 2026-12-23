package org.openwebmap.app.core.geo

import java.util.Locale

/** Where a stop is that OpenWebMap has no roads for; without a country at sea or far away. */
data class OutsideRegion(val country: String?)

/**
 * Why these stops may have no route (web: DirectionsPanel.tsx, region.ts `unservedCountry`): the
 * first country we have no roads of, or a stop beyond the region's box. Only for explaining the
 * router's answer: the server can have more countries than this app knows.
 */
fun outsideRegion(stops: List<LngLat>): OutsideRegion? =
    stops.firstNotNullOfOrNull { p -> countryAt(p)?.takeIf { it !in REGION_CODES } }?.let(::OutsideRegion)
        ?: OutsideRegion(null).takeIf { stops.any { !REGION_BOUNDS.contains(it) } }

/** "France", in the app's language. */
fun countryName(code: String, language: Locale): String =
    Locale("", code.uppercase()).getDisplayCountry(language).ifEmpty { code.uppercase() }
