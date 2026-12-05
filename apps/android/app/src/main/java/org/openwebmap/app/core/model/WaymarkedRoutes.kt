package org.openwebmap.app.core.model

/*
 * Which waymarked routes run where the map was tapped: a tap on a hiking or cycling route
 * lists them (a port of the web app's map/RoutePopups.tsx).
 */

enum class RouteNetwork { INTERNATIONAL, NATIONAL, REGIONAL, LOCAL }

/** A route relation's name (or ref), cycling or hiking, and how far it reaches. */
data class WaymarkedRoute(val name: String, val cycling: Boolean, val network: RouteNetwork?)

/** OSM's network codes: iwn/icn international … lwn/lcn local (walking/cycling). */
fun routeNetwork(code: String?): RouteNetwork? = when (code) {
    "iwn", "icn" -> RouteNetwork.INTERNATIONAL
    "nwn", "ncn" -> RouteNetwork.NATIONAL
    "rwn", "rcn" -> RouteNetwork.REGIONAL
    "lwn", "lcn" -> RouteNetwork.LOCAL
    else -> null
}

/** At most this many in the list (the web app's popup). */
const val MAX_ROUTES_LISTED = 5

/**
 * The routes of the features under the tap (their properties `name`, `ref`, `route`,
 * `network`), each name once, in the order found.
 */
fun waymarkedRoutes(features: List<Map<String, String?>>): List<WaymarkedRoute> {
    val seen = LinkedHashMap<String, WaymarkedRoute>()
    for (p in features) {
        val name = p["name"] ?: p["ref"]
        if (name.isNullOrEmpty() || name in seen) continue
        val cycling = p["route"] == "bicycle" || p["route"] == "mtb"
        seen[name] = WaymarkedRoute(name, cycling, routeNetwork(p["network"]))
        if (seen.size >= MAX_ROUTES_LISTED) break
    }
    return seen.values.toList()
}
