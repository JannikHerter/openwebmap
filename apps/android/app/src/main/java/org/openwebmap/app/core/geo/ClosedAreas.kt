package org.openwebmap.app.core.geo

/*
 * Areas that no route may enter, leave or cross, a port of packages/shared/src/closed-areas.ts.
 * The routing graph has no road over their outlines (ClosedOutlines.kt, from OSM), but for a large
 * one that may lead through an enclave: only stops are refused. The app asks here first, to say why,
 * and because the router has an answer all the same: between two places inside, or for a small
 * enclave to the closest road outside.
 */

private class ClosedArea(val country: String, val outline: List<LngLat>) {
    private val west = outline.minOf { it.lon }
    private val south = outline.minOf { it.lat }
    private val east = outline.maxOf { it.lon }
    private val north = outline.maxOf { it.lat }

    fun contains(p: LngLat): Boolean {
        if (p.lon < west || p.lon > east || p.lat < south || p.lat > north) return false
        var inside = false
        for (i in 1 until outline.size) {
            val a = outline[i - 1]
            val b = outline[i]
            if ((a.lat > p.lat) != (b.lat > p.lat) && p.lon < (b.lon - a.lon) * (p.lat - a.lat) / (b.lat - a.lat) + a.lon) inside = !inside
        }
        return inside
    }
}

private val CLOSED_AREAS by lazy { CLOSED_OUTLINES.map { (country, line) -> ClosedArea(country, decodePolyline(line, 4)) } }

/** Whether a point is in a closed area of one of these countries (ISO codes in lower case). */
fun inClosedArea(p: LngLat, countries: Set<String>): Boolean = CLOSED_AREAS.any { it.country in countries && it.contains(p) }
