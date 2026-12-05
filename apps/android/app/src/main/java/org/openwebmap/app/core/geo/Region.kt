package org.openwebmap.app.core.geo

/**
 * Region the deployment has data for: Germany, the Netherlands, Belgium and Luxembourg. Keep
 * in sync with apps/web/src/config.ts and TILES_BBOX in scripts/data/regions.sh; outside it
 * there are no map tiles and no routes.
 */
val REGION_BOUNDS = BBox(2.5, 47.2, 15.1, 55.1)

/** The four countries themselves: the first view of a new user. */
val COUNTRIES_BOUNDS = BBox(2.54, 49.45, 15.04, 55.06)

/*
 * The countries of the region, a port of apps/web/src/lib/region.ts: rough outlines (about
 * 1–3 km off along the borders; border towns can come out wrong). Good enough for coverage
 * notes; anything else in the region counts as Germany.
 */

private val BELGIUM = listOf(
    LngLat(2.54, 51.09),
    LngLat(3.37, 51.37),
    LngLat(3.83, 51.21),
    LngLat(4.24, 51.35),
    LngLat(4.38, 51.45),
    LngLat(4.84, 51.48),
    LngLat(5.1, 51.43),
    LngLat(5.24, 51.26),
    LngLat(5.5, 51.3),
    LngLat(5.84, 51.16),
    LngLat(5.64, 50.85),
    LngLat(5.7, 50.76),
    LngLat(6.02, 50.75),
    LngLat(6.27, 50.62),
    LngLat(6.4, 50.33),
    LngLat(6.13, 50.13),
    LngLat(5.75, 49.99),
    LngLat(5.9, 49.65),
    LngLat(5.82, 49.55),
    LngLat(5.47, 49.5),
    LngLat(4.86, 49.79),
    LngLat(4.8, 50.15),
    LngLat(4.23, 49.96),
    LngLat(4.14, 50.27),
    LngLat(3.71, 50.3),
    LngLat(3.29, 50.53),
    LngLat(3.02, 50.77),
    LngLat(2.63, 50.82),
)

private val NETHERLANDS = listOf(
    LngLat(3.36, 51.37),
    LngLat(3.6, 51.6),
    LngLat(4.0, 52.0),
    LngLat(4.5, 52.5),
    LngLat(4.7, 53.0),
    LngLat(4.9, 53.3),
    LngLat(5.5, 53.5),
    LngLat(6.3, 53.55),
    LngLat(7.2, 53.35),
    LngLat(7.22, 53.2),
    LngLat(7.05, 52.65),
    LngLat(6.7, 52.5),
    LngLat(7.05, 52.35),
    LngLat(6.75, 52.03),
    LngLat(6.0, 51.85),
    LngLat(5.95, 51.73),
    LngLat(6.2, 51.4),
    LngLat(6.05, 51.1),
    LngLat(6.02, 50.75),
    LngLat(5.7, 50.76),
    LngLat(5.64, 50.85),
    LngLat(5.84, 51.16),
    LngLat(5.5, 51.3),
    LngLat(5.24, 51.26),
    LngLat(5.1, 51.43),
    LngLat(4.84, 51.48),
    LngLat(4.38, 51.45),
    LngLat(4.24, 51.35),
    LngLat(3.83, 51.21),
)

private val LUXEMBOURG = listOf(
    LngLat(5.82, 49.55),
    LngLat(5.9, 49.65),
    LngLat(5.75, 49.99),
    LngLat(6.13, 50.18),
    LngLat(6.4, 49.82),
    LngLat(6.52, 49.72),
    LngLat(6.37, 49.46),
    LngLat(6.0, 49.45),
)

/** Ray casting: whether a point is inside a ring (first vertex not repeated). */
fun insideRing(p: LngLat, ring: List<LngLat>): Boolean {
    var inside = false
    var j = ring.size - 1
    for (i in ring.indices) {
        val a = ring[i]
        val b = ring[j]
        if ((a.lat > p.lat) != (b.lat > p.lat) && p.lon < (b.lon - a.lon) * (p.lat - a.lat) / (b.lat - a.lat) + a.lon) inside = !inside
        j = i
    }
    return inside
}

/** The country of a point in our region: "de", "nl", "be" or "lu". */
fun countryAt(p: LngLat): String = when {
    insideRing(p, NETHERLANDS) -> "nl"
    insideRing(p, BELGIUM) -> "be"
    insideRing(p, LUXEMBOURG) -> "lu"
    else -> "de"
}
