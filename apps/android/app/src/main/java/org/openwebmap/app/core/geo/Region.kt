package org.openwebmap.app.core.geo

import java.util.Locale

/** Where a stop is that OpenWebMap has no roads for; without a country at sea or far away. */
data class OutsideRegion(val country: String?)

/**
 * Why these stops may have no route (web: DirectionsPanel.tsx, region.ts `unservedCountry`): the
 * first country we have no roads of, or a stop beyond the region's box or in a closed area
 * (`inClosedArea`). Only for explaining the router's answer.
 */
fun outsideRegion(stops: List<LngLat>, region: ServedRegion = servedRegion.value): OutsideRegion? =
    stops.firstNotNullOfOrNull { p -> countryAt(p)?.takeIf { it !in region.countries } }?.let(::OutsideRegion)
        ?: OutsideRegion(null).takeIf { stops.any { !region.bounds.contains(it) || inClosedArea(it, region.countries) } }

/** "France", in the app's language. */
fun countryName(code: String, language: Locale): String =
    Locale("", code.uppercase()).getDisplayCountry(language).ifEmpty { code.uppercase() }
