package org.openwebmap.app.core.model

/*
 * Which waymarked routes or public transport lines run where the map was tapped: a tap on a
 * hiking or cycling route, or on a line of the public transport layer, lists them (a port of
 * the web app's map/RoutePopups.tsx).
 */

enum class RouteNetwork { INTERNATIONAL, NATIONAL, REGIONAL, LOCAL }

/** What runs there: a waymarked route or a public transport line of a mode. */
enum class RouteKind { HIKING, CYCLING, RAIL, SUBURBAN, SUBWAY, LIGHT_RAIL, TRAM, MONORAIL, BUS, FERRY }

/**
 * A route's name (or ref; "" for a transit line without either), its kind, and how far it
 * reaches (waymarked routes only).
 */
/** `id`: a hiking route's relation (`r<id>`), for its Stages by public transport (core/outing/Hikes.kt). */
data class WaymarkedRoute(val name: String, val kind: RouteKind, val network: RouteNetwork?, val id: String? = null)

/**
 * Public transport lines (web: map/transitLayer.ts): `m` for urban lines, else the group `g`.
 */
private val TRANSIT_KINDS = mapOf(
    "rail" to RouteKind.RAIL,
    "suburban" to RouteKind.SUBURBAN,
    "subway" to RouteKind.SUBWAY,
    "light_rail" to RouteKind.LIGHT_RAIL,
    "tram" to RouteKind.TRAM,
    "monorail" to RouteKind.MONORAIL,
    "bus" to RouteKind.BUS,
    "ferry" to RouteKind.FERRY,
)

/** "S11" and "S11: Düsseldorf – Bergisch Gladbach" → the name; "4" and "Lijn 4" → both. */
fun lineName(ref: String?, name: String?): String? {
    if (name.isNullOrEmpty() || name == ref) return ref?.ifEmpty { null }
    return if (ref.isNullOrEmpty() || name.startsWith(ref)) name else "$ref $name"
}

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
 * `network`, `id`; lines also `g`, `m`, `refs`), each name once, in the order found.
 */
fun waymarkedRoutes(features: List<Map<String, String?>>): List<WaymarkedRoute> {
    val seen = LinkedHashMap<String, WaymarkedRoute>()
    for (p in features) {
        val transit = p["g"]?.let { TRANSIT_KINDS[p["m"] ?: it] }
        // a line: its ref and name, or the refs of the trains or buses on the stretch; without
        // any, "" (the list names it by its kind)
        val name = if (transit != null) p["refs"] ?: lineName(p["ref"], p["name"]) ?: "" else p["name"] ?: p["ref"]
        if (name == null || (name.isEmpty() && transit == null)) continue
        // (a tram "1" and the buses "1" there are two entries)
        val key = if (transit != null) "$transit|$name" else name
        if (key in seen) continue
        val kind = transit ?: if (p["route"] == "bicycle" || p["route"] == "mtb") RouteKind.CYCLING else RouteKind.HIKING
        val hiking = transit == null && (p["route"] == "hiking" || p["route"] == "foot")
        seen[key] = WaymarkedRoute(name, kind, routeNetwork(p["network"]), p["id"]?.takeIf { hiking }?.let { "r$it" })
        if (seen.size >= MAX_ROUTES_LISTED) break
    }
    return seen.values.toList()
}
